import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { XP_PER_LISTEN } from "../../../src/lib/xp.js";

vi.mock("../../../src/config/env.js", () => ({ env: { jwtSecret: "test-secret" } }));
vi.mock("../../../src/db/connect.js", () => ({ isMongoConnected: () => true }));
vi.mock("../../../src/models/Sound.js", async (original) => ({
  ...(await original<object>()),
  SoundModel: { findById: vi.fn(), findByIdAndUpdate: vi.fn(), findOneAndUpdate: vi.fn(), find: vi.fn(), exists: vi.fn() }
}));
vi.mock("../../../src/models/Like.js", () => ({ LikeModel: { create: vi.fn(), deleteOne: vi.fn(), find: vi.fn() } }));
vi.mock("../../../src/models/Listen.js", () => ({ ListenModel: { create: vi.fn(), find: vi.fn() } }));
vi.mock("../../../src/models/User.js", () => ({ UserModel: { findById: vi.fn(), findByIdAndUpdate: vi.fn(), find: vi.fn() } }));
vi.mock("../../../src/models/Follow.js", () => ({ FollowModel: { find: vi.fn() } }));

const { SoundModel } = await import("../../../src/models/Sound.js");
const { ListenModel } = await import("../../../src/models/Listen.js");
const { UserModel } = await import("../../../src/models/User.js");
const { default: soundsRouter } = await import("../../../src/routes/sounds.js");

const sounds = vi.mocked(SoundModel);
const listens = vi.mocked(ListenModel);
const users = vi.mocked(UserModel);

const { ObjectId } = mongoose.Types;
const userId = new ObjectId();
const soundId = new ObjectId();
const token = jwt.sign({}, "test-secret", { subject: userId.toString() });

let server: Server;
let baseUrl: string;

async function listen(id: mongoose.Types.ObjectId | string = soundId, auth = true) {
  const res = await fetch(`${baseUrl}/sounds/${id}/listen`, {
    method: "POST",
    headers: auth ? { Authorization: `Bearer ${token}` } : {}
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/sounds", soundsRouter);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  vi.resetAllMocks();
});

describe("POST /sounds/:id/listen", () => {
  it("[LST-01] should count another user's first listen: +1 playCount and first-listen XP", async () => {
    sounds.findById.mockResolvedValue({ _id: soundId, userId: new ObjectId(), playCount: 4 } as never);
    sounds.findByIdAndUpdate.mockResolvedValue({ playCount: 5 } as never);
    listens.create.mockResolvedValue({} as never);
    users.findByIdAndUpdate.mockResolvedValue({ xp: 112, level: 2 } as never);

    const { status, body } = await listen();

    expect(status).toBe(200);
    expect(body).toEqual({ firstListen: true, playCount: 5, xp: 112, level: 2 });
    expect(sounds.findByIdAndUpdate.mock.calls[0]?.[1]).toEqual({ $inc: { playCount: 1 } });
    expect(users.findByIdAndUpdate).toHaveBeenCalledWith(userId, { $inc: { xp: XP_PER_LISTEN } }, { new: true });
    expect(listens.create).toHaveBeenCalledWith({ userId, soundId });
  });

  it("[LST-02] should bump the count but award no XP on a repeat listen", async () => {
    sounds.findById.mockResolvedValue({ _id: soundId, userId: new ObjectId(), playCount: 7 } as never);
    sounds.findByIdAndUpdate.mockResolvedValue({ playCount: 8 } as never);
    listens.create.mockRejectedValue(Object.assign(new Error("dup"), { code: 11000 }));
    users.findById.mockResolvedValue({ xp: 50, level: 1 } as never);

    const { status, body } = await listen();

    expect(status).toBe(200);
    expect(body).toEqual({ firstListen: false, playCount: 8, xp: 50, level: 1 });
    expect(users.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it("[LST-03] should not earn XP, bump playCount, or record a listen on your own drop", async () => {
    sounds.findById.mockResolvedValue({ _id: soundId, userId, playCount: 9 } as never);
    users.findById.mockResolvedValue({ xp: 200, level: 3 } as never);

    const { status, body } = await listen();

    expect(status).toBe(200);
    expect(body).toEqual({ firstListen: false, playCount: 9, xp: 200, level: 3 });
    expect(sounds.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(listens.create).not.toHaveBeenCalled();
    expect(users.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it("[LST-04] should 404 for a missing drop and 401 without a login token", async () => {
    sounds.findById.mockResolvedValue(null as never);

    expect((await listen(new ObjectId())).status).toBe(404);
    expect((await listen("not-an-id")).status).toBe(404);
    expect((await listen(soundId, false)).status).toBe(401);
  });
});
