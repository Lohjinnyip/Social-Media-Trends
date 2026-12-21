// Fixed pull days (SOCIAL_DAYS + SOCIAL_TIME), in Malaysia time: which pull time has just passed, and which comes next.
const MY_MS = 8 * 3600_000; // Malaysia is UTC+8 all year.

/** days: Set of weekday numbers (0 = Sunday); time: [hours, minutes]. Times are ms since 1970. */
export function pullDays(days, [h, m]) {
  // The pull time on the Malaysian day `n` days from `now`'s.
  const slotOn = (now, n) => {
    const my = new Date(now + MY_MS);
    return Date.UTC(my.getUTCFullYear(), my.getUTCMonth(), my.getUTCDate() + n, h, m) - MY_MS;
  };
  const isPullDay = (t) => days.has(new Date(t + MY_MS).getUTCDay());
  return {
    /** The latest pull time at or before `now` (0 if none in the last week). */
    last(now = Date.now()) {
      for (let n = 0; n >= -7; n--) { const t = slotOn(now, n); if (t <= now && isPullDay(t)) return t; }
      return 0;
    },
    /** The first pull time after `now` (0 if none in the next week). */
    next(now = Date.now()) {
      for (let n = 0; n <= 7; n++) { const t = slotOn(now, n); if (t > now && isPullDay(t)) return t; }
      return 0;
    },
  };
}
