import express from 'express';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import v8 from 'node:v8';
import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { config } from './config.js';
import { fetchNews } from './providers/news.js';
import { fetchTikTokVideos, fetchTikTokTrends, tiktokStatus } from './providers/tiktok.js';
import { fetchInstagramVideos, instagramStatus } from './providers/instagram.js';
import { fetchFacebookVideos, facebookStatus } from './providers/facebook.js';
import { fetchYouTube, youtubeStatus, setYouTubeFollows } from './providers/youtube.js';
import { fetchSearchTrends } from './providers/searchTrends.js';
import { costSummary } from './cost.js';
import { createApifySettings, estimate as apifyEstimate } from './apifySettings.js';
import { apifyUsage } from './providers/apify.js';
import { pullDays } from './pullDays.js';
import { createGistBackup } from './providers/gistBackup.js';
import { createPictures, PIC_ID } from './pictures.js';
import { createImportStore, sanitizePayload, detectType, nonTrendPage, looksLikeVideos, looksLikeFilterMenu, parseImport, isShown, IMPORT_TYPES, BOOKMARK_VERSION, myDay, tagOf, cleanTag, CATEGORIES } from './providers/tiktokImport.js';
import { scoreVideo, accountKey } from './providers/util.js';
import { createTrendMoves, MOVE_TYPES, itemKey } from './trendMoves.js';
import { createHistory } from './history.js';
import { addPull, topPosts, sourceReport, currentSources, foundAccounts } from './postLog.js';
import { addToDay, dayRecord, stacked, DAY_PLATFORMS } from './dayLog.js';
import { createAuth } from './auth.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CACHE_FILE = process.env.CACHE_FILE || path.join(ROOT, 'data', 'cache.json');
const IMPORT_FILE = process.env.TIKTOK_IMPORT_FILE || path.join(ROOT, 'data', 'tiktok-import.json');
// Lists you send from TikTok Creative Center with the "Send to Social Pulse" bookmark.
const backup = createGistBackup(config.importBackup);
// Small copies of Instagram's and Facebook's card pictures, which outlive their CDN links (pictures.js).
const pictures = createPictures({
  dir: path.join(path.dirname(CACHE_FILE), 'pictures'),
  gist: backup?.pictures || null,
  fetchImage: (url) => fetchImage(url),
  myDay: (iso) => myDay(iso),
});
/** A video with `pic` (the server's copy of its picture) when there is one. */
const withPic = (v) => (v && pictures.has(v.id) ? { ...v, pic: `/api/pic/${encodeURIComponent(v.id)}` } : v);
const imports = createImportStore(IMPORT_FILE, backup);
// The ⚙ Apify settings changed in the dashboard (kept with the imports, so the backup has them).
const apifySettings = createApifySettings(imports);
// Day-on-day movement of the TikTok lists (new / up / down since the previous pull), from the monthly archive.
const moves = createTrendMoves(backup, () => imports.get(), () => broadcast());
// Day-by-day history of the same lists (item charts and the week's summary), also from the archive.
const history = createHistory(backup, () => imports.get());
/** After an import or tag change: movement and the week's summary are worked out again. */
const listsChanged = () => { moves.refresh(); history.changed(); };
// Sign-in for the whole site (LOGIN_USERNAME + REFRESH_PASSWORD).
const auth = createAuth({ username: config.loginUsername, password: config.refreshPassword, hosted: config.hosted, secret: config.sessionSecret,
  shareById: (id) => imports.shares().find((x) => x.id === id) || null });
/** An imported list's items; hashtags, topics and songs carry `move` ('new' or places moved) when they changed. */
const imported = (type) => {
  const items = imports.get()[type]?.items || [];
  if (!MOVE_TYPES.includes(type)) return items;
  return items.map((it) => {
    const move = moves.of(type, it);
    return move === undefined ? it : { ...it, move };
  });
};

// ── Sources ──────────────────────────────────────────────────────────
const SOURCES = {
  news: { run: fetchNews, intervalMs: config.refresh.newsMs, paid: false, enabled: () => true },
  searchTrends: { run: fetchSearchTrends, intervalMs: config.refresh.searchTrendsMs, paid: false, enabled: () => true },
  youtube: { run: fetchYouTube, intervalMs: config.refresh.youtubeMs, paid: false, enabled: () => youtubeStatus().connected },
  tiktok: { run: fetchTikTokVideos, intervalMs: config.refresh.socialMs, paid: true, enabled: () => tiktokStatus().connected },
  instagram: { run: fetchInstagramVideos, intervalMs: config.refresh.socialMs, paid: true, enabled: () => instagramStatus().connected },
  facebook: { run: fetchFacebookVideos, intervalMs: config.refresh.socialMs, paid: true, enabled: () => facebookStatus().connected },
  tiktokTrends: {
    run: fetchTikTokTrends,
    intervalMs: config.refresh.trendsMs,
    paid: true,
    enabled: () => tiktokStatus().connected && config.tiktok.trendsEnabled,
  },
};

// data[source] = { payload, updatedAt, error, running, nextAt, lastManualAt }
const data = Object.fromEntries(Object.keys(SOURCES).map((k) => [k, { payload: null, updatedAt: null, error: null }]));

async function loadCache() {
  try {
    const saved = JSON.parse(await readFile(CACHE_FILE, 'utf8'));
    for (const [k, v] of Object.entries(saved)) if (data[k]) Object.assign(data[k], { payload: v.payload, updatedAt: v.updatedAt });
    console.log('Loaded cached data from', path.relative(ROOT, CACHE_FILE));
  } catch {}
}

let saveTimer;
function saveCache() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const out = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, { payload: v.payload, updatedAt: v.updatedAt }]));
    await mkdir(path.dirname(CACHE_FILE), { recursive: true });
    await writeFile(CACHE_FILE, JSON.stringify(out)).catch((e) => console.error('cache save failed', e.message));
  }, 1000);
}

// The paid sources whose posts are kept for the week (postLog.js).
const LOGGED = ['instagram', 'facebook'];

// Each day's Instagram, Facebook and YouTube videos, for the 📦 Backup page and the monthly archive (dayLog.js).
// YouTube is read every 30 minutes and each save uploads the whole backup (about 2 MB, two of GitHub's 100 gist
// updates an hour): a pull is saved when it brought videos not yet seen that day, else at most every 3 hours.
const DAY_SAVE_MS = 3 * 3600_000;
let daySavedAt = 0;
function logDay(name, payload, at, save = true) {
  const lists = { videos: payload?.videos || [], music: name === 'youtube' ? payload?.music : undefined };
  const { days, added } = addToDay(imports.platformDays(), name, myDay(at), lists, at);
  const now = save && (added > 0 || Date.now() - daySavedAt > DAY_SAVE_MS);
  if (now) daySavedAt = Date.now();
  imports.setPlatformDays(days, now).catch((e) => console.error(`[${name}] could not keep the day's videos:`, e.message));
}

/** Copies the pictures of these [videos, pulled at] lists (pictures.js), then lets open pages know. */
function keepPictures(lists) {
  (async () => {
    let added = 0;
    for (const [videos, at] of lists) if (videos?.length && at) added += await pictures.add(videos, at);
    if (added) {
      console.log(`[pictures] kept ${added} more card pictures`);
      savedPictures();
      broadcast();
    }
  })().catch((e) => console.error('[pictures] could not keep pictures:', e.message));
}
/** Saved Instagram and Facebook videos keep their pictures while saved; one saved before its copy was made gets one now. */
function savedPictures() {
  const vids = imports.watch().filter((w) => w.kind === 'video' && PIC_ID.test(w.key));
  pictures.setSaved(vids.map((w) => w.key));
  const missing = vids.filter((w) => !pictures.has(w.key) && w.video).map((w) => ({ ...w.video, id: w.key }));
  if (missing.length) {
    pictures.add(missing).then((n) => {
      if (!n) return;
      pictures.setSaved(vids.map((w) => w.key));
      broadcast();
    }).catch(() => {});
  }
}

