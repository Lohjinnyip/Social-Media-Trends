// Every Instagram, Facebook and YouTube video seen each day (and YouTube's music chart), kept with the imports as
// `platformDays`, so the backup has it and the monthly archive's file for a day holds that day's videos. The 📦 Backup
// page shows them per platform, beside TikTok's imports. Only today and yesterday stay in the backup itself (yesterday
// for a save just after midnight); older days are in the archive.
//
// { [day]: { [platform]: { at, videos: [video], music?: [song] } } }: each video and song once, with its newest
// numbers, the best place it reached that day (rank) and its place in the newest pull (lastRank).

export const DAY_PLATFORMS = ['youtube', 'instagram', 'facebook'];
const KEEP_DAYS = 2;
// More than a day ever brings (YouTube: a 50-video chart every 30 minutes); the best-placed are kept.
const MAX_ITEMS = 400;

const text = (s, max) => (typeof s === 'string' && s ? s.slice(0, max) : undefined);
const num = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

function slimVideo(v) {
  const s = v.stats || {};
  return {
    id: v.id,
    url: v.url,
    caption: text(v.caption, 500) || '',
    author: { name: text(v.author?.name, 120), handle: text(v.author?.handle, 120), url: text(v.author?.url, 500) },
    thumbnail: v.thumbnail || undefined,
    thumbnailFallback: v.thumbnailFallback || undefined,
    postedAt: v.postedAt || undefined,
    stats: { views: num(s.views), likes: num(s.likes), comments: num(s.comments), shares: num(s.shares) },
    hashtags: Array.isArray(v.hashtags) && v.hashtags.length ? v.hashtags.slice(0, 15) : undefined,
    sound: v.sound?.title ? { title: text(v.sound.title, 200), author: text(v.sound.author, 120) } : undefined,
    isShort: v.isShort || undefined,
    isVideo: v.isVideo,
  };
}
const slimSong = (s) => ({ id: s.id, title: text(s.title, 200) || '', author: text(s.author, 120), cover: s.cover || undefined, url: s.url || undefined, views: num(s.views) });

/** One list with a pull added: newest numbers, best place, first and last seen. Returns [list, how many are new]. */
function merge(old = [], items, slim, at, place) {
  const byId = new Map(old.map((x) => [x.id, x]));
  let added = 0;
  items.forEach((it, i) => {
    if (!it?.id) return;
    const was = byId.get(it.id);
    if (!was) added++;
    const lastRank = place(it, i);
    byId.set(it.id, { ...slim(it), rank: Math.min(was?.rank ?? Infinity, lastRank), lastRank, firstSeen: was?.firstSeen || at, lastSeen: at });
  });
  const list = [...byId.values()].sort((a, b) => a.rank - b.rank || (b.stats?.views ?? b.views ?? 0) - (a.stats?.views ?? a.views ?? 0));
  return [list.slice(0, MAX_ITEMS), added];
}

/**
 * The days with one more pull added: `lists` is { videos, music? } as the provider returned them (best first).
 * Returns { days, added }: added counts videos and songs not seen before that day.
 */
export function addToDay(days, platform, day, lists, at = new Date().toISOString()) {
  const out = { ...(days || {}) };
  const prev = out[day]?.[platform] || {};
  // YouTube's chart rank where it has one; else the place in the pull.
  const [videos, newVideos] = merge(prev.videos, lists.videos || [], slimVideo, at, (v, i) => v.chartRank || i + 1);
  const entry = { at, videos };
  let added = newVideos;
  if (lists.music?.length || prev.music) {
    const [music, newSongs] = merge(prev.music, lists.music || [], slimSong, at, (s, i) => s.rank || i + 1);
    entry.music = music;
    added += newSongs;
  }
  out[day] = { ...out[day], [platform]: entry };
  for (const d of Object.keys(out).sort().slice(0, -KEEP_DAYS)) delete out[d];
  return { days: out, added };
}

/** What a day's record (or, before the record existed, the paid sources' last result if it was pulled that day) has. */
export function dayRecord(st, day, myDay) {
  const out = {};
  const rec = st?.platformDays?.[day] || {};
  for (const p of DAY_PLATFORMS) {
    if (rec[p]?.videos?.length || rec[p]?.music?.length) out[p] = rec[p];
    else {
      const paid = st?.paid?.[p];
      if (paid?.updatedAt && myDay(paid.updatedAt) === day && paid.payload?.videos?.length) out[p] = addToDay({}, p, day, paid.payload, paid.updatedAt).days[day][p];
    }
  }
  return out;
}

/** When the record last changed, for choosing between this machine's copy and the backup's. */
export const lastLogged = (st) => Math.max(0, ...Object.values(st?.platformDays || {}).flatMap((d) => Object.values(d).map((p) => Date.parse(p?.at) || 0)));
