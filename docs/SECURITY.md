# Toones Security and Privacy Audit

CS450 Capstone, Fall 2026. Audit date: Dec 13, 2026. Tracking issue: [#62](https://github.com/ToonesApp/toones-backend/issues/62).

## Why We Audited

Toones stores people's voices pinned to real places on a map. That makes it more sensitive than a typical class project: a bug can reveal where someone lives, let a stranger delete someone else's recording, or leak a password. Before the final presentation we checked the whole app against 23 questions a reviewer would ask, and wrote down the evidence for every answer so the team can fix the gaps in order.

## How We Audited

- **Read-only.** No code was changed during the audit.
- **Scope:** `toones-backend` (`main` at `8c85f25`) and `toones-frontend` (`main` at `d217580`), plus git history of all five ToonesApp repos.
- **Method:** read every backend route, middleware and model, and the frontend's auth, storage and rendering code; ran `npm audit` in both apps; searched every commit in every repo for database URIs with passwords, private keys, cloud keys, GitHub tokens and filled-in `JWT_SECRET` / `SMTP_PASS` values.
- **Rule:** an item is IMPLEMENTED only with clear evidence in the code. Anything that depends on hosting settings we can't see from the repo is UNCLEAR.

## Results

| # | Check | Status | Evidence |
|---|---|---|---|
| 1 | Google sign-in verified on the server | IMPLEMENTED | `verifyIdToken` with our client ID as audience, and unverified Google emails are rejected (`src/routes/auth.ts:307-317`) |
| 2 | Login token (JWT) storage, lifetime, secret, check | PARTIAL | Stored in `localStorage` (frontend `storage.ts:5,35`); valid 7 days (`auth.ts:27`); secret from `JWT_SECRET` (`src/config/env.ts:13`); checked by `requireAuth` (`src/middleware/requireAuth.ts:39-64`) |
| 3 | Protected vs public routes | IMPLEMENTED | See [Route access](#route-access) |
| 4 | Users can't change other users' data | IMPLEMENTED | Only the uploader can delete a Toone or add photos (`sounds.ts:432-437,505-510`); only a comment's author or the Toone's owner can delete it (`comments.ts:187-192`); profile, bio, character and account routes only act on the signed-in user (`auth.ts:372,402,448`); only the recipient can answer a challenge (`games.ts:293-296`) |
| 5 | Sign-out and token invalidation | PARTIAL | Sign-out only deletes the token from the browser (frontend `homeStore.ts:226-230`). A copied token keeps working for 7 days. Tokens are revoked only on password reset (`sessionRevocation.ts:39-47`) |
| 6 | Input validation | PARTIAL | Each route checks its own inputs, and the Mongoose schemas add length limits (`Sound.ts:91-130`, `Comment.ts:30-35`). Individual tag length is not capped (`sounds.ts:187-191`) |
| 7 | NoSQL injection | IMPLEMENTED | Request values are turned into plain strings or numbers before any query; ids are checked with `isValidObjectId`; user search escapes regex characters (`friends.ts:34,127`) |
| 8 | Script injection (XSS) in comments, bios, titles | IMPLEMENTED | The frontend never inserts raw HTML (no `dangerouslySetInnerHTML` or `innerHTML`); React escapes all text; email HTML is escaped (`src/lib/mailer.ts`) |
| 9 | Data returned by the API | PARTIAL | Password hashes are never selected (`User.ts:57-63`); email is returned only to its owner (`auth.ts:95-107`). But Toones return exact coordinates, any signed-in user can search all users (`friends.ts:113`), and sign-up confirms whether an email is taken (`auth.ts:189`) |
| 10 | Upload type and size limits | PARTIAL | Size is capped at 5 MB for audio and 4 MB for photos (`sounds.ts:23-31`). Photos are checked by their actual bytes (`photo.ts:13-28`), but audio type is taken from what the browser says (`sounds.ts:199`), and clip length is not checked against the file |
| 11 | Where audio is stored; are links guessable | IMPLEMENTED | Files are stored in MongoDB GridFS (`audio.ts:35`, `photo.ts:36`). Links carry a signature that expires after 1 hour, so they can't be guessed or reused later (`src/middleware/mediaUrl.ts:7-52`) |
| 12 | Metadata stripped from uploads | MISSING | Files are stored byte-for-byte. A phone photo can contain the GPS location of where it was taken |
| 13 | Data removed on account deletion | PARTIAL | Deletes drops, audio, photos, listens, likes, comments, follows and email links, after re-entering the password (`auth.ts:448-519`). Leaves game scores, challenges and notifications behind |
| 14 | Location precision | MISSING | Exact coordinates are stored (`sounds.ts:249`) and returned to every signed-in user (`sounds.ts:112-113`). Tracked in [#42](https://github.com/ToonesApp/toones-backend/issues/42) |
| 15 | Visibility (public, friends-only, private) | MISSING | Every Toone is visible to every signed-in user (`sounds.ts:281`). Tracked in [#14](https://github.com/ToonesApp/toones-backend/issues/14) |
| 16 | Report and block | MISSING | No routes or models. A Toone's owner can delete comments on it, which is the only moderation. Tracked in [frontend#40](https://github.com/ToonesApp/toones-frontend/issues/40) |
| 17 | Rate limiting | PARTIAL | Limits on sign-up, login, Google, password reset, email verification, deletes, likes, comments and games (`src/middleware/rateLimit.ts`). No limit on uploads (`sounds.ts:171,415`). Counts reset when the server restarts |
| 18 | Age requirement and terms acceptance | PARTIAL | Sign-up shows "By signing up you agree to the Terms and Privacy", but the links lead nowhere (frontend `AuthPage.tsx:488-489`). No checkbox, no age question, nothing saved. Tracked in [frontend#45](https://github.com/ToonesApp/toones-frontend/issues/45) |
| 19 | Secrets in the repo or its history | IMPLEMENTED | `.gitignore` excludes `.env` files. No secret was found in any commit of any repo. The only env files ever committed to the frontend contain public `VITE_` values (API address and Google client ID), which are built into the public website anyway. Database and JWT secrets live only in the Render dashboard (`render.yaml:12-15`) |
| 20 | CORS (which websites may call the API) | IMPLEMENTED | Allow-list from `CORS_ORIGIN` (`env.ts:5-8`, `index.ts:24-29`); production allows `https://toones.vercel.app` and `http://localhost:5173` (`render.yaml:21-22`) |
| 21 | Security headers and HTTPS | MISSING | No security headers on API responses and `X-Powered-By: Express` is sent (`src/index.ts`). HTTPS is provided by Render and Vercel, not enforced in our code. Tracked in [#61](https://github.com/ToonesApp/toones-backend/issues/61) |
| 22 | Known-vulnerable packages (`npm audit`) | PARTIAL | Backend: **0** (after [#60](https://github.com/ToonesApp/toones-backend/pull/60)). Frontend production: **2 high** in `react-router`, tracked in [frontend#67](https://github.com/ToonesApp/toones-frontend/issues/67). Frontend dev tools: 1 critical, 9 moderate; these never reach users' browsers |
| 23 | Error messages leak internals | PARTIAL | Every route returns a short generic message. But Express only hides stack traces when `NODE_ENV=production`, which `render.yaml` doesn't set, and some media routes query the database outside `try/catch` (`sounds.ts:368,428,500,539`) |

### Route access

- **Open to anyone:** `POST /auth/register`, `/auth/login`, `/auth/google`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/verify-email`; `GET /auth/username-available`, `/health`.
- **Open, with extra details when signed in:** `GET /sounds/:id/comments`, `GET /games/:game/leaderboard`.
- **Signed link instead of login:** `GET /sounds/:id/audio`, `GET /sounds/:id/photos/:photoId`. This lets a plain `<audio>` or `<img>` tag load the file.
- **Login required:** everything else.

## What We Do Well

1. **Google sign-in can't be faked.** The server checks Google's signature and our client ID itself instead of trusting the browser.
2. **Nobody can edit or delete someone else's things.** Every change checks the owner on the server and answers 403 otherwise.
3. **Passwords are handled carefully.** bcrypt with cost 12, never returned by the API, single-use reset links stored only as hashes, the same reply whether or not an email has an account, and every session signed out after a reset.
4. **Recordings aren't public files.** Audio and photo links are signed and expire within an hour; photos are checked by their bytes; only allowed file types are ever served.
5. **Inputs are bounded and rate-limited.** Database queries only ever receive plain values, the frontend never renders raw HTML, and login, sign-up, comments, likes and deletes all have per-IP limits.

## Fix Plan

Ordered by risk to users.

| Priority | Gap | Fix | Issue |
|---|---|---|---|
| 1 | Exact location of every Toone is visible to every user | Round coordinates in API responses (about 100 m) | [#42](https://github.com/ToonesApp/toones-backend/issues/42) |
| 2 | No security headers; uploads not rate-limited | `helmet`, disable `X-Powered-By`, add an upload limiter | [#61](https://github.com/ToonesApp/toones-backend/issues/61) |
| 3 | Terms and Privacy links lead nowhere | Real pages and a required checkbox | [frontend#45](https://github.com/ToonesApp/toones-frontend/issues/45) |
| 4 | 2 high advisories in frontend production packages | `npm audit fix` | [frontend#67](https://github.com/ToonesApp/toones-frontend/issues/67) |
| 5 | Stack traces may show if `NODE_ENV` is unset | Set `NODE_ENV=production` in Render | [#62](https://github.com/ToonesApp/toones-backend/issues/62) |

After the presentation:

- Drop visibility: public vs friends-only ([#14](https://github.com/ToonesApp/toones-backend/issues/14))
- Report and block ([frontend#40](https://github.com/ToonesApp/toones-frontend/issues/40), needs backend routes too)
- Check the audio type from the file's bytes and remove EXIF/GPS from photos
- Server-side sign-out, and a session shorter than 7 days
- Delete game scores, challenges and notifications with the account
- Catch database errors in the media routes in `sounds.ts`
- Ask for age (13+) and save the terms acceptance at sign-up

## Re-running the Audit

```bash
# Known-vulnerable packages
cd toones-backend && npm audit
cd toones-frontend/toones-app && npm audit --omit=dev

# Secrets in git history (prints file names only, never values)
for c in $(git rev-list --all); do
  git grep -l -I -E 'mongodb(\+srv)?://[^<$ "]+:[^<$ "@]+@|-----BEGIN [A-Z ]*PRIVATE KEY|JWT_SECRET *= *[A-Za-z0-9]{12,}' "$c"
done | sort -u
```
