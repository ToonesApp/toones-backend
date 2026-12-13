import { Router, type Response } from "express";
import mongoose from "mongoose";

import { isMongoConnected } from "../db/connect.js";
import { plainLook, type Look } from "../lib/look.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { NotificationModel } from "../models/Notification.js";
import { SoundModel } from "../models/Sound.js";
import { UserModel } from "../models/User.js";

const router = Router();

const LIST_SIZE = 30;
const MAX_IDS = 100;

type Row = {
  _id: mongoose.Types.ObjectId;
  actorId: mongoose.Types.ObjectId;
  type: string;
  soundId?: mongoose.Types.ObjectId;
  game?: string;
  text?: string;
  score?: number;
  otherScore?: number;
  readAt?: Date;
  createdAt: Date;
};
type Actor = { _id: mongoose.Types.ObjectId; username: string; displayName: string; look?: Look };
type SoundBit = { _id: mongoose.Types.ObjectId; title: string; placeName?: string };

function ensureMongo(res: Response): boolean {
  if (isMongoConnected()) {
    return true;
  }

  res.status(503).json({ error: "Database is not connected." });
  return false;
}

/** Your notifications, newest first, with who did it and which Toone it was about. */
router.get("/", requireAuth, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  const me = req.auth!.userId;

  try {
    const [rows, unread] = await Promise.all([
      NotificationModel.find({ userId: me }).sort({ createdAt: -1 }).limit(LIST_SIZE).lean() as unknown as Promise<Row[]>,
      NotificationModel.countDocuments({ userId: me, readAt: { $exists: false } })
    ]);
    const [actors, sounds] = await Promise.all([
      UserModel.find({ _id: { $in: rows.map((r) => r.actorId) } }, "username displayName look").lean() as unknown as Promise<Actor[]>,
      SoundModel.find({ _id: { $in: rows.flatMap((r) => (r.soundId ? [r.soundId] : [])) } }, "title placeName").lean() as unknown as Promise<SoundBit[]>
    ]);

    const notifications = rows.flatMap((r) => {
      const actor = actors.find((a) => String(a._id) === String(r.actorId));
      const sound = r.soundId ? sounds.find((s) => String(s._id) === String(r.soundId)) : undefined;

      // A Toone that has since been deleted, or a person who has left, leaves nothing to show
      if (!actor || (r.soundId && !sound)) {
        return [];
      }

      return [
        {
          id: String(r._id),
          type: r.type,
          kind: r.type === "challenge_result" ? "game" : "globe",
          actor: { username: actor.username, displayName: actor.displayName, look: actor.look ? plainLook(actor.look) : null },
          sound: sound ? { id: String(sound._id), title: sound.title, place: sound.placeName ?? "" } : null,
          game: r.game ?? null,
          text: r.text ?? "",
          score: r.score ?? null,
          otherScore: r.otherScore ?? null,
          read: !!r.readAt,
          createdAt: r.createdAt.toISOString()
        }
      ];
    });

    res.json({ notifications, unread });
  } catch {
    res.status(500).json({ error: "Could not load notifications." });
  }
});

/** Mark some notifications read (`ids`), or all of them (`all: true`). */
router.post("/read", requireAuth, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  const body = (req.body ?? {}) as { ids?: unknown; all?: unknown };
  const me = req.auth!.userId;
  const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string" && mongoose.isValidObjectId(id)).slice(0, MAX_IDS) : [];

  if (body.all !== true && !ids.length) {
    res.status(400).json({ error: "Say which notifications to mark read." });
    return;
  }

  try {
    await NotificationModel.updateMany({ userId: me, readAt: { $exists: false }, ...(body.all === true ? {} : { _id: { $in: ids } }) }, { $set: { readAt: new Date() } });
    res.json({ unread: await NotificationModel.countDocuments({ userId: me, readAt: { $exists: false } }) });
  } catch {
    res.status(500).json({ error: "Could not update notifications." });
  }
});

export default router;
