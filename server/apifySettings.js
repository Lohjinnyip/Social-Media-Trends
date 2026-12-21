// The ⚙ Apify settings panel: hashtags, accounts, search words, post counts, pull days and time, and which
// platforms Apify pulls. The env (.env / Render's Environment) gives the starting values; the dashboard saves
// only what was changed there, and those changes are written into `config`, so the next pull uses them.
// The Apify token itself is never part of this: it stays in the env.
import { config } from './config.js';
import { estimateCost } from './cost.js';

const PLATFORMS = ['tiktok', 'instagram', 'facebook'];
const MAX_LIST = 10; // hashtags, accounts or search words in one list
const MAX_TEXT = 200; // characters in one of them

// Each setting: where it lives in `config`, and what it may hold. `max` caps a count, so a typo can't run up a bill.
export const FIELDS = {
  sources: { kind: 'sources' },
  days: { kind: 'days' },
  time: { kind: 'time' },
  'tiktok.searchQueries': { kind: 'list' },
  'tiktok.hashtags': { kind: 'list', tag: true },
  'tiktok.resultsPerQuery': { kind: 'count', max: 30 },
  'tiktok.trendsEnabled': { kind: 'bool' },
  'instagram.hashtags': { kind: 'list', tag: true },
  'instagram.hashtagPosts': { kind: 'count', max: 50 },
  'instagram.pages': { kind: 'list' },
  'instagram.pagePosts': { kind: 'count', max: 50 },
  'instagram.fillVideos': { kind: 'bool' },
  'facebook.pages': { kind: 'list' },
  'facebook.pagePosts': { kind: 'count', max: 50 },
  'facebook.hashtags': { kind: 'list', tag: true },
  'facebook.hashtagPosts': { kind: 'count', max: 50 },
};

// Reading and writing a setting in `config`, in the plain form the dashboard sends and stores.
const pad = (n) => String(n).padStart(2, '0');
function read(key) {
  if (key === 'sources') return [...config.apifySources];
  if (key === 'days') return config.refresh.socialDays ? [...config.refresh.socialDays].sort() : [];
  if (key === 'time') return `${pad(config.refresh.socialTime[0])}:${pad(config.refresh.socialTime[1])}`;
  const [group, name] = key.split('.');
  const v = config[group][name];
  return Array.isArray(v) ? [...v] : v;
}
function write(key, v) {
  if (key === 'sources') config.apifySources = [...v];
  // No days ticked: the social pulls go back to every SOCIAL_REFRESH_MINUTES.
  else if (key === 'days') config.refresh.socialDays = v.length ? new Set(v) : null;
  else if (key === 'time') config.refresh.socialTime = v.split(':').map(Number);
  else {
    const [group, name] = key.split('.');
    config[group][name] = Array.isArray(v) ? [...v] : v;
  }
}

