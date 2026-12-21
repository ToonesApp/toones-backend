import { Router, type Request, type Response } from "express";
import mongoose from "mongoose";
import multer from "multer";

import { isMongoConnected } from "../db/connect.js";
import { MAX_AUDIO_BYTES, audioLength, deleteAudio, normalizeAudioMime, openAudio, storeAudio } from "../lib/audio.js";
import { coarseCoordinate, coarseRadiusKm } from "../lib/location.js";
import { plainLook, type Look } from "../lib/look.js";
import { MAX_PHOTOS_PER_SOUND, MAX_PHOTO_BYTES, deletePhoto, openPhoto, photoLength, sniffImageMime, storePhoto } from "../lib/photo.js";
import { removeSounds } from "../lib/removeSounds.js";
import { XP_PER_DROP, XP_PER_LISTEN, levelFromXp } from "../lib/xp.js";
import { deleteSoundLimiter, likeLimiter, likersLimiter } from "../middleware/rateLimit.js";
import { signMediaPath, requireSignedMedia } from "../middleware/mediaUrl.js";
import { notify } from "../lib/notify.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { FollowModel } from "../models/Follow.js";
import { LikeModel } from "../models/Like.js";
import { ListenModel } from "../models/Listen.js";
import { SoundModel, type SoundCategory } from "../models/Sound.js";
import { UserModel } from "../models/User.js";

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AUDIO_BYTES, files: 1 }
});

const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_BYTES, files: 1 }
});

const defaultFeedLimit = 100;
const maxFeedLimit = 200;
const defaultLikersLimit = 50;
const maxLikersLimit = 100;
const maxTags = 8;
/** How many followers hear about a new drop; a cap so one drop never fans out to thousands of writes. */
const FOLLOWER_NOTIFY_LIMIT = 500;

type SoundLean = {
  _id: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  title: string;
  description?: string;
  audioUrl: string;
  durationSec: number;
  category: SoundCategory;
  tags: string[];
  location: { coordinates: [number, number] };
  placeName?: string;
  photos?: { fileId: mongoose.Types.ObjectId; mime: string }[];
  playCount: number;
  /** Missing on sounds saved before likes existed. */
  likeCount?: number;
  /** Missing on sounds saved before comments existed. */
  commentCount?: number;
  createdAt: Date;
};

type Author = { id: string; username: string; displayName: string; look: Look | null };

function ensureMongo(res: Response): boolean {
  if (isMongoConnected()) {
    return true;
  }

  res.status(503).json({ error: "Database is not connected." });
  return false;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: number }).code === 11000
  );
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Absolute URL of this API as the client reached it (honors `trust proxy` on Render). */
function origin(req: Request): string {
  return `${req.protocol}://${req.get("host")}`;
}

function photoUrls(req: Request, sound: Pick<SoundLean, "_id" | "photos">): string[] {
  return (sound.photos ?? []).map(
    (photo) => `${origin(req)}${signMediaPath(`/sounds/${sound._id.toString()}/photos/${photo.fileId.toString()}`)}`
  );
}

function publicSound(
  req: Request,
  sound: SoundLean,
  author: Author | undefined,
  listened: boolean,
  liked: boolean
) {
  const [lon, lat] = sound.location.coordinates;
  const mine = req.auth?.userId === sound.userId.toString();

  return {
    id: sound._id.toString(),
    title: sound.title,
    description: sound.description ?? "",
    category: sound.category,
    tags: sound.tags,
    durationSec: sound.durationSec,
    // Only the uploader sees the exact spot; everyone else gets the neighborhood.
    lon: mine ? lon : coarseCoordinate(lon),
    lat: mine ? lat : coarseCoordinate(lat),
    placeName: sound.placeName ?? "",
    playCount: sound.playCount,
    likeCount: sound.likeCount ?? 0,
    commentCount: sound.commentCount ?? 0,
    // Audio stored by this API is saved as a relative path; make it absolute and sign it for the client.
    audioUrl: sound.audioUrl.startsWith("/") ? `${origin(req)}${signMediaPath(sound.audioUrl)}` : sound.audioUrl,
    photos: photoUrls(req, sound),
    createdAt: sound.createdAt.toISOString(),
    author: author ?? null,
    mine,
    listened,
    liked
  };
}

