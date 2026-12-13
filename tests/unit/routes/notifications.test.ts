import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/config/env.js", () => ({ env: { jwtSecret: "test-secret" } }));
vi.mock("../../../src/db/connect.js", () => ({ isMongoConnected: () => true }));
vi.mock("../../../src/models/Notification.js", async (original) => ({
  ...(await original<object>()),
  NotificationModel: { find: vi.fn(), countDocuments: vi.fn(), updateMany: vi.fn(), bulkWrite: vi.fn() }
}));
vi.mock("../../../src/models/Sound.js", async (original) => ({ ...(await original<object>()), SoundModel: { find: vi.fn() } }));
vi.mock("../../../src/models/User.js", () => ({ UserModel: { find: vi.fn() } }));

const { NotificationModel } = await import("../../../src/models/Notification.js");
const { SoundModel } = await import("../../../src/models/Sound.js");
const { UserModel } = await import("../../../src/models/User.js");
const { default: notificationsRouter } = await import("../../../src/routes/notifications.js");
const { notify } = await import("../../../src/lib/notify.js");

const notes = vi.mocked(NotificationModel);
const sounds = vi.mocked(SoundModel);
const users = vi.mocked(UserModel);

const { ObjectId } = mongoose.Types;
const me = new ObjectId();
const token = jwt.sign({}, "test-secret", { subject: me.toString() });

let server: Server;
let baseUrl: string;

async function call(method: string, path: string, body?: unknown, auth = true) {
  const res = await fetch(`${baseUrl}/notifications${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(auth ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/notifications", notificationsRouter);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  vi.resetAllMocks();
});

describe("GET /notifications", () => {
  it("needs sign-in", async () => {
    expect((await call("GET", "", undefined, false)).status).toBe(401);
  });

  it("returns who did what, marks game ones, and drops ones whose Toone is gone", async () => {
    const pip = new ObjectId();
    const soundId = new ObjectId();
    const goneSound = new ObjectId();
    const row = (extra: object) => ({ _id: new ObjectId(), actorId: pip, createdAt: new Date(), ...extra });

    notes.find.mockReturnValue({
      sort: () => ({
        limit: () => ({
          lean: async () => [
            row({ type: "like", soundId }),
            row({ type: "challenge_result", game: "animal", score: 9, otherScore: 7 }),
            row({ type: "like", soundId: goneSound, readAt: new Date() })
          ]
        })
      })
    } as never);
    notes.countDocuments.mockResolvedValue(2);
    users.find.mockReturnValue({ lean: async () => [{ _id: pip, username: "pip", displayName: "Pip" }] } as never);
    sounds.find.mockReturnValue({ lean: async () => [{ _id: soundId, title: "Rain", placeName: "Oslo" }] } as never);

    const res = await call("GET", "");

    expect(res.body.unread).toBe(2);
    expect(res.body.notifications).toHaveLength(2);
    expect(res.body.notifications[0]).toMatchObject({ type: "like", kind: "globe", actor: { username: "pip" }, sound: { title: "Rain", place: "Oslo" }, read: false });
    expect(res.body.notifications[1]).toMatchObject({ type: "challenge_result", kind: "game", game: "animal", score: 9, otherScore: 7 });
  });
});

describe("POST /notifications/read", () => {
  it("marks the listed ones, or all, only for you", async () => {
    notes.countDocuments.mockResolvedValue(0);
    const id = new ObjectId();

    expect((await call("POST", "/read", { ids: [id.toString(), "junk"] })).status).toBe(200);
    expect(notes.updateMany.mock.calls[0][0]).toMatchObject({ userId: me.toString(), _id: { $in: [id.toString()] } });

    expect((await call("POST", "/read", { all: true })).status).toBe(200);
    expect(notes.updateMany.mock.calls[1][0]).not.toHaveProperty("_id");
  });

  it("asks which ones when you send nothing", async () => {
    expect((await call("POST", "/read", {})).status).toBe(400);
  });
});

describe("notify", () => {
  it("does nothing for your own actions or without a database", () => {
    notify({ userId: me, actorId: me, type: "like", dedupeKey: "x" });
    notify({ userId: new ObjectId(), actorId: me, type: "like", dedupeKey: "y" });
    expect(notes.bulkWrite).not.toHaveBeenCalled();
  });
});
