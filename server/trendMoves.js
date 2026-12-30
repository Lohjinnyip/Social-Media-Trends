import { myDay } from './providers/tiktokImport.js';

// How the TikTok lists moved since the previous pull: each item is "new" or moved up/down N places,
// compared within its own tag (e.g. "Games") with that tag's last pull on an earlier day, from the monthly archive.
export const MOVE_TYPES = ['hashtags', 'topics', 'songs'];
// Compare with a pull at most this many days older.
const LOOKBACK_DAYS = 8;

const norm = (x) => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** The same item on two days: hashtags and topics by name, songs by TikTok id (else title + artist). */
export const itemKey = (type, it) => (type === 'songs'
  ? (it.id ? `id:${it.id}` : `${norm(it.title)}|${norm(it.author)}`)
  : String(it.name || '').toLowerCase());
const tagOfItem = (it) => it.tag || '';
const dayGap = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

/** One list's items by tag, in list order (the order the dashboard shows). */
function byTag(items) {
  const out = new Map();
  for (const it of items) {
    const t = tagOfItem(it);
    if (!out.has(t)) out.set(t, []);
    out.get(t).push(it);
  }
  return out;
}

/**
 * `backup` is from gistBackup.js (null: no archive, so no movement). `onChange` runs after new results.
 * Results: { items: { type: { tag: { key: 'new' | places moved (+ up, - down) } } },
 *            groups: { type: { tag: { since, new, up, down, dropped, droppedTop } } } }
 */
export function createTrendMoves(backup, getState, onChange) {
  let result = { items: {}, groups: {}, dropped: {} };
  // Archived days cut down to what's compared (a whole day is megabytes): raw → Promise<{ type: { importedAt, items } }>.
  const slim = new Map();
  const SLIM_DAYS = 10;
  function readSlim(raw) {
    if (!slim.has(raw)) {
      const p = backup.readArchived(raw, { keep: false }).then((saved) => {
        const out = {};
        for (const type of MOVE_TYPES) {
          const l = saved?.state?.[type];
          if (!l?.items?.length) continue;
          out[type] = { importedAt: l.importedAt, items: l.items.map((it) => ({ name: it.name, title: it.title, author: it.author, id: it.id, tag: it.tag, pulledAt: it.pulledAt })) };
        }
        return out;
      });
      slim.set(raw, p);
      p.catch(() => slim.delete(raw));
      if (slim.size > SLIM_DAYS) slim.delete(slim.keys().next().value);
    }
    return slim.get(raw);
  }
  let timer = null;
  let running = null;
  let again = false;

  async function compute() {
    const state = getState();
    // Newest first; listed again each time, so yesterday's file is always there after midnight.
    const days = await backup.archived();
    const out = { items: {}, groups: {}, dropped: {} };
    for (const type of MOVE_TYPES) {
      for (const [tag, list] of byTag(state[type]?.items || [])) {
        const firstAt = list.map((it) => it.pulledAt).filter(Boolean).sort()[0] || state[type].importedAt;
        if (!firstAt) continue;
        const day = myDay(firstAt);
        let base = null;
        let since = null;
        // The newest earlier day whose saved list has this tag's items from an earlier pull.
        for (const d of days) {
          if (d.day >= day) continue;
          if (dayGap(d.day, day) > LOOKBACK_DAYS) break;
          const prevList = (await readSlim(d.raw))?.[type];
          const prev = (prevList?.items || []).filter((it) => tagOfItem(it) === tag && (it.pulledAt || prevList.importedAt || '') < firstAt);
          if (!prev.length) continue;
          base = prev;
          since = prev.map((it) => it.pulledAt || prevList.importedAt).filter(Boolean).sort().pop() || `${d.day}T12:00:00+08:00`;
          break;
        }
        if (!base) continue;
        // Places are counted among the items on both lists, so an item only "rises" by passing others,
        // not because items above it dropped off (or "falls" because new ones came in above it).
        const order = (items) => [...new Set(items.map((it) => itemKey(type, it)))];
        const was = order(base);
        const is = order(list);
        const wasSet = new Set(was);
        const isSet = new Set(is);
        const before = new Map(was.filter((k) => isSet.has(k)).map((k, i) => [k, i]));
        const moves = {};
        let fresh = 0, up = 0, down = 0;
        let place = 0;
        for (const k of is) {
          if (!wasSet.has(k)) { moves[k] = 'new'; fresh++; continue; }
          const m = before.get(k) - place++;
          if (m) moves[k] = m;
          if (m > 0) up++;
          else if (m < 0) down++;
        }
        const dropped = base.filter((it) => !isSet.has(itemKey(type, it)));
        (out.items[type] ||= {})[tag] = moves;
        (out.dropped[type] ||= {})[tag] = new Set(dropped.map((it) => itemKey(type, it)));
        (out.groups[type] ||= {})[tag] = { since, new: fresh, up, down, dropped: dropped.length, droppedTop: dropped.slice(0, 20).map((it) => it.name || it.title) };
      }
    }
    return out;
  }

  async function run() {
    if (running) { again = true; return running; }
    running = (async () => {
      try {
        result = await compute();
        onChange?.();
      } catch (e) {
        console.error('[trend moves] could not compare with the archive:', e.message);
      }
    })();
    await running;
    running = null;
    if (again) { again = false; return run(); }
  }

  return {
    /** Works the movement out again soon (after an import), without holding up the import. */
    refresh() {
      if (!backup) return;
      clearTimeout(timer);
      timer = setTimeout(run, 1500);
    },
    run: () => (backup ? run() : Promise.resolve()),
    /** One item's movement: 'new', places moved, or undefined (no change, or nothing to compare with). */
    of: (type, it) => result.items[type]?.[tagOfItem(it)]?.[itemKey(type, it)],
    groups: () => result.groups,
    /** The tags of a list whose newest pull no longer has this item (it was on the pull before). */
    droppedFrom: (type, key) => Object.entries(result.dropped[type] || {}).filter(([, keys]) => keys.has(key)).map(([tag]) => tag),
  };
}