async function authorsById(ids: mongoose.Types.ObjectId[]): Promise<Map<string, Author>> {
  const users = await UserModel.find({ _id: { $in: ids } }, "username displayName look").lean();

  return new Map(
    users.map((user) => [
      user._id.toString(),
      {
        id: user._id.toString(),
        username: user.username,
        displayName: user.displayName,
        look: user.look ? plainLook(user.look) : null
      }
    ])
  );
}

/** Runs multer for one request and turns its errors into JSON responses. */
function receiveFile(
  req: Request,
  res: Response,
  receive: ReturnType<typeof upload.single>,
  tooLarge: string
): Promise<boolean> {
  return new Promise((resolve) => {
    receive(req, res, (error: unknown) => {
      if (!error) {
        resolve(true);
        return;
      }

      if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
        res.status(413).json({ error: tooLarge });
      } else {
        res.status(400).json({ error: "Could not read the upload." });
      }

      resolve(false);
    });
  });
}

/** Create a sound: multipart form with an `audio` file plus title, category, lon, lat, durationSec. */
router.post("/", requireAuth, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  if (!(await receiveFile(req, res, upload.single("audio"), `Audio must be under ${MAX_AUDIO_BYTES / (1024 * 1024)} MB.`))) {
    return;
  }

  const body = req.body as Record<string, unknown>;
  const title = text(body.title);
  const description = text(body.description);
  const placeName = text(body.placeName);
  const category = text(body.category);
  const lon = Number(body.lon);
  const lat = Number(body.lat);
  const durationSec = Math.round(Number(body.durationSec));
  const tags = text(body.tags)
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, maxTags);

  if (!req.file) {
    res.status(400).json({ error: "An audio file is required." });
    return;
  }

  const mime = normalizeAudioMime(req.file.mimetype);

  if (!mime) {
    res.status(400).json({ error: "Unsupported audio type." });
    return;
  }

  if (title.length < 1 || title.length > 80) {
    res.status(400).json({ error: "Title must be 1-80 characters." });
    return;
  }

  if (description.length > 280 || placeName.length > 120) {
    res.status(400).json({ error: "Description or place name is too long." });
    return;
  }

  if (category.length < 1 || category.length > 80) {
    res.status(400).json({ error: "A category is required." });
    return;
  }

  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) {
    res.status(400).json({ error: "A valid lon/lat location is required." });
    return;
  }

  if (!Number.isFinite(durationSec) || durationSec < 1 || durationSec > 60) {
    res.status(400).json({ error: "Duration must be 1-60 seconds." });
    return;
  }

  const userId = new mongoose.Types.ObjectId(req.auth?.userId);
  const soundId = new mongoose.Types.ObjectId();
  let audioFileId: mongoose.Types.ObjectId | undefined;

  try {
    audioFileId = await storeAudio(req.file.buffer, `${soundId.toString()}.${mime.split("/")[1]}`, mime);

    const sound = await SoundModel.create({
      _id: soundId,
      userId,
      title,
      description: description || undefined,
      audioUrl: `/sounds/${soundId.toString()}/audio`,
      audioFileId,
      audioMime: mime,
      durationSec,
      category,
      tags,
      location: { type: "Point", coordinates: [lon, lat] },
      placeName: placeName || undefined
    });

    const user = await UserModel.findByIdAndUpdate(userId, { $inc: { xp: XP_PER_DROP } }, { new: true });
    const authors = await authorsById([userId]);

    // Tell the people who follow you
    void Promise.resolve()
      .then(() => FollowModel.find({ followingId: userId }, "followerId").limit(FOLLOWER_NOTIFY_LIMIT).lean())
      .then((rows) => notify(rows.map((f) => ({ userId: f.followerId, actorId: userId, type: "drop" as const, soundId, dedupeKey: `drop:${soundId}` }))))
      .catch(() => undefined);

    res.status(201).json({
      sound: publicSound(req, sound.toObject() as unknown as SoundLean, authors.get(userId.toString()), false, false),
      xp: user?.xp ?? 0,
      level: user?.level ?? 1
    });
  } catch {
    // Do not leave an orphaned audio file behind when the document could not be created.
    if (audioFileId) {
      await deleteAudio(audioFileId);
    }

    res.status(500).json({ error: "Could not save sound." });
  }
});

