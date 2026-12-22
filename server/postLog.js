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
      // The account's profile link, for ⚙ Apify's "Found by hashtags" (+ Follow).
      profile: v.author?.url || old?.profile || null,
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
 * [{ key, name, listed (in the settings now), pulls, posts, unique, fresh, undated, best: { views, likes, url }, lastPosts, error, lastAt }], best first.
 * `name` is the account's own name when its key is only a number (a Facebook page followed by its number link).
 * `fresh` counts posts dated in the last 7 days (hashtag searches often return months-old posts); `undated`, posts
 * with no date (Facebook's hashtag results).
 * `now` lists the sources in the current settings, so ones that returned nothing at all are still shown.
 */
export function sourceReport(log, platform, now = []) {
  const entry = log?.[platform];
  const pulls = (entry?.pulls || []).filter((p) => p.sources && inWeek(p.at));
  const rows = new Map();
  const row = (key) => {
    if (!rows.has(key)) rows.set(key, { key, name: null, listed: now.includes(key), pulls: 0, posts: 0, unique: 0, fresh: 0, undated: 0, best: null, lastPosts: null, error: null, lastAt: null });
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
    // A page's name, from any post of it (the one a hashtag search found before it was followed, too).
    const numbered = p.profile && /^@\d+$/.test(accountKey(p.profile)) && rows.get(accountKey(p.profile));
    if (numbered && !numbered.name && p.author) numbered.name = p.author;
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

/**
 * Accounts the week's pulls found that the settings don't follow yet, for ⚙ Apify's "Found by hashtags":
 * [{ key, name, profile, follow, posts, fresh, undated, best: { views, likes, comments, url, caption, fresh }, via: ['#tag'] }],
 * the most popular first: by its best post, where a post older than this week counts a tenth (an account that
 * went viral a month ago may still be worth following, but one going viral this week more so). `best` is its
 * best post from this week when it has one. `follow` is what + Follow adds to the
 * accounts list (an Instagram username or a Facebook page link); null when the post didn't say.
 * `followed` lists the keys already in the settings (see currentSources), so they're left out.
 */
export function foundAccounts(log, platform, followed = [], n = 12) {
  const skip = new Set(followed);
  const out = new Map();
  for (const p of Object.values(log?.[platform]?.posts || {})) {
    // Posts an account pull brought are from followed accounts; hashtag posts (and older posts saved
    // before each post noted its source) are the ones from accounts found along the way.
    if (!inWeek(p.last) || String(p.via || '').startsWith('@')) continue;
    const follow = platform === 'instagram' ? (/^[\w.]{1,30}$/.test(p.handle || '') ? p.handle : null) : p.profile || null;
    const key = follow ? accountKey(follow) : p.handle || p.author ? accountKey(p.handle || p.author) : null;
    if (!key || key === '@') continue;
    if (skip.has(key) || (p.handle && skip.has(accountKey(p.handle))) || (p.author && skip.has(accountKey(p.author)))) continue;
    // Instagram posts saved before profile links were kept: the username makes the link.
    const profile = p.profile || (platform === 'instagram' && follow ? `https://www.instagram.com/${follow}/` : null);
    if (!out.has(key)) out.set(key, { key, name: p.author || p.handle || key, profile, follow, posts: 0, fresh: 0, undated: 0, top: null, topNew: null, via: new Set() });
    const a = out.get(key);
    a.posts++;
    a.follow ||= follow;
    a.profile ||= profile;
    if (p.via) a.via.add(p.via);
    // Facebook's hashtag results have no date: they count as this week's (the search shows recent posts).
    const isNew = !p.postedAt || inWeek(p.postedAt);
    if (!p.postedAt) a.undated++;
    else if (isNew) a.fresh++;
    // Likes and comments are about 5% of views: so posts with only likes (most Instagram hashtag results) compare.
    const post = { score: Math.max(views(p), reach(p) * 20), views: views(p), likes: p.likes || 0, comments: p.comments || 0, url: p.url, caption: p.caption || '', fresh: isNew };
    if (!a.top || post.score > a.top.score) a.top = post;
    if (isNew && (!a.topNew || post.score > a.topNew.score)) a.topNew = post;
  }
  const rank = (a) => Math.max(a.topNew?.score || 0, (a.top?.score || 0) / 10);
  return [...out.values()]
    .sort((a, b) => rank(b) - rank(a) || b.posts - a.posts)
    .slice(0, n)
    .map(({ top, topNew, via, ...a }) => {
      const { score, ...best } = topNew || top;
      return { ...a, via: [...via], best };
    });
}

/** The keys the current settings ask for, in the same form as the log's sources. */
export function currentSources(cfg) {
  return {
    instagram: [...cfg.instagram.hashtags.map(tagKey), ...cfg.instagram.pages.map(accountKey)],
    facebook: [...cfg.facebook.pages.map(accountKey), ...cfg.facebook.hashtags.map(tagKey)],
  };
}
