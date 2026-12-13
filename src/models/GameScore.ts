import mongoose, { type HydratedDocument, type Model, type Types } from "mongoose";

const { Schema, model, models } = mongoose;

export const GAME_IDS = ["language", "instrument", "animal"] as const;
export const GAME_MODES = ["choice", "type", "pin"] as const;

export type GameId = (typeof GAME_IDS)[number];
export type GameMode = (typeof GAME_MODES)[number];

export interface GameScore {
  userId: Types.ObjectId;
  game: GameId;
  mode: GameMode;
  score: number;
  /** True for the once-a-day challenge, which counts for the daily leaderboard. */
  daily: boolean;
  /** UTC calendar day, YYYY-MM-DD. */
  day: string;
  createdAt: Date;
}

export type GameScoreDocument = HydratedDocument<GameScore>;

const gameScoreSchema = new Schema<GameScore>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    game: { type: String, enum: GAME_IDS, required: true },
    mode: { type: String, enum: GAME_MODES, required: true },
    score: { type: Number, required: true, min: 0 },
    daily: { type: Boolean, required: true, default: false },
    day: { type: String, required: true }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

// One daily-challenge score per player, game and day, enforced by the database so two quick requests cannot both count.
gameScoreSchema.index({ userId: 1, game: 1, day: 1 }, { unique: true, partialFilterExpression: { daily: true } });
gameScoreSchema.index({ game: 1, daily: 1, day: 1, score: -1 });
gameScoreSchema.index({ game: 1, score: -1 });
gameScoreSchema.index({ userId: 1, game: 1 });

export const GameScoreModel =
  (models.GameScore as Model<GameScore> | undefined) ?? model<GameScore>("GameScore", gameScoreSchema);