async function refresh(name) {
  const src = SOURCES[name];
  const d = data[name];
  if (d.running || !src.enabled()) return;
  d.running = true;
  d.lastTryAt = Date.now();
  broadcast();
  const t0 = Date.now();
  try {
    const result = await src.run();
    d.payload = result;
    d.updatedAt = new Date().toISOString();
    d.fails = 0;
    d.error = result?.partialErrors?.length ? `Some feeds failed: ${result.partialErrors.join(' | ')}` : null;
    console.log(`[${name}] refreshed in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    saveCache();
    if (DAY_PLATFORMS.includes(name)) logDay(name, d.payload, d.updatedAt);
    // Paid results also go into the backup, so a restart on a wiped disk doesn't pay for them again.
    // Instagram's and Facebook's posts also go into the week's log (top posts, how each hashtag and account did).
    const log = LOGGED.includes(name) ? (l) => addPull(l, name, d.payload, d.updatedAt) : null;
    if (src.paid) imports.setPaid(name, { payload: d.payload, updatedAt: d.updatedAt }, log).catch((e) => console.error(`[${name}] could not keep the result:`, e.message));
    if (LOGGED.includes(name)) keepPictures([[d.payload?.videos, d.updatedAt]]);
  } catch (e) {
    d.error = e.message;
    d.fails = (d.fails || 0) + 1;
    console.error(`[${name}] ${e.message}`);
  } finally {
    d.running = false;
    d.nextAt = new Date(CHECKED.includes(name) ? nextPullAt(name) : Date.now() + src.intervalMs).toISOString();
    broadcast();
  }
}

// ── Fixed pull days (SOCIAL_DAYS + SOCIAL_TIME, Malaysia time) ───────
// For the paid social pulls: once a day on the chosen days, instead of every SOCIAL_REFRESH_MINUTES.
// A server that was asleep at that time (Render's free plan) pulls when it wakes, unless the next pull is near.
// Days and time can change in the ⚙ Apify settings, so they are read from `config` every time.
const SOCIAL = ['tiktok', 'instagram', 'facebook'];
const fixedDays = (name) => !!config.refresh.socialDays && SOCIAL.includes(name);
const slots = () => pullDays(config.refresh.socialDays, config.refresh.socialTime);
const lastSlot = (now) => slots().last(now);
const nextSlot = (now) => slots().next(now);
const CATCH_UP_UNLESS_NEXT_WITHIN_MS = 4 * 3600_000;
const RETRY_AFTER_MS = 3600_000;
const TRIES_PER_SLOT = 3;
/** Whether a fixed-day source should pull now: its last pull time has passed since it last pulled. */
function dueNow(name, now = Date.now()) {
  const d = data[name];
  const slot = lastSlot(now);
  if (!slot || (d.updatedAt && Date.parse(d.updatedAt) >= slot)) return false;
  // Missed while asleep, and the next pull is close: wait for that one rather than pull twice.
  if (now - slot > 30 * 60_000 && nextSlot(now) - now < CATCH_UP_UNLESS_NEXT_WITHIN_MS) return false;
  // Every try is paid for: a failed pull is tried again an hour later, at most 3 times per pull.
  if (d.tries?.slot !== slot) d.tries = { slot, n: 0, at: 0 };
  return d.tries.n < TRIES_PER_SLOT && now - d.tries.at >= RETRY_AFTER_MS;
}

// The paid sources the ⚙ Apify settings can switch on and off, or move to other days: checked every
// 5 minutes against `config`, so a change there applies to the next pull without a restart.
const CHECKED = [...SOCIAL, 'tiktokTrends'];
/** Whether a source pulled every intervalMs (no pull days set) is due: its last result is that old. */
function dueByInterval(name, now = Date.now()) {
  const d = data[name];
  return (d.updatedAt ? now - Date.parse(d.updatedAt) : Infinity) >= SOURCES[name].intervalMs;
}
// Every try is paid for: after a failed one the next waits an hour (after 3 failures in a row, a whole interval),
// whatever the pull days are, so changing the ⚙ Apify settings never starts a paid retry early.
const retryWait = (name) => ((data[name].fails || 0) >= TRIES_PER_SLOT ? SOURCES[name].intervalMs : RETRY_AFTER_MS);
const retryAt = (name) => (data[name].fails && data[name].lastTryAt ? data[name].lastTryAt + retryWait(name) : 0);
function nextPullAt(name) {
  const d = data[name];
  const now = Date.now();
  if (fixedDays(name)) {
    // Today's pull failed and has tries left: the next try, else the next pull day.
    const slot = lastSlot(now);
    const missed = slot && (!d.updatedAt || Date.parse(d.updatedAt) < slot) && (d.tries?.slot !== slot || d.tries.n < TRIES_PER_SLOT);
    return missed && retryAt(name) > now ? retryAt(name) : nextSlot(now);
  }
  return Math.max(d.updatedAt ? Date.parse(d.updatedAt) + SOURCES[name].intervalMs : 0, retryAt(name), now);
}
function checkPaid() {
  for (const name of CHECKED) {
    const d = data[name];
    if (!SOURCES[name].enabled()) { d.nextAt = null; continue; }
    if (d.running) continue;
    const waiting = retryAt(name) > Date.now();
    if (!waiting && (fixedDays(name) ? dueNow(name) : dueByInterval(name))) {
      if (fixedDays(name)) { d.tries.n++; d.tries.at = Date.now(); }
      refresh(name);
    } else d.nextAt = new Date(nextPullAt(name)).toISOString();
  }
}

function schedule() {
  checkPaid();
  setInterval(checkPaid, 5 * 60_000);
  for (const [name, src] of Object.entries(SOURCES)) {
    if (CHECKED.includes(name) || !src.enabled()) continue;
    const age = data[name].updatedAt ? Date.now() - Date.parse(data[name].updatedAt) : Infinity;
    // Paid sources: don't re-scrape on every restart if the cache is still fresh.
    const firstIn = !src.paid || age >= src.intervalMs ? 0 : src.intervalMs - age;
    data[name].nextAt = new Date(Date.now() + firstIn).toISOString();
    setTimeout(() => {
      refresh(name);
      setInterval(() => refresh(name), src.intervalMs);
    }, firstIn);
  }
}

// ── Aggregation ──────────────────────────────────────────────────────
const videosOf = (name) => {
  const p = data[name].payload;
  return Array.isArray(p) ? p : Array.isArray(p?.videos) ? p.videos : [];
};

/** The sounds of the dashboard's videos (videos removed by hand don't count), plus the trend charts. */
function aggregateSounds(videos) {
  // Licensed music is merged across platforms by title + artist; "original sounds"
  // (voiceovers, SFX, remixes) are unique per platform so they key by platform + id.
  const norm = (x) => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const keyFor = (s, platform) => (s.original ? `${platform}:${s.id || norm(s.title)}` : `${norm(s.title)}|${norm(s.author)}`);
  const map = new Map();
  const byId = new Map(); // "platform:id" → key, so trend rows find their video-derived entry

  for (const v of [...videos.tiktok, ...videos.instagram]) {
    const s = v.sound;
    if (!s?.title) continue;
    const key = keyFor(s, v.platform);
    const e = map.get(key) || { ...s, key, platforms: [], videos: 0, totalViews: 0, examples: [], byPlatform: {} };
    if (!e.platforms.includes(v.platform)) e.platforms.push(v.platform);
    if (v.platform === 'tiktok') { e.url = s.url || e.url; e.audioUrl ||= s.audioUrl; e.cover ||= s.cover; }
    e.url ||= s.url;
    e.videos += 1;
    e.totalViews += v.stats.views;
    countFor(e, v);
    if (e.examples.length < 3) e.examples.push({ url: v.url, thumbnail: v.thumbnail, author: v.author?.handle });
    map.set(key, e);
    if (s.id) byId.set(`${v.platform}:${s.id}`, key);
  }
  for (const t of data.tiktokTrends.payload?.sounds || []) {
    const key = (t.id && byId.get(`tiktok:${t.id}`)) || keyFor(t, 'tiktok');
    const e = map.get(key) || { ...t, key, platforms: ['tiktok'], videos: 0, totalViews: 0, examples: [] };
    e.trendRank = t.rank;
    e.audioUrl ||= t.audioUrl;
    e.cover ||= t.cover;
    e.url ||= t.url;
    map.set(key, e);
  }
  for (const t of imported('songs')) {
    const key = (t.id && byId.get(`tiktok:${t.id}`)) || keyFor(t, 'tiktok');
    const e = map.get(key) || { ...t, key, platforms: ['tiktok'], videos: 0, totalViews: 0, examples: [] };
    e.trendRank ??= t.rank;
    e.creativeCenter = true;
    e.move ??= t.move;
    // The key of its day-by-day history (the chart in the pop-up).
    e.histKey ??= itemKey('songs', t);
    e.cover ||= t.cover;
    e.url ||= t.url;
    map.set(key, e);
  }
  for (const m of data.youtube.payload?.music || []) {
    map.set(`youtube:${m.id}`, { ...m, key: `youtube:${m.id}`, platforms: ['youtube'], videos: 0, totalViews: m.views, examples: [], ytRank: m.rank });
  }
  const sorted = [...map.values()]
    .map((s) => ({ ...s, kind: s.original ? 'original' : 'music' }))
    .sort((a, b) => b.videos - a.videos || (a.trendRank ?? 999) - (b.trendRank ?? 999) || (a.ytRank ?? 999) - (b.ytRank ?? 999));
  // Generous caps: the page shows the first 60 and has a "Show all" button.
  return topPerPlatform(sorted, 300, 220);
}

const PLATFORM_KEYS = ['tiktok', 'instagram', 'facebook', 'youtube'];
/** Counts a video towards an entry's own platform: byPlatform = { tiktok: { videos, views }, … }. */
function countFor(e, v) {
  const c = (e.byPlatform[v.platform] ||= { videos: 0, views: 0 });
  c.videos += 1;
  c.views += v.stats?.views || 0;
}
/**
 * The first `n` of a sorted list, plus each platform's own top `per` (by its own video count), so the
 * dashboard's platform buttons aren't left empty when one platform has most of the videos. Keeps the list's order.
 */
function topPerPlatform(sorted, n, per) {
  const keep = new Set(sorted.slice(0, n));
  for (const p of PLATFORM_KEYS) {
    sorted.filter((x) => x.platforms?.includes(p))
      .sort((a, b) => (b.byPlatform?.[p]?.videos || 0) - (a.byPlatform?.[p]?.videos || 0))
      .slice(0, per).forEach((x) => keep.add(x));
  }
  return sorted.filter((x) => keep.has(x));
}

/**
 * The hashtags most used by the dashboard's videos: fetched ones and TikTok videos pulled with the bookmark,
 * plus YouTube's trending chart past the 100 videos shown (up to 200), which count here only.
 */
function aggregateHashtags(videos) {
  const skip = new Set(['fyp', 'foryou', 'foryoupage', 'fypシ', 'viral', 'fy', 'xyzbca', 'trending', 'reels', 'tiktok']);
  const map = new Map();
  for (const v of [...Object.values(videos).flat(), ...(data.youtube.payload?.tagVideos || [])]) {
    for (const h of new Set((v.hashtags || []).map((x) => String(x).toLowerCase()))) {
      if (skip.has(h)) continue;
      const e = map.get(h) || { name: h, videos: 0, views: 0, platforms: [], byPlatform: {} };
      e.videos += 1;
      e.views += v.stats?.views || 0;
      if (!e.platforms.includes(v.platform)) e.platforms.push(v.platform);
      countFor(e, v);
      map.set(h, e);
    }
  }
  // Most tags are used by one video only, so the list is cut: the page shows 30 and has a "Show all" button.
  return topPerPlatform([...map.values()].sort((a, b) => b.videos - a.videos || b.views - a.views), 300, 150);
}

function importedVideos() {
  const have = new Set(videosOf('tiktok').map((v) => v.id));
  // The same video can be in two tags' pulls: show it once, carrying all its tags.
  const byId = new Map();
  for (const v of imported('videos')) {
    if (have.has(v.id)) continue;
    const seen = byId.get(v.id);
    if (seen) {
      if (v.tag && !seen.tags.includes(v.tag)) seen.tags.push(v.tag);
      // Its newest pull, so a video removed by hand comes back when any tag pulls it again.
      if (v.pulledAt > seen.pulledAt) seen.pulledAt = v.pulledAt;
      continue;
    }
    byId.set(v.id, scoreVideo({ ...v, stats: { ...v.stats }, tags: v.tag ? [v.tag] : [] }));
  }
  return [...byId.values()];
}

/**
 * Instagram's or Facebook's newest pull, with posts from the pulls of the last few days under it when it brought
 * fewer than about 100 (dayLog.js: stacked). The earlier ones carry `fromDay`, the day they were pulled.
 */
function withEarlier(name) {
  const latest = videosOf(name);
  const at = data[name].updatedAt;
  if (!at) return latest;
  const older = stacked(imports.platformDays(), name, new Set(latest.map((v) => v.id)), myDay(at), latest.length);
  return older.length ? [...latest, ...older.map((v) => scoreVideo({ ...v, stats: { ...v.stats } }))] : latest;
}

/** Instagram's and Facebook's posts carry where they came from (source: '#viralmalaysia' or '@worldofbuzz'), for the 🏷 menu. */
function withSource(name) {
  const posts = imports.postLog()[name]?.posts || {};
  return (v) => (posts[v.id]?.via ? { ...v, source: posts[v.id].via } : v);
}
/** YouTube's chart, then the followed channels' newest uploads that aren't in it. */
function youtubeVideos() {
  const chart = videosOf('youtube');
  const have = new Set(chart.map((v) => v.id));
  const ids = new Set(imports.follows().youtube.map((c) => c.id));
  const followed = (data.youtube.payload?.followed || []).filter((v) => !have.has(v.id) && ids.has(v.author?.url?.split('/channel/')[1]));
  return [...chart, ...followed.map((v) => scoreVideo({ ...v, stats: { ...v.stats } }))];
}

/** Every video the dashboard has, by platform, including ones removed from view by hand. */
const everyVideo = () => ({ tiktok: [...videosOf('tiktok'), ...importedVideos()], instagram: withEarlier('instagram').map(withPic).map(withSource('instagram')), facebook: withEarlier('facebook').map(withPic).map(withSource('facebook')), youtube: youtubeVideos() });

function snapshot() {
  const all = everyVideo();
  const hidden = imports.hidden();
  const videos = Object.fromEntries(Object.entries(all).map(([p, list]) => [p, list.filter((v) => isShown(v, hidden))]));
  const count = (o) => Object.values(o).reduce((n, list) => n + list.length, 0);
  return {
    serverTime: new Date().toISOString(),
    providers: {
      tiktok: tiktokStatus(),
      instagram: instagramStatus(),
      facebook: facebookStatus(),
      youtube: youtubeStatus(),
      searchTrends: { connected: true, via: 'Google Trends RSS · Malaysia (free)' },
      news: { connected: true, via: `RSS feeds${config.newsApiKey ? ' + NewsAPI' : ''}` },
    },
    sources: Object.fromEntries(
      Object.entries(data).map(([k, d]) => [
        k,
        { updatedAt: d.updatedAt, nextAt: d.nextAt || null, running: !!d.running, error: d.error, enabled: SOURCES[k].enabled() },
      ]),
    ),
    news: data.news.payload?.items || [],
    videos,
    // Videos removed from the dashboard by hand that it still has (for the Restore button).
    removedVideos: count(all) - count(videos),
    searchTrends: data.searchTrends.payload || [],
    trends: {
      hashtags: data.tiktokTrends.payload?.hashtags?.length ? data.tiktokTrends.payload.hashtags : imported('hashtags'),
      topics: imported('topics'),
      creators: imported('creators'),
      // Per list and tag: compared with which earlier pull, and how many items are new, up, down or dropped.
      moves: moves.groups(),
      // TikTok One's audience categories, for the "not pulled today" reminder.
      categories: CATEGORIES,
      // When each Creative Center list was last imported, and for which region/period.
      imports: Object.fromEntries(IMPORT_TYPES.filter((t) => imports.get()[t]).map((t) => {
        const { importedAt, region, period, items, pulls } = imports.get()[t];
        // Each tag's newest pull, newest first, for the dashboard's tag buttons.
        const tags = [];
        for (const p of [...(pulls || [])].reverse()) if (p.tag && !tags.some((x) => x.tag === p.tag)) tags.push({ tag: p.tag, at: p.at });
        return [t, { importedAt, region, period, count: items.length, pulls: pulls?.length || 1, tags }];
      })),
    },
    sounds: aggregateSounds(videos),
    hashtags: aggregateHashtags(videos),
    watch: watchStatus(),
    follows: followsView(),
  };
}

/** The watchlist, each with the lists whose newest pull dropped it (where it was on the pull before). */
function watchStatus() {
  return imports.watch().map((w) => {
    if (w.kind === 'video') return pictures.has(w.key) && w.video ? { ...w, video: { ...w.video, pic: `/api/pic/${encodeURIComponent(w.key)}` } } : w;
    const dropped = w.kind === 'sound'
      ? (w.hist ? moves.droppedFrom('songs', w.hist).map((tag) => ({ type: 'songs', tag })) : [])
      : ['hashtags', 'topics'].flatMap((type) => moves.droppedFrom(type, w.key).map((tag) => ({ type, tag })));
    return { ...w, dropped };
  });
}

// ── Live push (Server-Sent Events) ───────────────────────────────────
// The stream only says "changed"; each tab then downloads /api/state, compressed and built once per change.
// (The whole state is megabytes and was sent uncompressed to every tab about once a minute.)
const clients = new Set();
// Tabs opened before this change, which still expect the whole state on the stream (until they're reloaded).
const legacyClients = new Set();
let version = 1;
let broadcastTimer;
function broadcast() {
  clearTimeout(broadcastTimer);
  broadcastTimer = setTimeout(() => {
    version += 1;
    const msg = `event: changed\ndata: {"v":${version}}\n\n`;
    for (const res of clients) res.write(msg);
    if (legacyClients.size) {
      const full = `event: state\ndata: ${JSON.stringify(snapshot())}\n\n`;
      for (const res of legacyClients) res.write(full);
    }
  }, 200);
}

// /api/state, built once per change (and at least once a minute) and compressed once per encoding, however many tabs ask.
const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);
let built = null; // { version, at, body, enc: { br, gzip } (promises of Buffers) }
function stateBody() {
  if (!built || built.version !== version || Date.now() - built.at > 60_000) {
    built = { version, at: Date.now(), body: Buffer.from(JSON.stringify(snapshot())), enc: {} };
  }
  return built;
}
function compressed(b, encoding) {
  b.enc[encoding] ||= (encoding === 'br'
    ? brotli(b.body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: b.body.length } })
    : gzip(b.body, { level: 6 })
  ).catch(() => null);
  return b.enc[encoding];
}
/** A JSON answer, compressed when the browser takes it (the Backup tab's lists are about 1 MB, about 10 times less packed). */
async function sendJson(req, res, obj) {
  const b = { body: Buffer.from(JSON.stringify(obj)), enc: {} };
  const accepts = String(req.headers['accept-encoding'] || '');
  const encoding = /\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : null;
  const packed = encoding && (await compressed(b, encoding));
  res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' });
  if (packed) res.set('Content-Encoding', encoding);
  res.end(packed || b.body);
}

// ── HTTP ─────────────────────────────────────────────────────────────
const app = express();
// Render's proxy says whether the visit was over HTTPS (for the sign-in cookie's Secure flag).
app.set('trust proxy', true);
// 'ok', how long this server has been up (a wake that failed, or a restart, shows there) and its memory (512 MB on Render's free plan).
app.get('/healthz', (_req, res) => {
  const m = process.memoryUsage(), mb = (n) => Math.round(n / 1e6);
  // Total first (the wake job notes the start of this line); then what it is made of, to see what a crash would come from.
  res.type('text').send(`ok · up ${Math.round(process.uptime() / 60)} min · ${mb(m.rss)} MB · heap ${mb(m.heapUsed)}/${mb(v8.getHeapStatistics().heap_size_limit)} MB · outside heap ${mb(m.external)} MB`);
});
// Everything below needs a sign-in, except the sign-in page itself and the bookmark's import page.
app.use(auth.gate);
app.post('/api/login', express.json({ limit: '2kb' }), auth.login);
app.post('/api/logout', auth.logout);
app.get('/api/session', auth.session);
app.get(auth.SHARE_PATH, auth.openShare);
app.use(express.static(path.join(ROOT, 'public')));

app.get('/api/state', async (req, res) => {
  const b = stateBody();
  const accepts = String(req.headers['accept-encoding'] || '');
  const encoding = /\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : null;
  const packed = encoding && (await compressed(b, encoding));
  res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding', 'X-State-Version': String(b.version) });
  if (packed) res.set('Content-Encoding', encoding);
  res.end(packed || b.body);
});

app.get('/api/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  // Pages from before the "changed" notices don't ask for ?v=2: they still get the whole state.
  const legacy = req.query.v !== '2';
  const set = legacy ? legacyClients : clients;
  // Whose tab this is: turning a share link off closes its viewers' streams (see endShare).
  res.share = req.user?.share || null;
  res.write(legacy ? `event: state\ndata: ${JSON.stringify(snapshot())}\n\n` : `event: changed\ndata: {"v":${version}}\n\n`);
  set.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(ping);
    set.delete(res);
  });
});

/**
 * A share link was turned off: its viewers' open tabs are told at once. The notice makes the page ask for the
 * state again, which is refused now, so it goes to the sign-in page; then the stream is closed.
 * (Without this a tab left open kept showing what it had until the next change, often minutes later.)
 */
function endShare(id) {
  for (const set of [clients, legacyClients]) {
    for (const res of set) {
      if (res.share !== id) continue;
      if (set === clients) res.write(`event: changed\ndata: {"v":${version + 1}}\n\n`);
      res.end();
      set.delete(res);
    }
  }
}

// Manual refreshes spend API quota or money, so they need REFRESH_PASSWORD.
// Wrong guesses are counted across all visitors, since client IPs can be spoofed.
const MAX_BAD_PASSWORDS = 20;
const BAD_PASSWORD_WINDOW_MS = 15 * 60_000;
let badPasswords = { count: 0, since: 0 };
const sha256 = (s) => createHash('sha256').update(s).digest();

function requireRefreshPassword(req, res, next) {
  // Signed in as the owner: no password needed.
  if (auth.required && req.user?.role === 'owner') return next();
  if (!config.refreshPassword) {
    if (!config.hosted) return next();
    return res.status(403).json({ error: 'Manual refresh is off. Set REFRESH_PASSWORD on the server to turn it on.' });
  }
  if (Date.now() - badPasswords.since > BAD_PASSWORD_WINDOW_MS) badPasswords = { count: 0, since: Date.now() };
  if (badPasswords.count >= MAX_BAD_PASSWORDS) {
    return res.status(429).json({ error: 'Too many wrong passwords. Try again in 15 minutes.' });
  }
  const given = req.body?.password;
  if (typeof given !== 'string' || !given) return res.status(401).json({ error: 'Password needed' });
  if (timingSafeEqual(sha256(given.trim()), sha256(config.refreshPassword))) return next();
  badPasswords.count += 1;
  res.status(401).json({ error: 'Wrong password' });
}

app.post('/api/refresh/:source', express.json({ limit: '1kb' }), requireRefreshPassword, (req, res) => {
  const names = req.params.source === 'all' ? Object.keys(SOURCES) : [req.params.source];
  const started = [];
  const skipped = [];
  for (const name of names) {
    const src = SOURCES[name];
    if (!src) return res.status(404).json({ error: `Unknown source ${name}` });
    const d = data[name];
    if (!src.enabled() || d.running) { skipped.push(name); continue; }
    if (src.paid && d.lastManualAt && Date.now() - d.lastManualAt < config.refresh.manualSocialMinMs) {
      skipped.push(name);
      continue;
    }
    if (src.paid) d.lastManualAt = Date.now();
    refresh(name);
    started.push(name);
  }
  res.json({ started, skipped });
});

// The bookmark opens /import.html with the list it read; that page posts it here.
// Same password rule as manual refresh: open on your own computer, protected when hosted.
app.post('/api/import/tiktok', express.json({ limit: '2mb' }), requireRefreshPassword, async (req, res) => {
  const payload = sanitizePayload(req.body?.payload);
  if (!payload.cards.length) return res.status(400).json({ error: 'The import had no list items in it.' });
  const wrongPage = nonTrendPage(payload.pageUrl);
  if (wrongPage) {
    return res.status(400).json({ blocked: true, error: `That page is ${wrongPage}, not a trend list, so nothing was imported. Open Creative Center's trending Hashtags, Songs, Creators or Videos list and click the bookmark there.` });
  }
  const detected = detectType(payload);
  const type = IMPORT_TYPES.includes(req.body?.type) ? req.body.type : detected;
  if (!type) {
    return res.status(422).json({ needsType: true, error: "Couldn't tell which list this is, so nothing was saved yet. Choose the list type above and press \"Save as this type\"." });
  }
  // TikTok One's region or language menu read in place of an empty (or still loading) topic list.
  if ((type === 'topics' || type === 'hashtags') && looksLikeFilterMenu(parseImport(payload, type).items.map((it) => it.name || it.title))) {
    return res.status(422).json({ error: 'That was TikTok One\'s region or language menu, not the topic list (the list was empty or still loading), so nothing was saved and your earlier pull is kept. Pull it again in a minute.' });
  }
  // A list of bare names and numbers (no pictures, links or players) can't be videos or songs.
  if ((type === 'videos' || type === 'songs') && !payload.cards.some((c) => c.images.length || c.links.length || c.frames.length)) {
    return res.status(422).json({ needsType: true, type: 'hashtags', error: `This list only has names and view counts, with no ${type === 'videos' ? 'video clips' : 'audio or covers'}, so it can't be saved as ${type}. It looks like a hashtag or topic list: save it as Hashtags.` });
  }
  try {
    // The tag (TikTok One's audience category, e.g. "Games") keeps lists from mixing. It can be fixed on the import page.
    const tag = tagOf(payload);
    const saved = [];
    // Video cards found beside the main list (TikTok One shows them next to its keyword list).
    const also = {};
    if (type !== 'videos' && looksLikeVideos(payload.extraCards)) {
      const { items: vids, at } = await imports.save({ ...payload, cards: payload.extraCards, extraCards: [] }, 'videos', tag);
      if (vids.length) {
        also.videos = vids.length;
        also.keywords = new Set(vids.map((v) => v.keyword).filter(Boolean)).size;
        saved.push({ type: 'videos', at });
        console.log(`[tiktok import] ${vids.length} videos beside the list (${payload.region || 'region unknown'})`);
      }
    }
    const { items, total, pulls, at } = await imports.save(payload, type, tag);
    // A creator's own TikTok page (bookmark on tiktok.com/@name): that creator is followed, with when it was pulled.
    if (payload.creator && items.length) {
      const f = imports.follows();
      const old = f.tiktok.find((x) => x.handle === payload.creator);
      const entry = { handle: payload.creator, name: payload.creatorName || old?.name || payload.creator, at };
      await imports.setFollows({ ...f, tiktok: [...f.tiktok.filter((x) => x !== old), entry] });
    }
    if (at) saved.push({ type, at });
    backupDays = null;
    listsChanged();
    if (!items.length) return res.status(422).json({ error: `Could not read any ${type} from that page.`, type, detected });
    console.log(`[tiktok import] ${items.length} ${type} (${payload.region || 'region unknown'})`);
    broadcast();
    res.json({ type, detected, count: items.length, total, pulls, tag, saved, tags: tagChoices(), region: payload.region, period: payload.period, also, oldBookmark: !(payload.v >= BOOKMARK_VERSION) && (payload.v >= 8 ? "update" : "old"),
      // On a host that wipes its disk, an import without a backup is lost at the next restart.
      backup: config.hosted || imports.backupStatus() !== 'off' ? imports.backupStatus() : 'local', preview: items.slice(0, 12) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── ＋ Follow on a video card ──
// Instagram and Facebook: the ⚙ Apify account and page lists (pulled on the pull days, at no extra cost: their posts
// share one total). YouTube: the channel's newest uploads, read with the chart (free). TikTok: a list of creators
// to pull by hand, with the bookmark on their TikTok page (nothing is pulled by itself).
const FOLLOW_MAX = { youtube: 20, tiktok: 30 };
const PAGE_LISTS = { instagram: 'instagram.pages', facebook: 'facebook.pages' };
app.post('/api/follow', express.json({ limit: '4kb' }), auth.ownerOnly, requireRefreshPassword, async (req, res) => {
  const platform = req.body?.platform;
  const on = req.body?.on !== false;
  const name = str(req.body?.name, 100);
  let id = str(req.body?.id, 300);
  try {
    if (PAGE_LISTS[platform]) {
      if (platform === 'instagram') id = id?.replace(/^@/, '');
      const ok = platform === 'instagram' ? /^[\w.]{1,30}$/.test(id || '') : /^https:\/\/(www\.|m\.|web\.)?facebook\.com\/[^\s"<>]+$/.test(id || '');
      if (!ok) return res.status(400).json({ error: `That ${platform === 'instagram' ? 'account' : 'page'} can't be followed (no ${platform === 'instagram' ? 'username' : 'page link'} on the post).` });
      const values = apifySettings.view().values;
      const list = values[PAGE_LISTS[platform]] || [];
      const key = accountKey(id);
      const rest = list.filter((x) => accountKey(x) !== key);
      if (on && rest.length !== list.length) return res.json({ ok: true, follows: followsView() });
      if (on && rest.length >= apifySettings.view().maxList) {
        return res.status(400).json({ error: `You follow ${rest.length} ${platform === 'instagram' ? 'Instagram accounts' : 'Facebook pages'} already, the most one pull takes. Remove one in ⚙ Apify first.` });
      }
      await apifySettings.save({ ...values, [PAGE_LISTS[platform]]: on ? [...rest, id] : rest });
      console.log(`[follow] ${platform} ${on ? '+' : '-'} ${id}`);
    } else if (FOLLOW_MAX[platform]) {
      const f = imports.follows();
      const ok = platform === 'youtube' ? /^UC[\w-]{22}$/.test(id || '') : /^[\w.]{2,30}$/.test((id = id?.replace(/^@/, '').toLowerCase()) || '');
      if (!ok) return res.status(400).json({ error: `That ${platform === 'youtube' ? 'channel' : 'creator'} can't be followed.` });
      const keyOf = (x) => (platform === 'youtube' ? x.id : x.handle);
      const rest = f[platform].filter((x) => keyOf(x) !== id);
      if (on && rest.length >= FOLLOW_MAX[platform]) return res.status(400).json({ error: `You follow ${rest.length} already, the most. Unfollow one first.` });
      const old = f[platform].find((x) => keyOf(x) === id);
      const entry = platform === 'youtube' ? { id, name: name || old?.name || id } : { handle: id, name: name || old?.name || id, at: old?.at || null };
      await imports.setFollows({ ...f, [platform]: on ? [...rest, entry] : rest });
      console.log(`[follow] ${platform} ${on ? '+' : '-'} ${id}`);
      if (platform === 'youtube') {
        setYouTubeFollows(imports.follows().youtube);
        // The new channel's uploads now (they are read again every 2 hours after that).
        refresh('youtube').catch(() => {});
      }
    } else {
      return res.status(400).json({ error: 'Unknown platform.' });
    }
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  broadcast();
  res.json({ ok: true, follows: followsView() });
});
/** Who is followed on each platform, for the dashboard (⭐ on cards, the ⭐ Followed choice, the TikTok reminder). */
function followsView() {
  const f = imports.follows();
  return { instagram: config.instagram.pages, facebook: config.facebook.pages, youtube: f.youtube, tiktok: f.tiktok };
}

// The import page asks this after saving: has the copy to GitHub finished? ('saving', 'ok', 'failed', 'off')
app.post('/api/import/status', express.json({ limit: '1kb' }), requireRefreshPassword, (_req, res) => {
  res.json({ backup: imports.backupStatus() });
});

// For "pull all" on TikTok One: the categories pulled before (newest pull of each), so the window can tick them.
app.post('/api/import/tiktok/remembered', express.json({ limit: '1kb' }), requireRefreshPassword, (_req, res) => {
  const last = new Map();
  for (const t of ['topics', 'videos']) {
    for (const p of imports.get()[t]?.pulls || []) if (p.tag && !(last.get(p.tag) > p.at)) last.set(p.tag, p.at);
  }
  res.json({ categories: CATEGORIES, pulled: [...last].map(([tag, at]) => ({ tag, at })).sort((a, b) => b.at.localeCompare(a.at)) });
});

// The tags to offer on the import page: TikTok One's categories, then any others already used.
function tagChoices() {
  const used = IMPORT_TYPES.flatMap((t) => (imports.get()[t]?.pulls || []).map((p) => p.tag)).filter(Boolean);
  return [...new Set([...CATEGORIES, ...used])];
}

// Change the tag of the pulls one import made, e.g. when the page's category wasn't read.
app.post('/api/import/tiktok/tag', express.json({ limit: '4kb' }), requireRefreshPassword, async (req, res) => {
  const tag = cleanTag(req.body?.tag);
  const list = Array.isArray(req.body?.saved) ? req.body.saved.slice(0, 4) : [];
  let changed = 0;
  for (const s of list) {
    if (IMPORT_TYPES.includes(s?.type) && typeof s.at === 'string' && (await imports.retag(s.type, s.at, tag))) changed++;
  }
  if (!changed) return res.status(404).json({ error: 'That import is no longer in the list.' });
  backupDays = null;
  listsChanged();
  console.log(`[tiktok import] tagged ${changed} pull(s) as ${tag || '(no tag)'}`);
  broadcast();
  res.json({ tag, changed });
});

// Take a tag off every pull that has it (e.g. one typed by hand by mistake). The lists stay, untagged.
app.post('/api/import/tiktok/untag', express.json({ limit: '4kb' }), requireRefreshPassword, async (req, res) => {
  const tag = cleanTag(req.body?.tag);
  if (!tag) return res.status(400).json({ error: 'No tag given.' });
  const pulls = await imports.untag(tag);
  if (!pulls) return res.status(404).json({ error: `No pulls have the tag "${tag}".` });
  backupDays = null;
  listsChanged();
  console.log(`[tiktok import] removed the tag ${tag} from ${pulls} pull(s)`);
  broadcast();
  res.json({ tag, pulls });
});

// What the backup holds, for the dashboard's 📦 Backup tab. Read-only, and without the raw capture.
// - /api/import/backup: today, from this server's own copy (the same data the backup gist has, and newer
//   Instagram/Facebook/YouTube numbers): no call to GitHub, so the tab opens at once.
// - /api/import/backup/days: the earlier days kept (the gist's history and the monthly archive), read from GitHub
//   only when the tab asks for them, and kept for 10 minutes so visits don't spend GitHub's rate limit.
// - /api/import/backup?day=YYYY-MM-DD: that day as it was at its end (Malaysia time), read from GitHub.
const backupLists = (st) => {
  st = { ...st };
  // Versions saved before topics existed hold the TikTok One list under hashtags.
  if (st.hashtags && !st.topics && /user-insight/i.test(st.hashtags.pageUrl || '')) [st.topics, st.hashtags] = [st.hashtags, undefined];
  return Object.fromEntries(IMPORT_TYPES.filter((t) => st?.[t]?.items?.length).map((t) => {
    const { importedAt, region, period, pageUrl, pulls } = st[t];
    // Videos removed from the dashboard are still here, marked.
    const items = t === 'videos' && st.hidden ? st[t].items.map((v) => (isShown(v, st.hidden) ? v : { ...v, removed: true })) : st[t].items;
    return [t, { items, importedAt, region, period, pageUrl, pulls: pulls || [] }];
  }));
};
// A day's Instagram, Facebook and YouTube videos: this server's own record has today's and yesterday's with their
// newest numbers (saved to GitHub only every few hours); older days come from the saved copy.
const backupPlatforms = (st, day) => {
  const mine = dayRecord(imports.get(), day, myDay);
  const out = Object.keys(mine).length ? mine : dayRecord(st, day, myDay);
  for (const p of LOGGED) if (out[p]?.videos) out[p] = { ...out[p], videos: out[p].videos.map(withPic) };
  return out;
};
const backupState = () => ({ status: imports.backupStatus(), lastBackup: imports.lastBackup(), archive: imports.archiveError() ? 'failed' : 'ok' });
let backupDays = null; // { at, days: [{ day, version?, savedAt?, raw? }] }
async function savedDays() {
  if (!backupDays || Date.now() - backupDays.at > 10 * 60_000) {
    const [history, archived] = await Promise.all([backup.history(),
      backup.archived().catch((e) => (console.error('[tiktok import] could not list the archive:', e.message), []))]);
    // The last save of each day, newest day first: from the backup's history (its newest 500 saves),
    // then older days from the monthly archive.
    const days = [];
    for (const h of history) if (!days.some((d) => d.day === myDay(h.savedAt))) days.push({ day: myDay(h.savedAt), ...h });
    for (const a of archived) if (!days.some((d) => d.day === a.day)) days.push(a);
    days.sort((a, b) => b.day.localeCompare(a.day));
    backupDays = { at: Date.now(), days };
  }
  return backupDays.days;
}
app.get('/api/import/backup/days', async (req, res) => {
  if (!backup) return res.json({ ...backupState(), days: [] });
  try {
    // Only the dates go to the page: versions and archive addresses stay on the server.
    res.json({ ...backupState(), days: (await savedDays()).map(({ day }) => ({ day })) });
  } catch (e) {
    res.status(502).json({ ...backupState(), error: `Could not read the backup: ${e.message}` });
  }
});
app.get('/api/import/backup', async (req, res) => {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(req.query.day || '') ? req.query.day : null;
  const today = myDay(new Date().toISOString());
  if (!day || day === today || !backup) {
    return sendJson(req, res, { ...backupState(), source: 'server', day: today, lists: backupLists(imports.get()), platforms: backupPlatforms({}, today) });
  }
  try {
    const want = (await savedDays()).find((d) => d.day === day);
    if (!want) return res.status(404).json({ ...backupState(), error: 'Nothing was saved that day.' });
    const saved = want.version ? { state: await backup.revision(want.version), savedAt: want.savedAt } : await backup.readArchived(want.raw);
    sendJson(req, res, { ...backupState(), source: 'gist', day, savedAt: saved.savedAt, lists: backupLists(saved.state), platforms: backupPlatforms(saved.state, day) });
  } catch (e) {
    res.status(502).json({ ...backupState(), error: `Could not read the backup: ${e.message}` });
  }
});

// Take videos off the dashboard (the "Remove these" button). They stay in the saved lists and the backup.
app.post('/api/videos/hide', express.json({ limit: '512kb' }), requireRefreshPassword, async (req, res) => {
  const want = new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).filter((x) => typeof x === 'string').slice(0, 10_000));
  // Only videos the dashboard really has.
  const ids = [...new Set(Object.values(everyVideo()).flat().map((v) => v.id).filter((id) => want.has(id)))];
  if (!ids.length) return res.status(404).json({ error: 'Those videos are no longer on the dashboard.' });
  await imports.hide(ids);
  console.log(`[videos] removed ${ids.length} from the dashboard`);
  broadcast();
  res.json({ removed: ids.length });
});
// Show every removed video again.
app.post('/api/videos/unhide', express.json({ limit: '1kb' }), requireRefreshPassword, async (_req, res) => {
  const restored = await imports.unhide();
  broadcast();
  res.json({ restored });
});

// Remove one imported list (hashtags, songs, creators or videos).
app.delete('/api/import/tiktok/:type', requireRefreshPassword, async (req, res) => {
  if (!IMPORT_TYPES.includes(req.params.type)) return res.status(400).json({ error: 'Unknown list type.' });
  await imports.clear(req.params.type);
  console.log(`[tiktok import] removed ${req.params.type}`);
  broadcast();
  res.json({ removed: req.params.type });
});

// ── Watchlist, item history and the week's summary ──
// Pin or unpin a hashtag/topic (kind 'tag', key = its name) or a sound (kind 'sound', key = the dashboard's sound key;
// hist = its key in the TikTok song lists, for movement and history), or save a video (kind 'video', key = its id,
// video = a copy of the card, so it stays after the video drops out of the trending lists).
// Pinned by hand and followed because of saved videos count separately, so saved videos never use up the room
// for hand pins (500 saves × 5 hashtags and a sound would fill 200 at about 35 saves).
const MAX_WATCH = 200;
const MAX_FOLLOWS = 1000;
const MAX_SAVED_VIDEOS = 500;
const byHand = (w) => w.kind !== 'video' && !w.via;
const followed = (w) => w.kind !== 'video' && !!w.via;
const KINDS = ['tag', 'sound', 'video'];
const str = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const httpsUrl = (v) => (typeof v === 'string' && /^https:\/\/[^\s"<>]+$/.test(v) ? v.slice(0, 2000) : undefined);
// Capped at a trillion: nothing has more views, and a silly number would stretch the card.
const count = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.min(Math.round(Number(v)), 1e12) : 0);
/** A saved video's copy of its card: only the fields the card shows, checked. */
function videoCopy(v) {
  if (!v || typeof v !== 'object' || !PLATFORM_KEYS.includes(v.platform) || !httpsUrl(v.url)) return null;
  const st = v.stats || {};
  const s = v.sound && typeof v.sound === 'object' ? v.sound : null;
  return {
    platform: v.platform,
    url: httpsUrl(v.url),
    caption: str(v.caption, 1000) || '',
    author: { name: str(v.author?.name, 120) || undefined, handle: str(v.author?.handle, 120) || undefined, url: httpsUrl(v.author?.url) },
    thumbnail: httpsUrl(v.thumbnail),
    thumbnailFallback: httpsUrl(v.thumbnailFallback),
    videoUrl: httpsUrl(v.videoUrl),
    stats: { views: count(st.views), likes: count(st.likes), comments: count(st.comments), shares: count(st.shares) },
    postedAt: Number.isFinite(Date.parse(v.postedAt)) ? new Date(v.postedAt).toISOString() : undefined,
    isShort: v.isShort === true || undefined,
    isVideo: v.isVideo === true || undefined,
    hashtags: Array.isArray(v.hashtags) ? v.hashtags.map((h) => str(h, 100)).filter(Boolean).slice(0, 30) : undefined,
    sound: s && str(s.title) ? { title: str(s.title), author: str(s.author) || undefined, url: httpsUrl(s.url), original: s.original === true || undefined } : undefined,
  };
}
app.post('/api/watch', express.json({ limit: '24kb' }), requireRefreshPassword, async (req, res) => {
  const kind = KINDS.includes(req.body?.kind) ? req.body.kind : null;
  let key = str(req.body?.key);
  if (!kind || !key) return res.status(400).json({ error: 'Nothing to pin.' });
  if (kind === 'tag') key = key.toLowerCase().replace(/^#/, '');
  const old = imports.watch().find((w) => w.kind === kind && w.key === key);
  let list = imports.watch().filter((w) => w !== old);
  const on = req.body?.on !== false;
  // Hashtags and the sound followed because of a saved video carry its key in "via"; removing the video
  // unfollows those no other saved video still needs. (Pinned by hand: no "via", left alone.)
  if (kind === 'video' && !on) {
    list = list.flatMap((w) => {
      if (!w.via?.includes(key)) return [w];
      const via = w.via.filter((x) => x !== key);
      return via.length ? [{ ...w, via }] : [];
    });
  }
  if (on) {
    let video;
    if (kind === 'video') {
      video = videoCopy(req.body?.video);
      if (!video) return res.status(400).json({ error: 'That video could not be saved.' });
      if (!old && list.filter((w) => w.kind === 'video').length >= MAX_SAVED_VIDEOS) return res.status(400).json({ error: `Saved videos are full (${MAX_SAVED_VIDEOS}). Remove one first.` });
    } else if (!(old && byHand(old)) && list.filter(byHand).length >= MAX_WATCH) {
      return res.status(400).json({ error: `The watchlist is full (${MAX_WATCH}). Unpin something first.` });
    }
    // Saving again keeps the date it was first saved.
    list.push({ kind, key, label: str(req.body?.label) || key, hist: str(req.body?.hist) || undefined, video, at: old?.at || new Date().toISOString() });
    // Saving a video also follows its sound and its hashtags (while there's room: MAX_FOLLOWS).
    if (kind === 'video') {
      const f = req.body?.follow || {};
      const follows = [
        ...(f.sound ? [{ kind: 'sound', key: str(f.sound.key, 300), label: str(f.sound.label), hist: str(f.sound.hist, 300) || undefined }] : []),
        ...(Array.isArray(f.tags) ? f.tags.slice(0, 30) : []).map((t) => ({ kind: 'tag', key: str(t?.key, 100)?.toLowerCase().replace(/^#/, ''), label: str(t?.label, 101) })),
      ].filter((x) => x.key);
      for (const x of follows) {
        const i = list.findIndex((w) => w.kind === x.kind && w.key === x.key);
        if (i >= 0) {
          // Already followed: by hand (left as is), or for other saved videos (this one is added).
          if (list[i].via && !list[i].via.includes(key)) list[i] = { ...list[i], via: [...list[i].via, key] };
        } else if (list.filter(followed).length < MAX_FOLLOWS) {
          list.push({ ...x, label: x.label || x.key, via: [key], at: new Date().toISOString() });
        }
      }
    }
  }
  await imports.setWatch(list);
  savedPictures();
  broadcast();
  res.json({ on, count: list.length });
});

// ── ⚙ Apify settings: what the paid pulls ask for, and when. Owner only; saving needs the password. ──
app.get('/api/apify-settings', auth.ownerOnly, async (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ ...apifySettings.view(), estimate: apifyEstimate(), usage: await apifyUsage(), report: apifyReport(), found: apifyFound() });
});
/** How each hashtag and account did over the last 7 days, per platform (from the week's log). */
function apifyReport() {
  const now = currentSources(config);
  return Object.fromEntries(LOGGED.map((p) => [p, sourceReport(imports.postLog(), p, now[p])]));
}
/** Accounts the hashtag searches found this week that aren't followed yet, per platform (⚙ Apify's + Follow). */
function apifyFound() {
  const now = currentSources(config);
  return Object.fromEntries(LOGGED.map((p) => [p, foundAccounts(imports.postLog(), p, now[p])]));
}
// This month's Apify spend, for the dashboard's warning banner (checked every half hour).
app.get('/api/apify-usage', auth.ownerOnly, async (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ usage: config.apifyToken ? await apifyUsage() : null });
});
// The price of values not saved yet, for the panel's live estimate.
app.post('/api/apify-settings/estimate', express.json({ limit: '16kb' }), auth.ownerOnly, (req, res) => {
  try { res.json(apifyEstimate(req.body?.values || {})); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/apify-settings', express.json({ limit: '16kb' }), auth.ownerOnly, requireRefreshPassword, async (req, res) => {
  try {
    if (req.body?.reset) await apifySettings.reset();
    else await apifySettings.save(req.body?.values || {});
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  const { changed } = apifySettings.view();
  console.log(`[apify settings] ${req.body?.reset ? 'back to the env values' : `saved (${changed.length ? 'changed: ' + changed.join(', ') : 'same as the env'})`}`);
  // A platform just switched on pulls now; everything else applies to the next pull.
  checkPaid();
  broadcast();
  res.json({ ...apifySettings.view(), estimate: apifyEstimate(), report: apifyReport(), found: apifyFound() });
});

// ── View-only share links (like a Google Drive link): whoever opens one sees the dashboard but can't change it ──
const MAX_SHARES = 50;
const shareOut = (x) => ({ id: x.id, name: x.name, at: x.at, path: auth.sharePath(x.id) });
app.get('/api/shares', auth.ownerOnly, (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ on: auth.required && auth.ready, shares: imports.shares().map(shareOut) });
});
app.post('/api/shares', express.json({ limit: '2kb' }), auth.ownerOnly, requireRefreshPassword, async (req, res) => {
  if (!auth.required || !auth.ready) return res.status(400).json({ error: 'Share links need the sign-in: set LOGIN_USERNAME and REFRESH_PASSWORD.' });
  const list = imports.shares();
  if (list.length >= MAX_SHARES) return res.status(400).json({ error: `You have ${MAX_SHARES} links. Turn one off first.` });
  const link = { id: auth.newShareId(), name: str(req.body?.name, 60) || `Link ${list.length + 1}`, at: new Date().toISOString() };
  await imports.setShares([...list, link]);
  res.json(shareOut(link));
});
app.post('/api/shares/off', express.json({ limit: '2kb' }), auth.ownerOnly, requireRefreshPassword, async (req, res) => {
  const list = imports.shares();
  const left = list.filter((x) => x.id !== req.body?.id);
  if (left.length === list.length) return res.status(404).json({ error: 'That link is already off.' });
  await imports.setShares(left);
  endShare(req.body.id);
  res.json({ ok: true });
});

// ?kind=tag|sound&key=… : the item's place on each day its lists were pulled, over the last 4 weeks.
app.get('/api/history', async (req, res) => {
  const kind = req.query.kind === 'sound' ? 'sound' : 'tag';
  const key = str(req.query.key);
  if (!key) return res.status(400).json({ error: 'No item given.' });
  try {
    res.set('Cache-Control', 'no-store').json({ kind, key, archive: !!backup, ...(await history.item(kind, key)) });
  } catch (e) {
    res.status(502).json({ error: `Could not read the archive: ${e.message}` });
  }
});

app.get('/api/weekly', async (_req, res) => {
  try {
    const week = await history.weekly();
    // Top posts: TikTok's from the archive (history.js), Instagram's and Facebook's from the week's log.
    const posts = { tiktok: week.posts?.tiktok || [], ...Object.fromEntries(LOGGED.map((p) => [p, topPosts(imports.postLog(), p)])) };
    res.set('Cache-Control', 'no-store').json({ ...week, posts });
  } catch (e) {
    res.status(502).json({ error: `Could not read the archive: ${e.message}` });
  }
});

// Thumbnails/audio from these CDNs refuse hotlinking, so we relay them.
// Restricted to known media hosts so this can't be used as an open proxy.
const MEDIA_HOSTS = ['tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'ibyteimg.com', 'muscdn.com', 'tiktokv.com', 'byteoversea.com', 'cdninstagram.com', 'fbcdn.net'];
const allowedHost = (h) => MEDIA_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
const IG_PICTURE = /^\/(p|reel|tv)\/[\w-]+\/media\/?$/;
const allowedMedia = (u) => allowedHost(u.hostname) || (u.hostname === 'www.instagram.com' && IG_PICTURE.test(u.pathname));

/** A picture's bytes for pictures.js (only from the media hosts, at most 8 MB), or null. */
async function fetchImage(url) {
  let target = new URL(url);
  for (let hop = 0; hop < 4; hop++) {
    if (target.protocol !== 'https:' || !allowedMedia(target)) return null;
    const res = await fetch(target, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'image/jpeg,image/webp,image/*' }, signal: AbortSignal.timeout(15_000) });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      res.body?.cancel();
      target = new URL(res.headers.get('location'), target);
      continue;
    }
    if (!res.ok || !String(res.headers.get('content-type') || '').startsWith('image/') || Number(res.headers.get('content-length')) > 8e6) {
      res.body?.cancel();
      return null;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length <= 8e6 ? buf : null;
  }
  return null;
}

// The server's copies of the card pictures (pictures.js). Each id names one post, so it's cached for a week.
app.get('/api/pic/:id', (req, res) => {
  const buf = PIC_ID.test(req.params.id) && pictures.get(req.params.id);
  if (!buf) return res.status(404).end();
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=604800' }).end(buf);
});

// Links the CDN said are gone (expired or removed): answered at once for 6 hours instead of asking again.
const GONE = [403, 404, 410];
const GONE_MS = 6 * 3600_000;
const goneMedia = new Map();
function mediaGone(url) {
  if (goneMedia.size >= 1000) goneMedia.delete(goneMedia.keys().next().value);
  goneMedia.set(url, Date.now() + GONE_MS);
}

app.get('/api/media', async (req, res) => {
  // The 20 s limit is for the reply to start. A video may then stream for minutes, so the timer is
  // cleared once headers arrive; the download stops when the viewer closes the player instead.
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 20_000);
  res.on('close', () => { clearTimeout(timer); ac.abort(); });
  if (goneMedia.get(String(req.query.url)) > Date.now()) {
    clearTimeout(timer);
    return res.set('Cache-Control', `public, max-age=${GONE_MS / 1000}`).status(404).end();
  }
  try {
    let target = new URL(String(req.query.url || ''));
    for (let hop = 0; hop < 4; hop++) {
      if (target.protocol !== 'https:' || !allowedMedia(target)) return res.status(403).end();
      const upstream = await fetch(target, {
        redirect: 'manual',
        // The viewer's Accept is passed on so the CDN picks a format that browser can show (not HEIC for Chrome).
        headers: { 'User-Agent': 'Mozilla/5.0', ...(req.headers.accept ? { Accept: req.headers.accept } : {}), ...(req.headers.range ? { Range: req.headers.range } : {}) },
        signal: ac.signal,
      });
      if (upstream.status >= 300 && upstream.status < 400 && upstream.headers.get('location')) {
        target = new URL(upstream.headers.get('location'), target);
        continue;
      }
      if (!upstream.ok || !upstream.body) {
        if (GONE.includes(upstream.status)) {
          mediaGone(String(req.query.url));
          res.set('Cache-Control', `public, max-age=${GONE_MS / 1000}`);
        }
        return res.status(upstream.status || 502).end();
      }
      res.status(upstream.status);
      for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        const v = upstream.headers.get(h);
        if (v) res.set(h, v);
      }
      res.set('Cache-Control', 'public, max-age=3600');
      clearTimeout(timer);
      // pipeline (not pipe) so a dropped or aborted download ends this one request instead of crashing the server.
      return pipeline(Readable.fromWeb(upstream.body), res).catch(() => {});
    }
    res.status(508).end();
  } catch {
    if (!res.headersSent) res.status(400).end();
  }
});

// A request that can't be read (broken JSON, too big): a short answer, not Express's error page with the server's
// file paths in it.
app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status === 413 ? 'That is too big to send.' : status < 500 ? 'The request could not be read.' : 'Something went wrong on the server.' });
});

