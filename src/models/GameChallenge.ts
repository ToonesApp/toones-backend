import mongoose, { type HydratedDocument, type Model, type Types } from "mongoose";

import { GAME_IDS, GAME_MODES, type GameId, type GameMode } from "./GameScore.js";

const { Schema, model, models } = mongoose;

export interface GameChallenge {
  fromId: Types.ObjectId;
  toId: Types.ObjectId;
  game: GameId;
  mode: GameMode;
  /** Deals the same rounds to both players. */
  seed: number;
  fromScore: number;
  /** Set when the friend has played it. */
  toScore?: number;
  createdAt: Date;
  playedAt?: Date;
}

export type GameChallengeDocument = HydratedDocument<GameChallenge>;

const gameChallengeSchema = new Schema<GameChallenge>(
  {
    fromId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    toId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    game: { type: String, enum: GAME_IDS, required: true },
    mode: { type: String, enum: GAME_MODES, required: true },
    seed: { type: Number, required: true, min: 0, max: 4294967295 },
    fromScore: { type: Number, required: true, min: 0 },
    toScore: { type: Number, min: 0 },
    playedAt: { type: Date }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

gameChallengeSchema.index({ toId: 1, createdAt: -1 });
gameChallengeSchema.index({ fromId: 1, createdAt: -1 });

export const GameChallengeModel =
  (models.GameChallenge as Model<GameChallenge> | undefined) ?? model<GameChallenge>("GameChallenge", gameChallengeSchema);