/**
 * The feed, newest first. Optional query: `category` (comma list), `limit`, `before` (ISO date cursor),
 * and `near=lon,lat` with `radiusKm` to restrict to a circle.
 */
router.get("/", requireAuth, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  const filter: Record<string, unknown> = {};

  const categories = text(req.query.category)
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  if (categories.length > 0) {
    filter.category = { $in: categories };
  }

  const before = new Date(text(req.query.before));

  if (!Number.isNaN(before.getTime())) {
    filter.createdAt = { $lt: before };
  }

  const near = text(req.query.near).split(",").map(Number);
  const radiusKm = Number(req.query.radiusKm);

  if (near.length === 2 && near.every(Number.isFinite) && Number.isFinite(radiusKm) && radiusKm > 0) {
    // $geoWithin keeps the createdAt ordering, unlike $near.
    filter.location = { $geoWithin: { $centerSphere: [near.map(coarseCoordinate), coarseRadiusKm(radiusKm) / 6378.1] } };
  }

  const requested = Number(req.query.limit);
  const limit = Number.isFinite(requested) ? Math.min(Math.max(Math.floor(requested), 1), maxFeedLimit) : defaultFeedLimit;

  try {
    const sounds = (await SoundModel.find(filter).sort({ createdAt: -1 }).limit(limit).lean()) as unknown as SoundLean[];
    const authors = await authorsById([...new Set(sounds.map((sound) => sound.userId.toString()))].map((id) => new mongoose.Types.ObjectId(id)));

    const listened = new Set<string>();
    const liked = new Set<string>();

    if (req.auth?.userId && sounds.length > 0) {
      const mine = { userId: req.auth.userId, soundId: { $in: sounds.map((sound) => sound._id) } };
      const [listens, likes] = await Promise.all([
        ListenModel.find(mine, "soundId").lean(),
        LikeModel.find(mine, "soundId").lean()
      ]);

      for (const listen of listens) {
        listened.add(listen.soundId.toString());
      }

      for (const like of likes) {
        liked.add(like.soundId.toString());
      }
    }

    const last = sounds[sounds.length - 1];

    res.status(200).json({
      sounds: sounds.map((sound) =>
        publicSound(
          req,
          sound,
          authors.get(sound.userId.toString()),
          listened.has(sound._id.toString()),
          liked.has(sound._id.toString())
        )
      ),
      nextBefore: sounds.length === limit && last ? last.createdAt.toISOString() : null
    });
  } catch {
    res.status(500).json({ error: "Could not load sounds." });
  }
});

