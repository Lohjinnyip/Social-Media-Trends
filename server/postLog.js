// The last week of Instagram and Facebook posts, kept from pull to pull. A pull's result only holds its own
// posts, so without this the week's best posts would be gone by the next pull. Saved with the imports (so the
// backup has it) but not in the daily archive. It feeds:
// - 📈 This week → Top posts (with TikTok's videos from the archive);
// - ⚙ Apify → how each hashtag and account did over the week.
import { tagKey, accountKey } from './providers/util.js';

export const LOG_DAYS = 7;
const KEEP_MS = (LOG_DAYS + 1) * 864e5;
// At most this many posts per platform (newest kept): about 40 a pull, one or two pulls a day.
const MAX_POSTS = 600;
const CAPTION = 160;

const views = (p) => p.views || 0;
const reach = (p) => (p.likes || 0) + (p.comments || 0);

/**
 * The log with one more pull added: `log` is { [platform]: { posts: { id: post }, pulls: [{ at, n, sources }] } }.
 * `payload` is the provider's result ({ videos, sources }); `sources` is missing for results saved before it existed.
 */
export function addPull(log, platform, payload, at = new Date().toISOString()) {
  const out = { ...(log || {}) };
  const prev = out[platform] || { posts: {}, pulls: [] };
  const posts = { ...prev.posts };
  // The same result again (a restart reads the saved pull back): nothing new.
  if (prev.pulls.some((p) => p.at === at)) return out;
  for (const v of payload?.videos || []) {
    if (!v?.id) continue;
    const old = posts[v.id];
    posts[v.id] = {
      id: v.id,
      url: v.url || old?.url || null,
      caption: String(v.caption || '').replace(/\s+/g, ' ').trim().slice(0, CAPTION),
      author: v.author?.name || v.author?.handle || '',
      handle: v.author?.handle || '',
      postedAt: v.postedAt || old?.postedAt || null,
      video: v.isVideo ?? true,
      // The first source that found it stays: a later pull may meet it through another hashtag.
      via: old?.via || v.via || null,
      views: Math.max(v.stats?.views || 0, old?.views || 0),
      likes: Math.max(v.stats?.likes || 0, old?.likes || 0),
      comments: Math.max(v.stats?.comments || 0, old?.comments || 0),
      first: old?.first || at,
      last: at > (old?.last || '') ? at : old.last,
      seen: (old?.seen || 0) + 1,
    };
  }
  const cutoff = new Date(Date.parse(at) - KEEP_MS).toISOString();
  const kept = Object.values(posts).filter((p) => p.last >= cutoff).sort((a, b) => b.last.localeCompare(a.last)).slice(0, MAX_POSTS);
  const pulls = [...prev.pulls, { at, n: payload?.videos?.length || 0, sources: payload?.sources || null }]
    .filter((p) => p.at >= cutoff).sort((a, b) => a.at.localeCompare(b.at));
  out[platform] = { posts: Object.fromEntries(kept.map((p) => [p.id, p])), pulls };
  return out;
}

const inWeek = (iso, now = Date.now()) => iso && Date.parse(iso) >= now - LOG_DAYS * 864e5;

/**
 * The week's top posts of one platform: the best by views, by likes + comments, and the newest, together
 * (so each sort on the dashboard has its whole top). Each as { platform, ..., source }.
 */
export function topPosts(log, platform, n = 60) {
  const all = Object.values(log?.[platform]?.posts || {}).filter((p) => inWeek(p.last));
  const pickBy = (f) => [...all].sort((a, b) => f(b) - f(a)).slice(0, n);
  const chosen = new Map();
  for (const p of [...pickBy(views), ...pickBy(reach)]) chosen.set(p.id, p);
  return [...chosen.values()].map((p) => ({ platform, ...p, source: p.via }));
}

/**
 * How each hashtag and account did over the week, for ⚙ Apify:
 * [{ key, listed (in the settings now), pulls, posts, unique, fresh, undated, best: { views, likes, url }, lastPosts, error, lastAt }], best first.
 * `fresh` counts posts dated in the last 7 days (hashtag searches often return months-old posts); `undated`, posts
 * with no date (Facebook's hashtag results).
 * `now` lists the sources in the current settings, so ones that returned nothing at all are still shown.
 */
export function sourceReport(log, platform, now = []) {
  const entry = log?.[platform];
  const pulls = (entry?.pulls || []).filter((p) => p.sources && inWeek(p.at));
  const rows = new Map();
  const row = (key) => {
    if (!rows.has(key)) rows.set(key, { key, listed: now.includes(key), pulls: 0, posts: 0, unique: 0, fresh: 0, undated: 0, best: null, lastPosts: null, error: null, lastAt: null });
    return rows.get(key);
  };
  for (const k of now) row(k);
  for (const p of pulls) {
    for (const [key, s] of Object.entries(p.sources)) {
      const r = row(key);
      r.pulls++;
      r.posts += s.posts || 0;
      r.lastPosts = s.posts || 0;
      r.error = s.error || null;
      r.lastAt = p.at;
    }
  }
  for (const p of Object.values(entry?.posts || {})) {
    if (!p.via || !inWeek(p.last)) continue;
    const r = rows.get(p.via);
    if (!r) continue;
    r.unique++;
    if (!p.postedAt) r.undated++;
    else if (inWeek(p.postedAt)) r.fresh++;
    if (!r.best || views(p) > r.best.views || (views(p) === r.best.views && reach(p) > reach(r.best))) {
      r.best = { views: views(p), likes: p.likes || 0, comments: p.comments || 0, url: p.url, author: p.author };
    }
  }
  return [...rows.values()].sort((a, b) => b.listed - a.listed || (b.best?.views || 0) - (a.best?.views || 0) || b.unique - a.unique);
}

/** The keys the current settings ask for, in the same form as the log's sources. */
export function currentSources(cfg) {
  return {
    instagram: [...cfg.instagram.hashtags.map(tagKey), ...cfg.instagram.pages.map(accountKey)],
    facebook: [...cfg.facebook.pages.map(accountKey), ...cfg.facebook.hashtags.map(tagKey)],
  };
}
