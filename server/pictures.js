// Small copies of Instagram's and Facebook's card pictures. Their CDN links expire about 4 days after a pull, but the
// dashboard shows posts for longer: stacked under later pulls (up to a week, dayLog.js), in the 📦 Backup tab, and
// saved videos for as long as they're saved. So each picture is shrunk to card size (360 px wide JPEG, about 15 KB)
// when its post is pulled, and kept:
// - in memory, served from /api/pic/<id> (the card's `pic`; its CDN link stays as the fallback);
// - on disk, beside the cache (data/pictures/);
// - in a private gist of its own, "Social Pulse: card pictures", because Render's disk is wiped on every deploy.
// One file per pull day (2026-12-22.json: { id: base64 }) for the newest KEEP_DAYS days, plus saved.json for
// saved videos. Needs the sharp package; without it nothing is kept and cards use the CDN links as before.
import { mkdir, readFile, writeFile, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';

const KEEP_DAYS = 8;
const WIDTH = 360;
const QUALITY = 65;
// Writes wait for a quiet moment, so one pull's pictures go to GitHub as one gist update.
const SAVE_QUIET_MS = 20_000;
const RETRY_MS = 10 * 60_000;
// A picture that couldn't be fetched (its link expired) isn't asked for again for this long.
const FAILED_MS = 6 * 3600_000;
export const PIC_ID = /^(ig|fb)_[A-Za-z0-9_.-]{1,100}$/;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;
const SAVED_FILE = 'saved.json';

let sharp = null;
try {
  sharp = (await import('sharp')).default;
  // Render's free plan has 512 MB: no cache of decoded pictures, and one picture worked on at a time.
  sharp.cache(false);
  sharp.concurrency(1);
} catch (e) {
  console.error('[pictures] the sharp package could not load, so card pictures are not kept:', e.message);
}

async function inPool(list, n, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (next < list.length) await fn(list[next++]);
  }));
}

const decode = (text) => {
  const out = new Map();
  try {
    for (const [id, b64] of Object.entries(JSON.parse(text || '{}'))) {
      if (PIC_ID.test(id) && typeof b64 === 'string') out.set(id, Buffer.from(b64, 'base64'));
    }
  } catch {}
  return out;
};
const encode = (map) => (map?.size ? JSON.stringify(Object.fromEntries([...map].map(([id, buf]) => [id, buf.toString('base64')]))) : null);

/**
 * dir: the folder on disk. gist: gistBackup's `pictures` ({ load, save }), or null. fetchImage(url): the picture's
 * bytes, or null (it checks the address). myDay(iso): the Malaysian day of a time.
 */
