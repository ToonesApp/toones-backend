// Keep in sync with toones-frontend/toones-app/src/lib/xp.ts.
export const XP_PER_DROP = 40;
export const XP_PER_LISTEN = 12;
export const XP_PER_LEVEL = 100;
/** Finishing today's daily challenge, once a day. */
export const XP_PER_DAILY_GAME = 15;
/** A free-play run, for the first few each day so practice cannot be farmed. */
export const XP_PER_PRACTICE_GAME = 5;
export const PRACTICE_GAMES_PER_DAY = 5;

export function levelFromXp(xp: number): number {
  return Math.floor(xp / XP_PER_LEVEL) + 1;
}
