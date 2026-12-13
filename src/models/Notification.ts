import mongoose, { type HydratedDocument, type Model, type Types } from "mongoose";

const { Schema, model, models } = mongoose;

export const NOTIFICATION_TYPES = ["like", "comment", "listen", "follow", "drop", "challenge_result"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface Notification {
  /** Who it is for. */
  userId: Types.ObjectId;
  /** Who caused it. */
  actorId: Types.ObjectId;
  type: NotificationType;
  soundId?: Types.ObjectId;
  game?: string;
  /** The comment text, shortened. */
  text?: string;
  /** challenge_result: the friend's score and yours. */
  score?: number;
  otherScore?: number;
  /** Makes a repeat of the same event a no-op, for example liking, unliking and liking again. */
  dedupeKey: string;
  readAt?: Date;
  createdAt: Date;
}

export type NotificationDocument = HydratedDocument<Notification>;

const notificationSchema = new Schema<Notification>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    actorId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    soundId: { type: Schema.Types.ObjectId, ref: "Sound" },
    game: { type: String },
    text: { type: String, maxlength: 200 },
    score: { type: Number },
    otherScore: { type: Number },
    dedupeKey: { type: String, required: true },
    readAt: { type: Date }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

notificationSchema.index({ userId: 1, dedupeKey: 1 }, { unique: true });
notificationSchema.index({ userId: 1, createdAt: -1 });
// Old notifications clear themselves after 60 days
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 24 * 60 * 60 });

export const NotificationModel =
  (models.Notification as Model<Notification> | undefined) ?? model<Notification>("Notification", notificationSchema);
