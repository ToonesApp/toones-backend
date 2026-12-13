import { rateLimit } from "express-rate-limit";

const MINUTE = 60 * 1000;

// Counts are kept in memory per IP, so they reset when the server restarts.
// req.ip is the real client IP because index.ts sets "trust proxy" for Render.
function limiter(windowMs: number, limit: number, error: string, skipSuccessfulRequests = false) {
  return rateLimit({
    windowMs,
    limit,
    skipSuccessfulRequests,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error }
  });
}

/** Only failed attempts count, so a user who signs in successfully is never locked out. */
export const loginLimiter = limiter(15 * MINUTE, 10, "Too many login attempts. Try again in 15 minutes.", true);

export const registerLimiter = limiter(60 * MINUTE, 5, "Too many sign-ups from this network. Try again in an hour.");

export const googleLimiter = limiter(15 * MINUTE, 20, "Too many Google sign-in attempts. Try again in 15 minutes.");

/** Availability checks fire as the user types a handle, so this is generous; the query is read-only. */
export const usernameCheckLimiter = limiter(15 * MINUTE, 120, "Too many username checks. Try again in a few minutes.");

/** Counts every request: each one can trigger an email. Per-account throttling happens in the route too. */
export const forgotPasswordLimiter = limiter(60 * MINUTE, 5, "Too many reset requests. Try again in an hour.");

/** Guessing a reset token is infeasible, but cap attempts anyway. */
export const resetPasswordLimiter = limiter(15 * MINUTE, 10, "Too many attempts. Try again in 15 minutes.");

export const verifyEmailLimiter = limiter(15 * MINUTE, 20, "Too many attempts. Try again in 15 minutes.");

export const resendVerificationLimiter = limiter(60 * MINUTE, 5, "Too many verification emails requested. Try again in an hour.");

/** Only failed attempts count, so someone holding a stolen token can't keep guessing the password. */
export const deleteAccountLimiter = limiter(
  15 * MINUTE,
  5,
  "Too many attempts to delete this account. Try again in 15 minutes.",
  true
);

export const deleteSoundLimiter = limiter(15 * MINUTE, 60, "Too many deletes. Try again in a few minutes.");

/** Shared by like and unlike; high enough for fast scrolling and tapping through a feed. */
export const likeLimiter = limiter(15 * MINUTE, 300, "Too many likes. Try again in a few minutes.");

export const likersLimiter = limiter(15 * MINUTE, 300, "Too many requests. Try again in a few minutes.");

/** Posting and deleting comments. */
export const commentLimiter = limiter(15 * MINUTE, 60, "Too many comments. Try again in a few minutes.");

export const commentsReadLimiter = limiter(15 * MINUTE, 600, "Too many requests. Try again in a few minutes.");

/** A round takes at least a minute to play, so this is generous; it only stops scripted score posting. */
export const gameScoreLimiter = limiter(15 * MINUTE, 60, "Too many scores. Slow down a little.");

export const challengeLimiter = limiter(60 * MINUTE, 30, "Too many challenges. Try again later.");
