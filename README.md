# Toones

Toones is a location-based social audio app: open a map, discover nearby sound pins, play short audio, filter by context, and share sounds from real places.

## Team Ownership

- Backend: APIs, auth, business logic, audio upload orchestration
- Frontend: React client, map, player, upload UI, social UI
- Design: UI/UX, flows, visual system
- Database: MongoDB schema, indexes

## Run Locally

```bash
npm install
npm run dev
```

Health check:

```bash
curl http://localhost:4000/health
```

Expected response:

```json
{ "ok": true, "service": "toones-api" }
```

## Backend Environment

Create a local `.env` file when running the API. Production on Render is driven by `render.yaml` plus dashboard secrets.

- `PORT`: local API port
- `MONGODB_URI`: MongoDB connection string
- `JWT_SECRET`: secret for future JWT signing
- `GOOGLE_CLIENT_ID`: Google OAuth client ID used to verify Google sign-in tokens (optional)
- `APP_URL`: public URL of the web app; reset emails link to `<APP_URL>/reset-password` (defaults to the first `CORS_ORIGIN`)
- `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `MAIL_FROM`: outgoing email. With no `SMTP_HOST` the email is printed to the console in development; in production it is required.
- `CORS_ORIGIN`: allowed React origin, usually `http://localhost:5173`. Accepts a comma-separated list to allow the deployed client alongside local dev.

`GET /health` reports `{ auth: { google, smtp, appUrl } }` (booleans / public URL only) so you can confirm the live API picked up Google and SMTP after a deploy.

### Where auth data lives

| What | Where | How |
| --- | --- | --- |
| Accounts | MongoDB `users` | email/username, bcrypt `passwordHash`, optional `googleId`, `emailVerified` |
| Session | Browser `localStorage` (`toones-token`) + JWT | signed with `JWT_SECRET`, checked by `requireAuth` / `sessionRevocation` |
| Password reset | MongoDB `passwordresets` | only a SHA-256 of the one-time token; emailed via **nodemailer → SMTP** |
| Email verify | MongoDB `emailverifications` | same pattern; link emailed via SMTP |
| Google sign-in | Google Identity Services (frontend) + `google-auth-library` (backend) | ID token verified against `GOOGLE_CLIENT_ID` |

`GET /health` reports `{ auth: { google, smtp, appUrl } }` (booleans / public URL only).

### Production checklist (Render + Vercel)

