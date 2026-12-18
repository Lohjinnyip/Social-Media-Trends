// The Backup page: what the TikTok import backup (a private GitHub Gist) holds, as tables.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = new Intl.NumberFormat('en');
const n = (v) => (v ? num.format(v) : '');
// Only plain web links; anything else is shown as text.
const safeUrl = (u) => (/^https:\/\//i.test(u || '') ? u : '');
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-MY', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const MEDIA_HOSTS = ['tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'ibyteimg.com', 'muscdn.com', 'tiktokv.com', 'byteoversea.com'];
function media(url) {
  try {
    const h = new URL(url).hostname;
    return MEDIA_HOSTS.some((d) => h === d || h.endsWith('.' + d)) ? `/api/media?url=${encodeURIComponent(url)}` : safeUrl(url);
  } catch { return ''; }
}
const link = (url, text, cls = '') => (safeUrl(url) ? `<a ${cls ? `class="${cls}" ` : ''}href="${esc(url)}" target="_blank" rel="noopener">${text}</a>` : text);
const img = (url) => (media(url) ? `<img class="thumb" src="${esc(media(url))}" referrerpolicy="no-referrer" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'), { className: 'ph' }))">` : '<span class="ph"></span>');
const tag = (name) => `https://www.tiktok.com/tag/${encodeURIComponent(name)}`;

const LISTS = {
  videos: {
    label: 'Videos',
    head: ['#', '', 'Creator', 'Caption', 'Views', 'Likes', 'Comments', 'Shares', ''],
    numeric: [4, 5, 6, 7],
    row: (v) => [v.rank, img(v.thumbnail || v.thumbnailFallback),
      v.author?.handle ? link(`https://www.tiktok.com/@${encodeURIComponent(v.author.handle)}`, '@' + esc(v.author.handle)) : esc(v.author?.name || ''),
      `<span title="${esc(v.caption)}">${esc(v.caption)}</span>`,
      n(v.stats?.views), n(v.stats?.likes), n(v.stats?.comments), n(v.stats?.shares), link(v.url, 'Open ↗', 'open')],
  },
  topics: {
    label: 'Trending topics',
    head: ['#', 'Topic', 'Views', 'Category'],
    numeric: [2],
    row: (h) => [h.rank, link(tag(h.name), '#' + esc(h.name)), n(h.views), esc(h.category || '')],
  },
  hashtags: {
    label: 'Hashtags',
    head: ['#', 'Hashtag', 'Posts', 'Views', 'Category'],
    numeric: [2, 3],
    row: (h) => [h.rank, link(tag(h.name), '#' + esc(h.name)), n(h.posts), n(h.views), esc(h.category || '')],
  },
  songs: {
    label: 'Songs',
    head: ['#', '', 'Song', 'Artist', ''],
    numeric: [],
    row: (s) => [s.rank, img(s.cover), esc(s.title), esc(s.author || ''), link(s.url, 'Open ↗', 'open')],
  },
  creators: {
    label: 'Creators',
    head: ['#', '', 'Creator', 'Followers', 'Likes'],
    numeric: [3, 4],
    row: (c) => [c.rank, img(c.avatar), link(c.url, esc(c.name) + (c.handle ? ` <span class="note">@${esc(c.handle)}</span>` : '')), n(c.followers), n(c.likes)],
  },
};

let data = null;
let current = null;

const clock = (iso) => new Date(iso).toLocaleTimeString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', hour: 'numeric', minute: '2-digit' });
// A name for each pull of a stacked list: the filters that differ between that day's pulls (e.g. "Anime", "Travel"),
// else its time. Pulls from bookmarks older than version 4 have no filters.
function pullNames(pulls) {
  const differs = (f) => !pulls.every((p) => (p.filters || []).includes(f));
  return new Map(pulls.map((p, i) => [p.at, (p.tag && `🏷 ${p.tag}`) || (p.filters || []).filter(differs).slice(0, 2).join(' · ') || `Pull ${i + 1} · ${clock(p.at)}`]));
}

const MY = 'Asia/Kuala_Lumpur';
const dayOf = (d) => d.toLocaleDateString('en-CA', { timeZone: MY });
// "Today · 17 Dec 2026", "Yesterday · 16 Dec 2026", "Tue, 15 Dec 2026".
const niceDay = (day) => new Date(`${day}T12:00:00+08:00`).toLocaleDateString('en-MY', { timeZone: MY, day: 'numeric', month: 'short', year: 'numeric' });
function dayLabel(day) {
  const date = new Date(`${day}T12:00:00+08:00`);
  const nice = niceDay(day);
  if (day === dayOf(new Date())) return `Today · ${nice}`;
  if (day === dayOf(new Date(Date.now() - 864e5))) return `Yesterday · ${nice}`;
  return date.toLocaleDateString('en-MY', { timeZone: MY, weekday: 'short' }) + ', ' + nice;
}

