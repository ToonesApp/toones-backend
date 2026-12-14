import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/config/env.js", () => ({ env: { jwtSecret: "test-secret" } }));
vi.mock("../../../src/db/connect.js", () => ({ isMongoConnected: () => true }));
vi.mock("../../../src/models/Sound.js", async (original) => ({
  ...(await original<object>()),
  SoundModel: { find: vi.fn() }
}));
vi.mock("../../../src/models/Like.js", () => ({ LikeModel: { find: vi.fn() } }));
vi.mock("../../../src/models/Listen.js", () => ({ ListenModel: { find: vi.fn() } }));
vi.mock("../../../src/models/User.js", () => ({ UserModel: { find: vi.fn() } }));

const { SoundModel } = await import("../../../src/models/Sound.js");
const { LikeModel } = await import("../../../src/models/Like.js");
const { ListenModel } = await import("../../../src/models/Listen.js");
const { UserModel } = await import("../../../src/models/User.js");
const { default: soundsRouter } = await import("../../../src/routes/sounds.js");

const sounds = vi.mocked(SoundModel);

const { ObjectId } = mongoose.Types;
const me = new ObjectId();
const someoneElse = new ObjectId();
const token = jwt.sign({}, "test-secret", { subject: me.toString() });

const lean = (value: unknown) => ({ lean: () => Promise.resolve(value) }) as never;

const base = {
  title: "Street music",
  audioUrl: "/sounds/x/audio",
  durationSec: 10,
  category: "music",
  tags: [],
  location: { coordinates: [-74.005974, 40.712776] },
  playCount: 0,
  createdAt: new Date("2026-12-01T00:00:00Z")
};
const theirs = { ...base, _id: new ObjectId(), userId: someoneElse };
const mine = { ...base, _id: new ObjectId(), userId: me };

let server: Server;
let baseUrl: string;
let feedFilter: Record<string, any>;

async function feed(query = "") {
  const res = await fetch(`${baseUrl}/sounds${query}`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

beforeAll(async () => {
  const app = express();
  app.use("/sounds", soundsRouter);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  vi.resetAllMocks();
  sounds.find.mockImplementation(((filter: Record<string, any>) => {
    feedFilter = filter;
    return { sort: () => ({ limit: () => lean([theirs, mine]) }) };
  }) as never);
  vi.mocked(UserModel.find).mockReturnValue(lean([]));
  vi.mocked(ListenModel.find).mockReturnValue(lean([]));
  vi.mocked(LikeModel.find).mockReturnValue(lean([]));
});

describe("GET /sounds locations", () => {
  it("[LOC-03] should round other people's Toones to about 100 m", async () => {
    const { status, body } = await feed();

    expect(status).toBe(200);
    const other = body.sounds.find((s: any) => s.id === theirs._id.toString());
    expect([other.lon, other.lat]).toEqual([-74.006, 40.713]);
  });

  it("[LOC-04] should show the uploader their own Toone's exact spot", async () => {
    const { body } = await feed();

    const own = body.sounds.find((s: any) => s.id === mine._id.toString());
    expect(own.mine).toBe(true);
    expect([own.lon, own.lat]).toEqual([-74.005974, 40.712776]);
  });

  it("[LOC-05] should snap nearby searches to the public grid and at least 1 km, so a tiny circle can't pinpoint a Toone", async () => {
    await feed("?near=-74.005974,40.712776&radiusKm=0.001");

    const [center, radians] = feedFilter.location.$geoWithin.$centerSphere;
    expect(center).toEqual([-74.006, 40.713]);
    expect(radians).toBeCloseTo(1 / 6378.1);
  });
});