await loadCache();
await imports.load();
apifySettings.apply();
setYouTubeFollows(imports.follows().youtube);
// The paid sources' last results, from the backup when this machine's cache is older (or wiped).
for (const [name, saved] of Object.entries(imports.paid())) {
  const d = data[name];
  if (d && saved?.updatedAt && (!d.updatedAt || saved.updatedAt > d.updatedAt)) Object.assign(d, { payload: saved.payload, updatedAt: saved.updatedAt });
}
// Results from before the week's log existed (or newer than it, from this machine's cache) start it off.
for (const name of LOGGED) {
  const d = data[name];
  if (d.updatedAt && d.payload) imports.seedPostLog((l) => addPull(l, name, d.payload, d.updatedAt));
}
// Today's pulls from before a restart (from this machine's cache or the backup), unsaved: the next pull saves them.
for (const name of DAY_PLATFORMS) {
  const d = data[name];
  if (d.updatedAt && d.payload && myDay(d.updatedAt) === myDay(new Date().toISOString())) logDay(name, d.payload, d.updatedAt, false);
}
// Card pictures: the kept ones, then copies of any still missing while their links work (in the background).
pictures.load().then(() => {
  savedPictures();
  const days = imports.platformDays();
  keepPictures([
    ...LOGGED.map((p) => [data[p].payload?.videos, data[p].updatedAt]),
    ...Object.entries(days).flatMap(([day, rec]) => LOGGED.map((p) => [rec[p]?.videos, rec[p]?.at || `${day}T04:00:00Z`])),
  ]);
}).catch((e) => console.error('[pictures] could not load:', e.message));
// In the background: reading earlier days from GitHub shouldn't hold up startup.
moves.run().then(() => history.weekly()).catch((e) => console.error('[history] could not read the archive:', e.message));
schedule();
app.listen(config.port, () => {
  console.log(`\nMalaysia Social Pulse → http://localhost:${config.port}`);
  console.log(auth.required ? (auth.ready ? '  Sign-in on' : '  Sign-in needed but not set up: set LOGIN_USERNAME and REFRESH_PASSWORD. The site stays closed until then.') : '  Sign-in off (open on this computer)');
  for (const [k, s] of Object.entries(snapshot().providers)) console.log(`  ${k.padEnd(10)} ${s.connected ? '✓ ' + s.via : '✗ ' + s.hint}`);
  if (config.apifyToken) console.log(`\n  Apify cost estimate: ${costSummary()}`);
  console.log();
});