/** Stream a sound's audio. Gated by a short-lived signed URL so a plain <audio> can load it. */
router.get("/:id/audio", requireSignedMedia, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(404).json({ error: "Sound not found." });
    return;
  }

  const sound = await SoundModel.findById(req.params.id, "audioUrl audioFileId audioMime").lean();

  if (!sound) {
    res.status(404).json({ error: "Sound not found." });
    return;
  }

  if (!sound.audioFileId) {
    // Seeded or externally hosted audio: send the client to where it actually lives.
    if (/^https?:\/\//i.test(sound.audioUrl)) {
      res.redirect(302, sound.audioUrl);
      return;
    }

    res.status(404).json({ error: "Audio not found." });
    return;
  }

  const length = await audioLength(sound.audioFileId);

  if (length === null) {
    res.status(404).json({ error: "Audio not found." });
    return;
  }

  res.set({
    // Only the allow-listed MIME type is ever served, and sniffing is disabled.
    "Content-Type": sound.audioMime ?? "audio/webm",
    "Content-Length": String(length),
    "X-Content-Type-Options": "nosniff",
    // The file behind an id never changes, so clients may cache it indefinitely.
    "Cache-Control": "public, max-age=31536000, immutable"
  });

  const stream = openAudio(sound.audioFileId);

  stream.on("error", () => {
    if (!res.headersSent) {
      res.status(500).json({ error: "Could not read audio." });
    } else {
      res.destroy();
    }
  });

  stream.pipe(res);
});

/** Add a photo of the place (multipart `photo`: JPEG, PNG or WebP). Only the sound's uploader may add photos. */
router.post("/:id/photos", requireAuth, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(404).json({ error: "Sound not found." });
    return;
  }

  const soundId = new mongoose.Types.ObjectId(req.params.id);
  const userId = new mongoose.Types.ObjectId(req.auth?.userId);
  const sound = await SoundModel.findById(soundId, "userId photos").lean();

  if (!sound) {
    res.status(404).json({ error: "Sound not found." });
    return;
  }

  if (!sound.userId.equals(userId)) {
    res.status(403).json({ error: "Only the uploader can add photos." });
    return;
  }

  if ((sound.photos?.length ?? 0) >= MAX_PHOTOS_PER_SOUND) {
    res.status(409).json({ error: `A Toone can have at most ${MAX_PHOTOS_PER_SOUND} photos.` });
    return;
  }

  if (!(await receiveFile(req, res, photoUpload.single("photo"), `Photos must be under ${MAX_PHOTO_BYTES / (1024 * 1024)} MB.`))) {
    return;
  }

  if (!req.file) {
    res.status(400).json({ error: "A photo file is required." });
    return;
  }

  const mime = sniffImageMime(req.file.buffer);

  if (!mime) {
    res.status(400).json({ error: "Photos must be JPEG, PNG or WebP." });
    return;
  }

  let fileId: mongoose.Types.ObjectId | undefined;

  try {
    fileId = await storePhoto(req.file.buffer, `${soundId.toString()}.${mime.split("/")[1]}`, mime);

    // The size check is repeated in the update so two parallel uploads cannot exceed the limit.
    const updated = await SoundModel.findOneAndUpdate(
      { _id: soundId, userId, [`photos.${MAX_PHOTOS_PER_SOUND - 1}`]: { $exists: false } },
      { $push: { photos: { fileId, mime } } },
      { new: true, projection: "photos" }
    ).lean();

    if (!updated) {
      await deletePhoto(fileId);
      res.status(409).json({ error: `A Toone can have at most ${MAX_PHOTOS_PER_SOUND} photos.` });
      return;
    }

    res.status(201).json({ photos: photoUrls(req, updated as unknown as Pick<SoundLean, "_id" | "photos">) });
  } catch {
    if (fileId) {
      await deletePhoto(fileId);
    }

    res.status(500).json({ error: "Could not save photo." });
  }
});

/** Delete your own Toone with its listens, audio and photos. The drop XP it earned is taken back, never below 0. */
router.delete("/:id", deleteSoundLimiter, requireAuth, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(404).json({ error: "Sound not found." });
    return;
  }

  const userId = new mongoose.Types.ObjectId(req.auth?.userId);
  const sound = await SoundModel.findById(req.params.id, "userId audioFileId photos").lean();

  if (!sound) {
    res.status(404).json({ error: "Sound not found." });
    return;
  }

  if (!sound.userId.equals(userId)) {
    res.status(403).json({ error: "Only the uploader can delete this Toone." });
    return;
  }

  try {
    await removeSounds([sound]);

    const user = await UserModel.findByIdAndUpdate(
      userId,
      [{ $set: { xp: { $max: [0, { $subtract: ["$xp", XP_PER_DROP] }] } } }],
      { new: true }
    );

    res.status(200).json({ deleted: true, xp: user?.xp ?? 0, level: user?.level ?? 1 });
  } catch {
    res.status(500).json({ error: "Could not delete sound." });
  }
});