export function createPictures({ dir, gist, fetchImage, myDay }) {
  const days = new Map(); // day → Map(id → Buffer)
  const saved = new Map(); // id → Buffer
  const index = new Map(); // id → Buffer, from both
  let savedIds = new Set();
  const dirty = new Set(); // file names to write, or to remove when their content is gone
  const busy = new Set(); // ids being fetched
  const failed = new Map(); // id → when it couldn't be fetched
  let timer = null;
  let lastError = null;

  const reindex = () => {
    index.clear();
    for (const m of days.values()) for (const [id, buf] of m) index.set(id, buf);
    for (const [id, buf] of saved) index.set(id, buf);
  };
  const content = (name) => (name === SAVED_FILE ? encode(saved) : encode(days.get(name.match(DAY_FILE)?.[1])));

  /** Only the newest KEEP_DAYS days stay (saved videos' copies are in saved.json). */
  function prune() {
    for (const day of [...days.keys()].sort().slice(0, -KEEP_DAYS)) {
      // A saved video's picture moves to saved.json instead of going with its day.
      for (const [id, buf] of days.get(day)) {
        if (savedIds.has(id) && !saved.has(id)) {
          saved.set(id, buf);
          dirty.add(SAVED_FILE);
        }
      }
      days.delete(day);
      dirty.add(`${day}.json`);
    }
    reindex();
  }

  function schedule(ms = SAVE_QUIET_MS) {
    clearTimeout(timer);
    timer = setTimeout(() => flush().catch((e) => console.error('[pictures] could not save:', e.message)), ms);
  }
  async function flush() {
    timer = null;
    if (!dirty.size) return;
    const names = [...dirty];
    dirty.clear();
    const files = Object.fromEntries(names.map((n) => [n, content(n)]));
    await mkdir(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      await (text == null ? unlink(path.join(dir, name)).catch(() => {}) : writeFile(path.join(dir, name), text));
    }
    if (!gist) return;
    try {
      await gist.save(files);
      lastError = null;
    } catch (e) {
      // Tried again later, with whatever changed meanwhile.
      for (const n of names) dirty.add(n);
      lastError = e.message;
      console.error('[pictures] could not copy to GitHub:', e.message);
      schedule(e.retryAt ? Math.max(e.retryAt - Date.now(), 1000) : RETRY_MS);
    }
  }

  async function shrink(v) {
    for (const url of [v.thumbnail, v.thumbnailFallback]) {
      if (typeof url !== 'string' || !url.startsWith('https://')) continue;
      try {
        const raw = await fetchImage(url);
        if (!raw?.length) continue;
        return await sharp(raw).rotate().resize({ width: WIDTH, height: WIDTH * 2, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: QUALITY, mozjpeg: true }).toBuffer();
      } catch {}
    }
    return null;
  }

  return {
    get enabled() { return !!sharp; },
    /** How many pictures are kept, and why the last copy to GitHub failed (null if it didn't). */
    status: () => ({ kept: index.size, days: days.size, saved: saved.size, error: lastError }),
    has: (id) => index.has(id),
    get: (id) => index.get(id),

    /** Reads the pictures kept on disk, or from the gist when the disk has none (Render's disk after a deploy). */
    async load() {
      if (!sharp) return;
      let files = {};
      const names = await readdir(dir).catch(() => []);
      for (const n of names) if (DAY_FILE.test(n) || n === SAVED_FILE) files[n] = await readFile(path.join(dir, n), 'utf8').catch(() => '');
      let fromGist = false;
      if (!Object.keys(files).length && gist) {
        try {
          files = await gist.load();
          fromGist = true;
        } catch (e) {
          lastError = e.message;
          console.error('[pictures] could not read the pictures from GitHub:', e.message);
        }
      }
      for (const [name, text] of Object.entries(files)) {
        if (name === SAVED_FILE) for (const [id, buf] of decode(text)) saved.set(id, buf);
        else if (DAY_FILE.test(name)) days.set(name.match(DAY_FILE)[1], decode(text));
      }
      prune();
      if (fromGist && Object.keys(files).length) {
        await mkdir(dir, { recursive: true });
        for (const [name, text] of Object.entries(files)) if (DAY_FILE.test(name) || name === SAVED_FILE) await writeFile(path.join(dir, name), text).catch(() => {});
      }
      if (index.size) console.log(`[pictures] ${index.size} card pictures kept (${days.size} days, ${saved.size} saved)`);
    },

    /**
     * Keeps a copy of each video's picture that isn't kept yet, under the day it was pulled (`at`).
     * Returns how many were added.
     */
    async add(videos, at = new Date().toISOString()) {
      if (!sharp) return 0;
      const day = myDay(at);
      const now = Date.now();
      const todo = (videos || []).filter((v) => PIC_ID.test(v?.id || '') && !index.has(v.id) && !busy.has(v.id)
        && !(failed.get(v.id) > now - FAILED_MS) && (v.thumbnail || v.thumbnailFallback));
      let added = 0;
      await inPool(todo, 4, async (v) => {
        busy.add(v.id);
        try {
          const buf = await shrink(v);
          if (!buf) {
            if (failed.size >= 5000) failed.delete(failed.keys().next().value);
            failed.set(v.id, Date.now());
            return;
          }
          if (index.has(v.id)) return;
          if (!days.has(day)) days.set(day, new Map());
          days.get(day).set(v.id, buf);
          dirty.add(`${day}.json`);
          if (savedIds.has(v.id)) {
            saved.set(v.id, buf);
            dirty.add(SAVED_FILE);
          }
          index.set(v.id, buf);
          added++;
        } finally {
          busy.delete(v.id);
        }
      });
      if (added) {
        prune();
        schedule();
      }
      return added;
    },

    /** The saved videos' ids: their pictures move into saved.json (kept while saved); unsaved ones leave it. */
    setSaved(ids) {
      savedIds = new Set([...ids].filter((id) => PIC_ID.test(id)));
      let changed = false;
      for (const id of savedIds) {
        if (!saved.has(id) && index.has(id)) {
          saved.set(id, index.get(id));
          changed = true;
        }
      }
      for (const id of [...saved.keys()]) {
        if (!savedIds.has(id)) {
          saved.delete(id);
          changed = true;
        }
      }
      if (changed) {
        dirty.add(SAVED_FILE);
        reindex();
        schedule();
      }
    },

    /** Writes what's waiting now (for tests and a clean stop). */
    flush,
  };
}