1. **Render** (`toones-api`): set dashboard secrets `MONGODB_URI`, `JWT_SECRET`, and the SMTP quartet (`SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` / `MAIL_FROM`). Example with [Resend](https://resend.com): `SMTP_HOST=smtp.resend.com`, `SMTP_USER=resend`, `SMTP_PASS=<api key>`, `MAIL_FROM=Toones <onboarding@resend.dev>` (or your verified domain). `GOOGLE_CLIENT_ID`, `APP_URL`, and `CORS_ORIGIN` are listed in `render.yaml`.
2. **Vercel** (frontend): production builds read `toones-app/.env.production` (`VITE_API_URL`, `VITE_GOOGLE_CLIENT_ID`). Override in the Vercel project env if needed.
3. **Google Cloud** → [Auth clients](https://console.cloud.google.com/auth/clients) → your Web client (`482408324294-…apps.googleusercontent.com`) → **Authorized JavaScript origins** must include exactly:
   - `https://toones.vercel.app`
   - `http://localhost:5173`
   - `http://localhost`  
   No path, no trailing slash. This is what fixes `Error 400: origin_mismatch`.
4. After deploy, check `https://toones-api.onrender.com/health` — `auth.google` and `auth.smtp` should both be `true` before reset/verify mail will arrive. Forgot-password returns **503** (not a fake “sent”) when SMTP is missing in production.

## Auth API

- `POST /auth/register`: create an account and return a JWT
- `POST /auth/login`: sign in with email or username and return a JWT
- `POST /auth/google`: sign in or sign up with a Google ID token (`{ credential }`) and return a JWT. Requires `GOOGLE_CLIENT_ID`; returns `503` when it is unset. Existing accounts are linked by verified email.
- `POST /auth/forgot-password`: `{ email }`. Always answers `200` with the same message (so it can't reveal which emails have accounts) and, if the account exists, emails a single-use link that expires in 60 minutes. Only the newest link works, a second email within 60 seconds is skipped, and the endpoint is limited to 5 requests per IP per hour.
- `POST /auth/reset-password`: `{ token, password }`. Consumes the token (only its SHA-256 hash is stored), sets the new password, voids other links and emails the owner a heads-up. Works for Google-only accounts too, which adds password sign-in.
- `POST /auth/verify-email`: `{ token }`. Confirms the address from the link emailed at sign-up (single use, 24 hours, tied to the address it was sent to). No sign-in needed.
- `POST /auth/resend-verification` (bearer token): sends a fresh link; `429` if one was sent in the last minute. Google sign-in and password reset also mark the email verified. Users include `emailVerified`; it is informational and doesn't block sign-in.
- After a password reset, every session issued earlier is rejected with `401` (`passwordChangedAt` check in `sessionRevocation`).
- `GET /auth/me`: return the current user from a bearer token

Auth endpoints require MongoDB. If Mongo is offline, they return `503` while `/health` still works.

## Sounds API (feed)

Audio files are stored in MongoDB GridFS (bucket `audio`), so there is no separate storage service to configure.

- `POST /sounds` (bearer token): multipart form with an `audio` file (webm, ogg, mp4, mpeg, wav; max 5 MB) plus `title`, `category`, `lon`, `lat`, `durationSec` (1-60) and optional `description`, `placeName`, `tags` (comma list). Returns `{ sound, xp, level }` and awards drop XP.
- `GET /sounds`: the feed, newest first. Optional query: `category` (comma list), `limit` (max 200), `before` (ISO date cursor, use `nextBefore`), `near=lon,lat` with `radiusKm`. Send a bearer token to get per-user `listened`/`mine` flags.
- `GET /sounds/:id/audio`: streams the audio. Public, so a plain `<audio>` element works.
- `POST /sounds/:id/listen` (bearer token): the first listen per user earns XP; replays only bump `playCount`. Returns `{ firstListen, playCount, xp, level }`.
- `POST /sounds/:id/photos` (bearer token, uploader only): multipart form with one `photo` file (JPEG, PNG or WebP, detected from the file's bytes; max 4 MB). Up to 3 photos per sound. Returns `{ photos }`, the sound's photo URLs.
- `GET /sounds/:id/photos/:photoId`: streams a photo. Public, so a plain `<img>` works. Sound objects in the feed include a `photos` array of these URLs.
- `PUT /sounds/:id/like` / `DELETE /sounds/:id/like` (bearer token): like or unlike; safe to repeat. Returns `{ liked, likeCount }`. `GET /sounds/:id/likes` (bearer token) lists who liked it, newest first.
- `GET /sounds/:id/comments`: comments, newest first (`limit` max 100, `before` cursor from `nextBefore`). Public; with a bearer token each comment has `mine` and `canDelete`. Returns `{ comments, commentCount, nextBefore }`.
- `POST /sounds/:id/comments` (bearer token): `{ text }`, 1-280 characters after trimming. Returns `{ comment, commentCount }`.
- `DELETE /sounds/:id/comments/:commentId` (bearer token): allowed for the comment's author and the sound's owner. Returns `{ deleted, commentCount }`.
- Feed and profile sounds include `likeCount`, `commentCount` and (feed, signed in) `liked`. Deleting a drop removes its comments; deleting an account removes the user's comments and lowers those drops' counts.

Photos are stored in GridFS too (bucket `photos`).

Categories: `nature`, `language`, `culture`, `music`, `city`. The free Atlas tier holds 512 MB, roughly 500 short clips.

## MongoDB Notes

Sound posts should store location as GeoJSON for radius queries:

```js
location: {
  type: "Point",
  coordinates: [lng, lat]
}
```

`src/models/Sound.ts` defines a `2dsphere` index on `location` plus indexes for `category`, `tags`, `userId`, and `createdAt`.

## First Backend Roadmap

1. Sounds CRUD
2. Geo query
3. Upload signed URL
