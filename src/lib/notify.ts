import mongoose from "mongoose";

import { NotificationModel, type NotificationType } from "../models/Notification.js";

export type NewNotification = {
  userId: mongoose.Types.ObjectId | string;
  actorId: mongoose.Types.ObjectId | string;
  type: NotificationType;
  /** Unique per recipient and event. */
  dedupeKey: string;
  soundId?: mongoose.Types.ObjectId | string;
  game?: string;
  text?: string;
  score?: number;
  otherScore?: number;
};

/**
 * Records something for a user to see later. It never blocks or fails the request that caused it:
 * a missing notification is better than a failed like. Skips doing things to yourself, and repeats.
 */
export function notify(items: NewNotification | NewNotification[]): void {
  const list = (Array.isArray(items) ? items : [items]).filter((n) => String(n.userId) !== String(n.actorId));

  if (!list.length || mongoose.connection.readyState !== 1) {
    return;
  }

  void NotificationModel.bulkWrite(
    // Mongoose casts the ids and fields to the schema types
    list.map((n) => ({
      updateOne: { filter: { userId: n.userId, dedupeKey: n.dedupeKey }, update: { $setOnInsert: n }, upsert: true }
    })) as never,
    { ordered: false }
  ).catch(() => undefined);
}