// Keeps the site awake on Render's free plan, which stops it after 15 minutes without a visit: the 9:00 am pulls then
// run on time, and the first visit doesn't wait 30-50 s for it to start. A visit to its own public address every
// 10 minutes counts. Render sets RENDER_EXTERNAL_URL; KEEP_AWAKE=off turns this off.
// Only during KEEP_AWAKE_HOURS (Malaysia time, default 7-1: 7 am to 1 am), so it sleeps overnight and uses about
// 560 of Render's 750 free hours a month (shared by every free service on the account) instead of all of them.
// A sleeping server can't wake itself: .github/workflows/wake.yml visits it at about 7 am, and any visit wakes it too.
export function awakeHours(spec = '7-1') {
  const m = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(spec || '');
  const [from, to] = m && +m[1] < 24 && +m[2] <= 24 ? [+m[1], +m[2] % 24] : [7, 1];
  // Malaysia has no daylight saving: always UTC+8.
  return (now = Date.now()) => {
    const h = new Date(now + 8 * 3600_000).getUTCHours();
    return from === to || (from < to ? h >= from && h < to : h >= from || h < to);
  };
}
if (process.env.RENDER_EXTERNAL_URL && process.env.KEEP_AWAKE !== 'off') {
  const awake = awakeHours(process.env.KEEP_AWAKE_HOURS);
  const ping = () => awake() && fetch(new URL('/healthz', process.env.RENDER_EXTERNAL_URL), { signal: AbortSignal.timeout(30_000) }).then((r) => r.body?.cancel()).catch(() => {});
  setInterval(ping, 10 * 60_000).unref();
  console.log(`[keep awake] visiting itself every 10 minutes, ${process.env.KEEP_AWAKE_HOURS || '7-1'} Malaysia time`);
}

// Render stops the server (a new deploy, or sleep) with SIGTERM and allows 30 seconds: finish the
// background copy to GitHub first, so a list imported just before isn't lost.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.once(sig, async () => {
    console.log(`\n${sig}: finishing the backup before stopping…`);
    await Promise.race([Promise.all([imports.flush(), pictures.flush().catch(() => {})]), new Promise((r) => setTimeout(r, 25_000))]);
    process.exit(0);
  });
}