/** Stream one photo. Gated by a short-lived signed URL so a plain <img> can load it. */
router.get("/:id/photos/:photoId", requireSignedMedia, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.photoId)) {
    res.status(404).json({ error: "Photo not found." });
    return;
  }

  const sound = await SoundModel.findById(req.params.id, "photos").lean();
  const photo = sound?.photos?.find((entry) => entry.fileId.toString() === req.params.photoId);

  if (!photo) {
    res.status(404).json({ error: "Photo not found." });
    return;
  }

  const length = await photoLength(photo.fileId);

  if (length === null) {
    res.status(404).json({ error: "Photo not found." });
    return;
  }

  res.set({
    "Content-Type": photo.mime,
    "Content-Length": String(length),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "public, max-age=31536000, immutable"
  });

  const stream = openPhoto(photo.fileId);

  stream.on("error", () => {
    if (!res.headersSent) {
      res.status(500).json({ error: "Could not read photo." });
    } else {
      res.destroy();
    }
  });

  stream.pipe(res);
});

/** Record that the signed-in user listened. The first listen per user earns XP; replays only bump the count. */
router.post("/:id/listen", requireAuth, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(404).json({ error: "Sound not found." });
    return;
  }

  const soundId = new mongoose.Types.ObjectId(req.params.id);
  const userId = new mongoose.Types.ObjectId(req.auth?.userId);

  try {
    const sound = await SoundModel.findById(soundId);

    if (!sound) {
      res.status(404).json({ error: "Sound not found." });
      return;
    }

    // Listening to your own drop never earns XP or bumps the play count.
    if (sound.userId.equals(userId)) {
      const self = await UserModel.findById(userId);
      res.status(200).json({
        firstListen: false,
        playCount: sound.playCount,
        xp: self?.xp ?? 0,
        level: self?.level ?? 1
      });
      return;
    }

    const bumped = await SoundModel.findByIdAndUpdate(soundId, { $inc: { playCount: 1 } }, { new: true });

    let firstListen = true;

    try {
      await ListenModel.create({ userId, soundId });
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }

      firstListen = false;
    }

    if (firstListen) {
      notify({ userId: sound.userId, actorId: userId, type: "listen", soundId, dedupeKey: `listen:${soundId}:${userId}` });
    }

    const user = firstListen
      ? await UserModel.findByIdAndUpdate(userId, { $inc: { xp: XP_PER_LISTEN } }, { new: true })
      : await UserModel.findById(userId);

    res.status(200).json({
      firstListen,
      playCount: bumped?.playCount ?? sound.playCount,
      xp: user?.xp ?? 0,
      level: user?.level ?? 1
    });
  } catch {
    res.status(500).json({ error: "Could not record listen." });
  }
});

/** Like a sound (Instagram-style heart). Safe to repeat: a second like is a no-op, never a second count. */
router.put("/:id/like", likeLimiter, requireAuth, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(404).json({ error: "Sound not found." });
    return;
  }

  const soundId = new mongoose.Types.ObjectId(req.params.id);
  const userId = new mongoose.Types.ObjectId(req.auth?.userId);

  try {
    const sound = await SoundModel.findById(soundId, "likeCount userId").lean();

    if (!sound) {
      res.status(404).json({ error: "Sound not found." });
      return;
    }

    let likeCount = sound.likeCount ?? 0;

    try {
      await LikeModel.create({ userId, soundId });
      const updated = await SoundModel.findByIdAndUpdate(soundId, { $inc: { likeCount: 1 } }, { new: true, projection: "likeCount" }).lean();
      likeCount = updated?.likeCount ?? likeCount + 1;
      notify({ userId: sound.userId, actorId: userId, type: "like", soundId, dedupeKey: `like:${soundId}:${userId}` });
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
    }

    res.status(200).json({ liked: true, likeCount });
  } catch {
    res.status(500).json({ error: "Could not like sound." });
  }
});

