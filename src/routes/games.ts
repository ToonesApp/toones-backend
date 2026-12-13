import { Router, type Response } from "express";
import mongoose from "mongoose";

import { isMongoConnected } from "../db/connect.js";
import { plainLook, type Look } from "../lib/look.js";
import { PRACTICE_GAMES_PER_DAY, XP_PER_DAILY_GAME, XP_PER_PRACTICE_GAME, levelFromXp } from "../lib/xp.js";
import { gameScoreLimiter } from "../middleware/rateLimit.js";
import { optionalAuth, requireAuth } from "../middleware/requireAuth.js";
import { FollowModel } from "../models/Follow.js";
import { GAME_IDS, GAME_MODES, GameScoreModel, type GameId, type GameMode } from "../models/GameScore.js";
import { UserModel } from "../models/User.js";

const router = Router();

/** Far above any real round; rejects absurd values without needing to know each game's exact ceiling. */
export const MAX_GAME_SCORE = 100_000;
const LEADERBOARD_SIZE = 10;

type Best = { today: number | null; allTime: number | null };

function ensureMongo(res: Response): boolean {
  if (isMongoConnected()) {
    return true;
  }

  res.status(503).json({ error: "Database is not connected." });
  return false;
}

const isGame = (value: unknown): value is GameId => GAME_IDS.includes(value as GameId);
const isMode = (value: unknown): value is GameMode => GAME_MODES.includes(value as GameMode);

/** The UTC calendar day, which is when the daily challenge turns over for everyone at once. */
export const utcDay = (date = new Date()) => date.toISOString().slice(0, 10);

async function bestsFor(userId: string, game?: GameId): Promise<Record<string, Best>> {
  const day = utcDay();
  const rows = await GameScoreModel.aggregate<{ _id: GameId; allTime: number; today: number | null }>([
    { $match: { userId: new mongoose.Types.ObjectId(userId), ...(game ? { game } : {}) } },
    {
      $group: {
        _id: "$game",
        allTime: { $max: "$score" },
        today: { $max: { $cond: [{ $eq: ["$day", day] }, "$score", null] } }
      }
    }
  ]);
  const bests: Record<string, Best> = {};

  for (const id of game ? [game] : GAME_IDS) {
    const row = rows.find((r) => r._id === id);
    bests[id] = { today: row?.today ?? null, allTime: row?.allTime ?? null };
  }

  return bests;
}

/** Days in a row, ending today or yesterday, on which the player finished a run. Today not played yet does not break it. */
export function streakFrom(days: string[], today = utcDay()): number {
  const played = new Set(days);
  const dayMs = 24 * 60 * 60 * 1000;
  let cursor = new Date(`${today}T00:00:00Z`).getTime();

  if (!played.has(today)) {
    cursor -= dayMs;
  }

  let streak = 0;

  while (played.has(utcDay(new Date(cursor)))) {
    streak += 1;
    cursor -= dayMs;
  }

  return streak;
}

async function streakFor(userId: string): Promise<number> {
  const days = await GameScoreModel.distinct("day", { userId });
  return streakFrom(days);
}

/** Your best score today and ever for every game, plus your play streak. */
router.get("/bests", requireAuth, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  try {
    const [bests, streak] = await Promise.all([bestsFor(req.auth!.userId), streakFor(req.auth!.userId)]);

    res.json({ bests, streak });
  } catch {
    res.status(500).json({ error: "Could not load your scores." });
  }
});

/**
 * Save a finished run. The daily challenge counts once per player per day: a second attempt is kept out
 * (`saved: false`) and the earlier score stands. Practice runs always save.
 */
router.post("/:game/scores", gameScoreLimiter, requireAuth, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  const { game } = req.params;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const score = Number(body.score);

  if (!isGame(game)) {
    res.status(404).json({ error: "No such game." });
    return;
  }

  if (!isMode(body.mode)) {
    res.status(400).json({ error: "Unknown game mode." });
    return;
  }

  if (!Number.isInteger(score) || score < 0 || score > MAX_GAME_SCORE) {
    res.status(400).json({ error: "Score must be a whole number from 0 to " + MAX_GAME_SCORE + "." });
    return;
  }

  const userId = req.auth!.userId;
  const daily = body.daily === true;
  const day = utcDay();

  try {
    // Practice earns XP only for the first few runs of the day
    const practiceToday = daily ? 0 : await GameScoreModel.countDocuments({ userId, daily: false, day });
    let saved = true;

    try {
      await GameScoreModel.create({ userId, game, mode: body.mode, score, daily, day });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) {
        throw error;
      }

      saved = false; // today's daily challenge was already scored
    }

    const gained = !saved ? 0 : daily ? XP_PER_DAILY_GAME : practiceToday < PRACTICE_GAMES_PER_DAY ? XP_PER_PRACTICE_GAME : 0;
    const user = gained ? await UserModel.findByIdAndUpdate(userId, { $inc: { xp: gained } }, { new: true }) : await UserModel.findById(userId, "xp");
    const xp = user?.xp ?? 0;

    res.status(saved ? 201 : 200).json({ saved, best: (await bestsFor(userId, game))[game], gained, xp, level: levelFromXp(xp), streak: await streakFor(userId) });
  } catch {
    res.status(500).json({ error: "Could not save your score." });
  }
});

type Row = { _id: mongoose.Types.ObjectId; score: number };
type Player = { _id: mongoose.Types.ObjectId; username: string; displayName: string; look?: Look };

/** Top ten: today's daily-challenge scores, or each player's best ever. Open to guests. */
router.get("/:game/leaderboard", optionalAuth, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  const { game } = req.params;

  if (!isGame(game)) {
    res.status(404).json({ error: "No such game." });
    return;
  }

  const scope = req.query.scope === "daily" ? "daily" : "all";
  const audience = req.query.audience === "friends" ? "friends" : "everyone";
  const day = utcDay();

  if (audience === "friends" && !req.auth) {
    res.status(401).json({ error: "Sign in to see your friends' scores." });
    return;
  }

  try {
    // Friends are the people you follow, plus you
    const circle =
      audience === "friends"
        ? {
            userId: {
              $in: [
                new mongoose.Types.ObjectId(req.auth!.userId),
                ...(await FollowModel.find({ followerId: req.auth!.userId }, "followingId").lean()).map((f) => f.followingId)
              ]
            }
          }
        : {};

    const rows =
      scope === "daily"
        ? await GameScoreModel.aggregate<Row>([
            { $match: { game, daily: true, day, ...circle } },
            { $project: { _id: "$userId", score: 1 } },
            { $sort: { score: -1, _id: 1 } },
            { $limit: LEADERBOARD_SIZE }
          ])
        : await GameScoreModel.aggregate<Row>([
            { $match: { game, ...circle } },
            { $group: { _id: "$userId", score: { $max: "$score" } } },
            { $sort: { score: -1, _id: 1 } },
            { $limit: LEADERBOARD_SIZE }
          ]);

    const players = (await UserModel.find({ _id: { $in: rows.map((r) => r._id) } }, "username displayName look").lean()) as unknown as Player[];
    const me = req.auth?.userId;

    res.json({
      scope,
      audience,
      day,
      entries: rows.flatMap((row) => {
        const player = players.find((p) => String(p._id) === String(row._id));

        return player
          ? [
              {
                username: player.username,
                displayName: player.displayName,
                look: player.look ? plainLook(player.look) : null,
                score: row.score,
                isMe: me === String(row._id)
              }
            ]
          : [];
      })
    });
  } catch {
    res.status(500).json({ error: "Could not load the leaderboard." });
  }
});

export default router;
