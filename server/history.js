import { myDay } from './providers/tiktokImport.js';
import { itemKey, MOVE_TYPES } from './trendMoves.js';

// History of the TikTok lists (hashtags, topics, songs), day by day, from the monthly archive:
// - one item's place over the last few weeks (the chart in the item pop-up);
// - the week's summary: biggest climbers and fallers, most consistent, new arrivals, dropped out.
// A day counts for a tag only if that tag was pulled that day: a tag's list stays in the saved state for days
// after its pull, and counting it again would look like a pull that didn't happen.

export const HISTORY_DAYS = 28;
export const WEEK_DAYS = 7;
const TOP = 15;
// TikTok videos kept per day for the week's top posts, and how many of the week's go to the dashboard.
const DAY_VIDEOS = 60;
const WEEK_VIDEOS = 80;
// The archive's list of days is read again at most this often (a new day appears after midnight).
const LIST_TTL_MS = 5 * 60_000;

const label = (type, it) => (type === 'songs' ? [it.title, it.author].filter(Boolean).join(' · ') : it.name || '');
export const shiftDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const today = () => myDay(new Date().toISOString());

/** One day's pulls, from that day's saved state: { type: { tag: { at, items: [[key, label, views]] } } }, in list order. */
export function digest(state, day) {
  const st = { ...(state || {}) };
  // Saves from before topics existed hold the TikTok One list under hashtags.
  if (st.hashtags && !st.topics && /user-insight/i.test(st.hashtags.pageUrl || '')) [st.topics, st.hashtags] = [st.hashtags, undefined];
  const out = {};
  for (const type of MOVE_TYPES) {
    const list = st[type];
    if (!list?.items?.length) continue;
    const tags = {};
    const seen = new Set();
    for (const it of list.items) {
      const at = it.pulledAt || list.importedAt;
      if (!at || myDay(at) !== day) continue;
      const tag = it.tag || '';
      const k = itemKey(type, it);
      if (!k || seen.has(`${tag}\0${k}`)) continue;
      seen.add(`${tag}\0${k}`);
      const g = (tags[tag] ||= { at, items: [] });
      if (at > g.at) g.at = at;
      g.items.push([k, label(type, it), it.views || it.posts || 0]);
    }
    if (Object.keys(tags).length) out[type] = tags;
  }
  // The day's most-viewed imported TikTok videos, for the week's top posts:
  // [id, url, caption, author, views, likes, comments, tag, pulledAt].
  const vids = (st.videos?.items || []).filter((v) => v?.id && myDay(v.pulledAt || st.videos.importedAt || '') === day)
    .sort((a, b) => (b.stats?.views || 0) - (a.stats?.views || 0)).slice(0, DAY_VIDEOS);
  if (vids.length) {
    out.videos = vids.map((v) => [v.id, v.url || null, String(v.caption || '').replace(/\s+/g, ' ').trim().slice(0, 160),
      v.author?.handle || v.author?.name || '', v.stats?.views || 0, v.stats?.likes || 0, v.stats?.comments || 0, v.tag || '', v.pulledAt || st.videos.importedAt]);
  }
  return out;
}

async function inPool(list, n, fn) {
  const queue = [...list];
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
}

