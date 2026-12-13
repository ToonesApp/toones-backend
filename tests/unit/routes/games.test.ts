import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/config/env.js", () => ({ env: { jwtSecret: "test-secret" } }));
vi.mock("../../../src/db/connect.js", () => ({ isMongoConnected: () => true }));
vi.mock("../../../src/models/GameScore.js", async (original) => ({
  ...(await original<object>()),
  GameScoreModel: { create: vi.fn(), aggregate: vi.fn(), countDocuments: vi.fn(), distinct: vi.fn() }
}));
vi.mock("../../../src/models/User.js", () => ({ UserModel: { find: vi.fn(), findOne: vi.fn(), findById: vi.fn(), findByIdAndUpdate: vi.fn() } }));
vi.mock("../../../src/models/Follow.js", () => ({ FollowModel: { find: vi.fn(), exists: vi.fn() } }));
vi.mock("../../../src/models/GameChallenge.js", () => ({
  GameChallengeModel: { create: vi.fn(), countDocuments: vi.fn(), find: vi.fn(), findOneAndUpdate: vi.fn() }
}));

const { GameScoreModel } = await import("../../../src/models/GameScore.js");
const { UserModel } = await import("../../../src/models/User.js");
const { FollowModel } = await import("../../../src/models/Follow.js");
const { GameChallengeModel } = await import("../../../src/models/GameChallenge.js");
const { default: gamesRouter, utcDay, streakFrom } = await import("../../../src/routes/games.js");

const scores = vi.mocked(GameScoreModel);
const users = vi.mocked(UserModel);
const follows = vi.mocked(FollowModel);
const challenges = vi.mocked(GameChallengeModel);

const { ObjectId } = mongoose.Types;
const userId = new ObjectId();
const token = jwt.sign({}, "test-secret", { subject: userId.toString() });

let server: Server;
let baseUrl: string;