/** The values as they are now. */
const current = () => Object.fromEntries(Object.keys(FIELDS).map((k) => [k, read(k)]));
// The env's values, taken once at startup before any saved change is applied.
const DEFAULTS = current();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** One setting from the dashboard, checked and tidied. Throws a message for the person when it can't be used. */
function clean(key, v) {
  const f = FIELDS[key];
  switch (f.kind) {
    case 'sources':
      if (!Array.isArray(v)) throw new Error('Platforms: expected a list.');
      return PLATFORMS.filter((p) => v.includes(p));
    case 'days':
      if (!Array.isArray(v)) throw new Error('Pull days: expected a list.');
      return [...new Set(v.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
    case 'time': {
      const m = String(v || '').trim().match(/^(\d{1,2}):(\d{2})$/);
      if (!m || +m[1] > 23 || +m[2] > 59) throw new Error('Pull time: use HH:MM, e.g. 09:00.');
      return `${pad(+m[1])}:${m[2]}`;
    }
    case 'list': {
      const items = (Array.isArray(v) ? v : String(v ?? '').split(/[,\n]/))
        .map((s) => String(s).trim().slice(0, MAX_TEXT))
        .map((s) => (f.tag ? s.replace(/^#+/, '').replace(/\s+/g, '') : s))
        .filter(Boolean);
      const unique = [...new Set(items)];
      if (unique.length > MAX_LIST) throw new Error(`${label(key)}: at most ${MAX_LIST}.`);
      return unique;
    }
    case 'count': {
      const n = Math.round(Number(v));
      if (!Number.isFinite(n) || n < 1) throw new Error(`${label(key)}: enter a number from 1 to ${f.max}.`);
      return Math.min(n, f.max);
    }
    case 'bool':
      return v === true || v === 'true';
  }
}
const label = (key) => ({
  'tiktok.searchQueries': 'TikTok search words', 'tiktok.hashtags': 'TikTok hashtags', 'tiktok.resultsPerQuery': 'TikTok videos per search',
  'instagram.hashtags': 'Instagram hashtags', 'instagram.hashtagPosts': 'Instagram hashtag posts', 'instagram.pages': 'Instagram accounts',
  'instagram.pagePosts': 'Instagram account posts', 'facebook.pages': 'Facebook pages', 'facebook.pagePosts': 'Facebook page posts',
  'facebook.hashtags': 'Facebook hashtags', 'facebook.hashtagPosts': 'Facebook hashtag posts',
})[key] || key;

/** The dashboard's values made into a full set: what it left out stays as it is now. */
function full(values) {
  const out = current();
  for (const key of Object.keys(FIELDS)) if (values && key in values) out[key] = clean(key, values[key]);
  return out;
}

/** Runs fn with these values in `config`, then puts the old ones back. fn must not wait on anything. */
function withValues(values, fn) {
  const before = current();
  for (const [k, v] of Object.entries(values)) write(k, v);
  try { return fn(); } finally { for (const [k, v] of Object.entries(before)) write(k, v); }
}

/** Posts paid for in one pull of each platform, its price, and the month's estimate (Free-plan prices). */
export function estimate(values) {
  return withValues(values ? full(values) : current(), () => {
    const e = estimateCost('free');
    const platforms = Object.fromEntries(PLATFORMS.map((p) => [p, {
      on: config.apifySources.includes(p),
      posts: e.posts[p],
      perPull: e.perRun[p] + (p === 'tiktok' ? e.perRun.tiktokTrends : 0),
    }]));
    return { platforms, pullsPerMonth: Math.round(e.runsPerDay.instagram * 30), perMonth: e.perMonth, apify: !!config.apifyToken };
  });
}

export function createApifySettings(store) {
  return {
    /** Puts the saved changes into `config` (at startup, after the store has loaded). */
    apply() {
      const saved = store.apifySettings()?.values || {};
      for (const key of Object.keys(FIELDS)) {
        let v = DEFAULTS[key];
        if (key in saved) {
          try { v = clean(key, saved[key]); } catch (e) { console.error('[apify settings] skipped a saved value:', e.message); }
        }
        write(key, v);
      }
    },
    /** For the panel: the values now, the env's values, which ones the dashboard changed, and the limits. */
    view() {
      const saved = store.apifySettings();
      return {
        values: current(),
        defaults: DEFAULTS,
        changed: Object.keys(saved?.values || {}),
        savedAt: saved?.savedAt || null,
        limits: Object.fromEntries(Object.entries(FIELDS).filter(([, f]) => f.max).map(([k, f]) => [k, f.max])),
        maxList: MAX_LIST,
      };
    },
    /** Saves the panel's values: only those that differ from the env are kept. */
    async save(values) {
      const next = full(values);
      const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => !same(v, DEFAULTS[k])));
      await store.setApifySettings({ values: changed, savedAt: new Date().toISOString() });
      this.apply();
    },
    /** Back to the env's values. */
    async reset() {
      await store.setApifySettings({ values: {}, savedAt: new Date().toISOString() });
      this.apply();
    },
  };
}