/** Unlike a sound. Safe to repeat: unliking something you haven't liked changes nothing. */
router.delete("/:id/like", likeLimiter, requireAuth, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(404).json({ error: "Sound not found." });
    return;
  }

  const soundId = new mongoose.Types.ObjectId(req.params.id);
  const userId = new mongoose.Types.ObjectId(req.auth?.userId);

  try {
    const sound = await SoundModel.findById(soundId, "likeCount").lean();

    if (!sound) {
      res.status(404).json({ error: "Sound not found." });
      return;
    }

    let likeCount = sound.likeCount ?? 0;
    const { deletedCount } = await LikeModel.deleteOne({ userId, soundId });

    if (deletedCount > 0) {
      const updated = await SoundModel.findOneAndUpdate(
        { _id: soundId, likeCount: { $gt: 0 } },
        { $inc: { likeCount: -1 } },
        { new: true, projection: "likeCount" }
      ).lean();
      likeCount = updated?.likeCount ?? 0;
    }

    res.status(200).json({ liked: false, likeCount });
  } catch {
    res.status(500).json({ error: "Could not unlike sound." });
  }
});

/**
 * Who liked a sound, newest first (the "liked by" list). Same person shape as /friends, so the client can
 * show Follow buttons. Optional query: `limit`, and `before` (ISO date cursor from `nextBefore`).
 */
router.get("/:id/likes", likersLimiter, requireAuth, async (req, res) => {
  if (!ensureMongo(res)) {
    return;
  }

  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(404).json({ error: "Sound not found." });
    return;
  }

  const soundId = new mongoose.Types.ObjectId(req.params.id);
  const me = req.auth?.userId;
  const filter: Record<string, unknown> = { soundId };
  const before = new Date(text(req.query.before));

  if (!Number.isNaN(before.getTime())) {
    filter.createdAt = { $lt: before };
  }

  const requested = Number(req.query.limit);
  const limit = Number.isFinite(requested) ? Math.min(Math.max(Math.floor(requested), 1), maxLikersLimit) : defaultLikersLimit;

  try {
    if (!(await SoundModel.exists({ _id: soundId }))) {
      res.status(404).json({ error: "Sound not found." });
      return;
    }

    const likes = await LikeModel.find(filter, "userId createdAt").sort({ createdAt: -1 }).limit(limit).lean();
    const ids = likes.map((like) => like.userId);
    const [users, following, followers] = await Promise.all([
      UserModel.find({ _id: { $in: ids } }, "username displayName xp look").lean(),
      FollowModel.find({ followerId: me, followingId: { $in: ids } }, "followingId").lean(),
      FollowModel.find({ followingId: me, followerId: { $in: ids } }, "followerId").lean()
    ]);

    const usersById = new Map(users.map((user) => [user._id.toString(), user]));
    const youFollow = new Set(following.map((row) => row.followingId.toString()));
    const followsYou = new Set(followers.map((row) => row.followerId.toString()));

    const people = likes.flatMap((like) => {
      const id = like.userId.toString();
      const user = usersById.get(id);

      if (!user) {
        return [];
      }

      return [
        {
          id,
          username: user.username,
          displayName: user.displayName,
          level: levelFromXp(user.xp ?? 0),
          look: user.look ? plainLook(user.look) : null,
          following: youFollow.has(id),
          followsYou: followsYou.has(id),
          likedAt: like.createdAt.toISOString()
        }
      ];
    });

    const last = likes[likes.length - 1];

    res.status(200).json({
      people,
      nextBefore: likes.length === limit && last ? last.createdAt.toISOString() : null
    });
  } catch {
    res.status(500).json({ error: "Could not load likes." });
  }
});

export default router;