async function call(method: string, path: string, body?: unknown, auth = true) {
  const res = await fetch(`${baseUrl}/games${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(auth ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/games", gamesRouter);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  vi.resetAllMocks();
});

describe("POST /games/:game/scores", () => {
  it("needs a signed-in player", async () => {
    expect((await call("POST", "/animal/scores", { score: 5, mode: "choice" }, false)).status).toBe(401);
  });

  it("rejects an unknown game, mode or score", async () => {
    expect((await call("POST", "/chess/scores", { score: 5, mode: "choice" })).status).toBe(404);
    expect((await call("POST", "/animal/scores", { score: 5, mode: "hard" })).status).toBe(400);
    expect((await call("POST", "/animal/scores", { score: -1, mode: "choice" })).status).toBe(400);
    expect((await call("POST", "/animal/scores", { score: 1.5, mode: "choice" })).status).toBe(400);
    expect((await call("POST", "/animal/scores", { score: 1e9, mode: "choice" })).status).toBe(400);
    expect(scores.create).not.toHaveBeenCalled();
  });

  it("saves a run for the player in the token and returns their bests", async () => {
    scores.aggregate.mockResolvedValue([{ _id: "animal", allTime: 8, today: 8 }]);
    users.findByIdAndUpdate.mockResolvedValue({ xp: 115 } as never);
    const res = await call("POST", "/animal/scores", { score: 8, mode: "choice", daily: true });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ saved: true, best: { today: 8, allTime: 8 }, gained: 15, xp: 115, level: 2 });
    expect(scores.create).toHaveBeenCalledWith(expect.objectContaining({ userId: userId.toString(), game: "animal", score: 8, daily: true, day: utcDay() }));
  });

  it("keeps the earlier score when today's daily challenge was already played", async () => {
    scores.create.mockRejectedValue(Object.assign(new Error("duplicate"), { code: 11000 }));
    scores.aggregate.mockResolvedValue([{ _id: "animal", allTime: 9, today: 9 }]);
    users.findById.mockResolvedValue({ xp: 100 } as never);
    const res = await call("POST", "/animal/scores", { score: 3, mode: "choice", daily: true });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ saved: false, best: { today: 9, allTime: 9 }, gained: 0, xp: 100, level: 2 });
    expect(users.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it("gives practice runs a little XP, but only the first few each day", async () => {
    scores.aggregate.mockResolvedValue([]);
    users.findByIdAndUpdate.mockResolvedValue({ xp: 5 } as never);
    users.findById.mockResolvedValue({ xp: 40 } as never);

    scores.countDocuments.mockResolvedValue(4);
    expect((await call("POST", "/animal/scores", { score: 2, mode: "choice" })).body.gained).toBe(5);

    scores.countDocuments.mockResolvedValue(5);
    expect((await call("POST", "/animal/scores", { score: 2, mode: "choice" })).body.gained).toBe(0);
  });
});

describe("GET /games/bests", () => {
  it("needs a signed-in player", async () => {
    expect((await call("GET", "/bests", undefined, false)).status).toBe(401);
  });

  it("returns every game, with nulls for games not played", async () => {
    scores.aggregate.mockResolvedValue([{ _id: "language", allTime: 7, today: null }]);
    const res = await call("GET", "/bests");

    expect(res.body.streak).toBe(0);
    expect(res.body.bests).toEqual({
      language: { today: null, allTime: 7 },
      instrument: { today: null, allTime: null },
      animal: { today: null, allTime: null }
    });
  });
});

describe("streakFrom", () => {
  it("counts consecutive days ending today", () => {
    expect(streakFrom(["2026-12-13", "2026-12-12", "2026-12-11"], "2026-12-13")).toBe(3);
  });

  it("keeps the streak alive until the day is over", () => {
    expect(streakFrom(["2026-12-12", "2026-12-11"], "2026-12-13")).toBe(2);
  });

  it("breaks on a missed day and is zero with no plays", () => {
    expect(streakFrom(["2026-12-13", "2026-12-11"], "2026-12-13")).toBe(1);
    expect(streakFrom(["2026-12-10"], "2026-12-13")).toBe(0);
    expect(streakFrom([], "2026-12-13")).toBe(0);
  });
});

describe("GET /games/:game/leaderboard", () => {
  it("is open to guests and marks the caller's own row", async () => {
    const other = new ObjectId();
    scores.aggregate.mockResolvedValue([
      { _id: userId, score: 9 },
      { _id: other, score: 6 }
    ]);
    users.find.mockReturnValue({
      lean: async () => [
        { _id: userId, username: "me", displayName: "Me" },
        { _id: other, username: "them", displayName: "Them" }
      ]
    } as never);

    const guest = await call("GET", "/animal/leaderboard?scope=daily", undefined, false);
    expect(guest.status).toBe(200);
    expect(guest.body.entries.map((e: any) => e.isMe)).toEqual([false, false]);

    const signedIn = await call("GET", "/animal/leaderboard?scope=all");
    expect(signedIn.body.scope).toBe("all");
    expect(signedIn.body.entries).toMatchObject([
      { username: "me", score: 9, isMe: true },
      { username: "them", score: 6, isMe: false }
    ]);
  });

  it("limits the board to you and the people you follow when asked", async () => {
    const friend = new ObjectId();
    follows.find.mockReturnValue({ lean: async () => [{ followingId: friend }] } as never);
    scores.aggregate.mockResolvedValue([]);
    users.find.mockReturnValue({ lean: async () => [] } as never);

    const res = await call("GET", "/animal/leaderboard?scope=all&audience=friends");
    const match = (scores.aggregate.mock.calls[0][0] as any[])[0].$match;

    expect(res.body.audience).toBe("friends");
    expect(match.userId.$in.map(String)).toEqual([userId.toString(), friend.toString()]);
  });

  it("asks guests to sign in for the friends board", async () => {
    expect((await call("GET", "/animal/leaderboard?audience=friends", undefined, false)).status).toBe(401);
  });

  it("404s for an unknown game", async () => {
    expect((await call("GET", "/chess/leaderboard", undefined, false)).status).toBe(404);
  });
});

describe("challenges", () => {
  const friendId = new ObjectId();
  const send = (extra: Record<string, unknown> = {}) =>
    call("POST", "/challenges", { to: "@Pip", game: "animal", mode: "choice", seed: 123, score: 7, ...extra });

  beforeEach(() => {
    users.findOne.mockReturnValue({ lean: async () => ({ _id: friendId }) } as never);
    follows.exists.mockResolvedValue({ _id: friendId } as never);
    challenges.countDocuments.mockResolvedValue(0);
    challenges.create.mockResolvedValue({ _id: new ObjectId() } as never);
  });

  it("sends a challenge to someone you follow", async () => {
    const res = await send();

    expect(res.status).toBe(201);
    expect(users.findOne).toHaveBeenCalledWith({ username: "pip" }, "_id");
    expect(challenges.create).toHaveBeenCalledWith(expect.objectContaining({ fromId: userId.toString(), toId: friendId, seed: 123, fromScore: 7 }));
  });

  it("refuses strangers, yourself, bad input and floods", async () => {
    follows.exists.mockResolvedValue(null as never);
    expect((await send()).status).toBe(403);

    follows.exists.mockResolvedValue({ _id: friendId } as never);
    users.findOne.mockReturnValue({ lean: async () => ({ _id: userId }) } as never);
    expect((await send()).status).toBe(404);

    users.findOne.mockReturnValue({ lean: async () => ({ _id: friendId }) } as never);
    expect((await send({ seed: -1 })).status).toBe(400);
    expect((await send({ game: "chess" })).status).toBe(400);

    challenges.countDocuments.mockResolvedValue(5);
    expect((await send()).status).toBe(429);
    expect((await call("POST", "/challenges", {}, false)).status).toBe(401);
  });

  it("lists sent and received challenges with the other player", async () => {
    const row = (from: mongoose.Types.ObjectId, to: mongoose.Types.ObjectId, toScore?: number) => ({
      _id: new ObjectId(), fromId: from, toId: to, game: "animal", mode: "choice", seed: 1, fromScore: 7, toScore, createdAt: new Date()
    });
    challenges.find.mockReturnValue({ sort: () => ({ limit: () => ({ lean: async () => [row(friendId, userId), row(userId, friendId, 9)] }) }) } as never);
    users.find.mockReturnValue({ lean: async () => [{ _id: friendId, username: "pip", displayName: "Pip" }] } as never);

    const res = await call("GET", "/challenges");

    expect(res.body.challenges).toMatchObject([
      { direction: "received", status: "open", other: { username: "pip" } },
      { direction: "sent", status: "done", toScore: 9 }
    ]);
  });

  it("records the recipient's score once", async () => {
    const id = new ObjectId();
    challenges.findOneAndUpdate.mockReturnValue({
      lean: async () => ({ _id: id, fromId: friendId, toId: userId, game: "animal", mode: "choice", seed: 1, fromScore: 7, toScore: 9, createdAt: new Date() })
    } as never);
    users.find.mockReturnValue({ lean: async () => [] } as never);

    const res = await call("POST", `/challenges/${id}/result`, { score: 9 });

    expect(res.status).toBe(200);
    expect(res.body.challenge).toMatchObject({ toScore: 9, status: "done" });
    expect(challenges.findOneAndUpdate).toHaveBeenCalledWith({ _id: id.toString(), toId: userId.toString(), toScore: { $exists: false } }, expect.anything(), expect.anything());
  });

  it("404s when the challenge is not open for you", async () => {
    challenges.findOneAndUpdate.mockReturnValue({ lean: async () => null } as never);

    expect((await call("POST", `/challenges/${new ObjectId()}/result`, { score: 9 })).status).toBe(404);
    expect((await call("POST", "/challenges/nope/result", { score: 9 })).status).toBe(404);
  });
});