/** `backup` is from gistBackup.js (null: only today, from the live lists). `getState` gives the live imports. */
export function createHistory(backup, getState) {
  // Archived days never change once the day is over, so each file (by its raw address) is read once.
  // Only the digest is kept: a whole day's save is megabytes.
  const digests = new Map(); // raw → Promise<digest>
  let listed = { at: 0, days: [] };
  let weeklyCache = null; // { key, at, value }
  let changes = 0;

  async function archivedDays() {
    if (!backup) return [];
    if (Date.now() - listed.at > LIST_TTL_MS) listed = { at: Date.now(), days: await backup.archived() };
    return listed.days;
  }

  /** The last `n` days, oldest first, each { day, lists } (today from the live lists). */
  async function lastDays(n) {
    const now = today();
    const from = shiftDay(now, -(n - 1));
    const archived = (await archivedDays()).filter((d) => d.day < now && d.day >= from);
    // One day at a time: each is megabytes while it's read (Render's free plan has 512 MB).
    await inPool(archived.filter((d) => !digests.has(d.raw)), 1, async (d) => {
      const p = backup.readArchived(d.raw, { keep: false }).then((saved) => digest(saved?.state, d.day));
      digests.set(d.raw, p);
      await p.catch(() => digests.delete(d.raw));
    });
    const out = [];
    for (const d of archived) {
      const lists = await digests.get(d.raw)?.catch(() => null);
      if (lists) out.push({ day: d.day, lists });
    }
    // Forget files that are no longer the newest version of a day in the window.
    const keep = new Set((listed.days || []).map((d) => d.raw));
    for (const raw of digests.keys()) if (!keep.has(raw)) digests.delete(raw);
    out.push({ day: now, lists: digest(getState(), now) });
    return out.sort((a, b) => a.day.localeCompare(b.day));
  }

  /**
   * One item's place, day by day. `kind` 'tag' looks in hashtags and topics (by name), 'sound' in songs.
   * Returns { from, to, series: [{ type, tag, points: [{ day, place (null: not on the list that day), of, views }] }] }.
   */
  async function item(kind, key, n = HISTORY_DAYS) {
    const types = kind === 'sound' ? ['songs'] : ['hashtags', 'topics'];
    const k = kind === 'sound' ? String(key) : String(key).toLowerCase().replace(/^#/, '');
    const days = await lastDays(n);
    const series = new Map();
    for (const { day, lists } of days) {
      for (const type of types) {
        for (const [tag, g] of Object.entries(lists[type] || {})) {
          const i = g.items.findIndex((x) => x[0] === k);
          const id = `${type}\0${tag}`;
          if (!series.has(id)) series.set(id, { type, tag, points: [], label: null });
          const s = series.get(id);
          s.points.push({ day, place: i < 0 ? null : i + 1, of: g.items.length, views: i < 0 ? 0 : g.items[i][2] });
          if (i >= 0) s.label = g.items[i][1];
        }
      }
    }
    // Only the lists the item was on at least once.
    const found = [...series.values()].filter((s) => s.label !== null);
    return { from: days[0]?.day, to: days.at(-1)?.day, label: found[0]?.label || null, series: found };
  }

  /** One tag's week: its first and last pull compared, and how often each item was on the list. */
  function summarize(tag, pulls) {
    const first = pulls[0];
    const last = pulls.at(-1);
    const base = { tag, pulls: pulls.length, firstDay: first.day, lastDay: last.day, size: last.items.length, up: [], down: [], arrivals: [], dropped: [], steady: [] };
    if (pulls.length < 2) return base;
    const names = new Map();
    for (const p of pulls) for (const [k, l] of p.items) names.set(k, l);
    const was = first.items.map((x) => x[0]);
    const is = last.items.map((x) => x[0]);
    const wasSet = new Set(was);
    const isSet = new Set(is);
    // Places counted among the items on both lists, as the day-on-day badges do.
    const before = new Map(was.filter((k) => isSet.has(k)).map((k, i) => [k, i]));
    let place = 0;
    const moved = [];
    is.forEach((k, i) => {
      if (!wasSet.has(k)) return base.arrivals.push({ key: k, label: names.get(k), place: i + 1 });
      const by = before.get(k) - place++;
      if (by) moved.push({ key: k, label: names.get(k), by, place: i + 1 });
    });
    base.up = moved.filter((m) => m.by > 0).sort((a, b) => b.by - a.by).slice(0, TOP);
    base.down = moved.filter((m) => m.by < 0).sort((a, b) => a.by - b.by).slice(0, TOP);
    base.arrivals = base.arrivals.slice(0, TOP);
    base.dropped = was.map((k, i) => ({ key: k, label: names.get(k), place: i + 1 })).filter((x) => !isSet.has(x.key)).slice(0, TOP);
    const seen = new Map(); // key → { count, sum of places }
    for (const p of pulls) p.items.forEach(([k], i) => { const s = seen.get(k) || { count: 0, sum: 0 }; s.count++; s.sum += i + 1; seen.set(k, s); });
    base.steady = [...seen].map(([k, s]) => ({ key: k, label: names.get(k), count: s.count, avg: Math.round((s.sum / s.count) * 10) / 10 }))
      .sort((a, b) => b.count - a.count || a.avg - b.avg).slice(0, TOP);
    return base;
  }

  /** The week's summary, per list and tag. Worked out once and kept until the next import (or 10 minutes). */
  async function weekly() {
    const key = `${today()}|${changes}`;
    if (weeklyCache?.key === key && Date.now() - weeklyCache.at < 10 * 60_000) return weeklyCache.value;
    const days = await lastDays(WEEK_DAYS);
    const lists = {};
    for (const type of MOVE_TYPES) {
      const byTag = new Map();
      for (const { day, lists: l } of days) {
        for (const [tag, g] of Object.entries(l[type] || {})) {
          if (!byTag.has(tag)) byTag.set(tag, []);
          byTag.get(tag).push({ day, ...g });
        }
      }
      lists[type] = [...byTag].map(([tag, pulls]) => summarize(tag, pulls)).sort((a, b) => b.pulls - a.pulls || a.tag.localeCompare(b.tag));
    }
    // TikTok's top posts: each video once, with its biggest numbers and the days it was on the lists.
    const vids = new Map();
    for (const { day, lists: l } of days) {
      for (const [id, url, caption, author, views, likes, comments, tag, at] of l.videos || []) {
        const v = vids.get(id) || { platform: 'tiktok', id, url, caption, author, handle: author, views: 0, likes: 0, comments: 0, source: tag, first: at, last: at, seen: 0, video: true };
        Object.assign(v, { views: Math.max(v.views, views), likes: Math.max(v.likes, likes), comments: Math.max(v.comments, comments) });
        if (at < v.first) v.first = at;
        if (at > v.last) { v.last = at; v.source = tag || v.source; }
        v.seen++;
        vids.set(id, v);
      }
    }
    const byViews = [...vids.values()].sort((a, b) => b.views - a.views).slice(0, WEEK_VIDEOS);
    const byReach = [...vids.values()].sort((a, b) => b.likes + b.comments - (a.likes + a.comments)).slice(0, WEEK_VIDEOS);
    const tiktok = [...new Map([...byViews, ...byReach].map((v) => [v.id, v])).values()];
    const value = { from: shiftDay(today(), -(WEEK_DAYS - 1)), to: today(), archive: !!backup, daysRead: days.length, lists, posts: { tiktok } };
    weeklyCache = { key, at: Date.now(), value };
    return value;
  }

  return {
    item,
    weekly,
    /** After an import or a tag change: the week is worked out again on the next request. */
    changed: () => { changes++; },
  };
}