function showList(type, pull = '') {
  if (type !== current) pull = '';
  current = type;
  const list = data.lists[type];
  const def = LISTS[type];
  // Several pulls of this list on the same day were stacked: one button per pull, and a "From" column.
  const pulls = list.pulls || [];
  const multi = pulls.length > 1;
  const names = pullNames(pulls);
  $('#pulls').hidden = !multi;
  $('#pulls').innerHTML = multi
    ? `<span class="note">Pulls:</span><button type="button" data-pull="" class="${pull ? '' : 'on'}">All <small>${list.items.length}</small></button>` +
      pulls.map((p) => `<button type="button" data-pull="${esc(p.at)}" class="${pull === p.at ? 'on' : ''}" title="Pulled ${esc(when(p.at))}">${esc(names.get(p.at))} <small>${list.items.filter((it) => it.pulledAt === p.at).length}</small></button>`).join('')
    : '';
  const items = pull ? list.items.filter((it) => it.pulledAt === pull) : list.items;
  const head = multi ? [...def.head, 'From'] : def.head;
  const row = (it) => (multi ? [...def.row(it), `<span class="note">${esc(names.get(it.pulledAt) || '')}${it.listRank ? ` #${it.listRank}` : ''}</span>`] : def.row(it));
  $('#tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.type === type));
  const removed = list.items.filter((it) => it.removed).length;
  $('#meta').textContent = [`${list.items.length} ${def.label.toLowerCase()}`, removed && `${removed} removed from the dashboard (faded, still saved)`, multi && `stacked from ${pulls.length} pulls`, list.region, list.period && `last ${list.period} days`, list.importedAt && `imported ${when(list.importedAt)}`].filter(Boolean).join(' · ');
  const cls = (i) => (i === 0 ? 'rk' : def.numeric.includes(i) ? 'n' : type === 'videos' && i === 3 ? 'cap' : '');
  $('#table').innerHTML = `<table><thead><tr>${head.map((h, i) => `<th class="${def.numeric.includes(i) ? 'n' : ''}">${esc(h)}</th>`).join('')}</tr></thead><tbody>${
    items.map((it, idx) => `<tr${it.removed ? ' class="removed" title="Removed from the dashboard. Still saved here."' : ''}>${row({ ...it, rank: it.rank ?? idx + 1 }).map((c, i) => `<td class="${cls(i)}">${c ?? ''}</td>`).join('')}</tr>`).join('')
  }</tbody></table>`;
}

async function load(day = '') {
  $('#table').style.opacity = '.4';
  try {
    data = await fetch(`/api/import/backup${day ? `?day=${encodeURIComponent(day)}` : ''}`).then((r) => r.json());
    $('#table').style.opacity = '';
  } catch {
    $('#table').style.opacity = '';
    $('#title').textContent = 'Could not reach the dashboard';
    $('#title').className = 'err-title';
    return;
  }
  const types = Object.keys(LISTS).filter((t) => data.lists?.[t]);
  const fromGist = data.source === 'gist';
  // One entry per day with a save; the newest is the latest data.
  const days = data.days || [];
  $('#pickWrap').hidden = days.length < 1;
  // Grouped by month, newest first, as the monthly archive keeps them.
  const months = [];
  for (const [i, d] of days.entries()) {
    const m = d.day.slice(0, 7);
    if (months.at(-1)?.m !== m) months.push({ m, opts: [] });
    months.at(-1).opts.push(`<option value="${esc(d.day)}">${esc(dayLabel(d.day))}${i === 0 ? ' (latest)' : ''}</option>`);
  }
  const monthName = (m) => new Date(`${m}-15T12:00:00+08:00`).toLocaleDateString('en-MY', { timeZone: MY, month: 'long', year: 'numeric' });
  $('#day').innerHTML = months.map(({ m, opts }) => `<optgroup label="${esc(monthName(m))}">${opts.join('')}</optgroup>`).join('');
  if (data.day) $('#day').value = data.day;
  const past = fromGist && days.length && data.day !== days[0].day;
  $('#title').textContent = past ? `📅 ${dayLabel(data.day)}` : fromGist ? '✓ Your imports are backed up' : data.error ? '⚠ Could not read the backup' : data.status === 'off' ? 'No backup set up' : 'No backup saved yet';
  $('#title').className = past ? '' : fromGist ? 'ok-title' : data.error ? 'err-title' : '';
  $('#msg').textContent = past
    ? `Showing your data as it was at the end of ${niceDay(data.day)} (last saved ${when(data.savedAt)}). Each list shows when it was imported. Pick the newest date to see the latest.`
    : fromGist
    ? `Saved in your private GitHub Gist, last saved ${when(data.savedAt)}. Every click of "Send to Social Pulse" updates it, and the dashboard reloads it after a restart. Use "Pulled on" to see an earlier day: each day is also kept in a monthly archive, so old days don't run out.` +
      (data.archive === 'failed' ? ' ⚠ The last save to the monthly archive failed; it is retried on the next import.' : '')
    : data.error
      ? `${data.error} Showing what this dashboard has instead.`
      : data.status === 'off'
        ? 'GITHUB_TOKEN is not set, so imports are only kept on this server. Showing what it has.'
        : data.note || '';
  if (!types.length) {
    $('#listsPanel').hidden = false;
    $('#tabs').innerHTML = '';
    $('#meta').textContent = '';
    $('#download').disabled = true;
    $('#table').innerHTML = '<div class="empty">Nothing imported yet. Use the "Send to Social Pulse" bookmark on a TikTok trends page.</div>';
    return;
  }
  $('#tabs').innerHTML = types.map((t) => `<button type="button" data-type="${t}">${esc(LISTS[t].label)} <small>${data.lists[t].items.length}</small></button>`).join('');
  $('#listsPanel').hidden = false;
  $('#download').disabled = false;
  showList(types.includes(current) ? current : types[0]);
}

$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-type]');
  if (b) showList(b.dataset.type);
});
$('#pulls').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-pull]');
  if (b) showList(current, b.dataset.pull);
});
$('#day').addEventListener('change', (e) => load(e.target.value));
$('#download').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(data.lists, null, 2)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `tiktok-import-${data.day || dayOf(new Date())}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

load();
