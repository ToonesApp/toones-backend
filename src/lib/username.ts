/** Shared username rules for registration and the availability check, so both agree. */

/** A handle is 3-24 characters of lowercase letters, digits, or underscores. */
export const USERNAME_RE = /^[a-z0-9_]{3,24}$/;

/**
 * Handles we never hand out: app routes we don't want shadowed, system words,
 * and names that could be used to impersonate Toones itself. All lowercase,
 * matched after the username is normalized.
 */
const RESERVED = new Set<string>([
  "admin",
  "administrator",
  "root",
  "superuser",
  "system",
  "support",
  "help",
  "contact",
  "about",
  "team",
  "staff",
  "mod",
  "moderator",
  "official",
  "toones",
  "toonesapp",
  "api",
  "auth",
  "login",
  "logout",
  "signin",
  "signup",
  "register",
  "settings",
  "account",
  "me",
  "user",
  "users",
  "profile",
  "profiles",
  "home",
  "feed",
  "explore",
  "search",
  "notifications",
  "everyone",
  "anonymous",
  "null",
  "undefined"
]);

/** Why a username can't be claimed, or null when it's a valid, allowable handle. */
export function usernameIssue(username: string): "invalid" | "reserved" | null {
  if (!USERNAME_RE.test(username)) {
    return "invalid";
  }

  if (RESERVED.has(username)) {
    return "reserved";
  }

  return null;
}
