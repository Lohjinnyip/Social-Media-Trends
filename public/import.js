const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const fmt = (n) => (n ? compact.format(n) : '');
const MEDIA_HOSTS = ['tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'ibyteimg.com', 'muscdn.com', 'tiktokv.com', 'byteoversea.com'];
function media(url) {
  try {
    const h = new URL(url).hostname;
    return MEDIA_HOSTS.some((d) => h === d || h.endsWith('.' + d)) ? `/api/media?url=${encodeURIComponent(url)}` : url;
  } catch { return ''; }
}
const NAMES = { hashtags: 'hashtags', topics: 'trending topics', songs: 'songs', creators: 'creators', videos: 'videos' };

let payload = null;
// Remembered in this browser after it works once, so daily imports don't ask again.
const PW_KEY = 'socialPulseImportPassword';
let password = localStorage.getItem(PW_KEY) || '';

function readHash() {
  if (location.hash.length < 2 || location.hash === '#reading') return null;
  try {
    const p = JSON.parse(decodeURIComponent(location.hash.slice(1)));
    // Drop the data from the address bar so reloading or sharing the link doesn't carry it.
    history.replaceState(null, '', location.pathname);
    return p;
  } catch {
    return null;
  }
}

function show(title, text, ok) {
  $('#result h2').textContent = title;
  $('#result h2').className = ok ? 'ok-title' : ok === false ? 'err-title' : '';
  $('#msg').textContent = text;
}

function row(type, it) {
  const img = media(it.cover || it.avatar || it.thumbnail);
  const [t, s, m] = {
    hashtags: [`#${it.name}`, it.isNew ? 'New this week' : '', [fmt(it.posts) && `${fmt(it.posts)} posts`, fmt(it.views) && `${fmt(it.views)} views`].filter(Boolean).join(' · ')],
    get topics() { return this.hashtags; },
    songs: [it.title, it.author || '', it.commercial ? 'OK for business use' : ''],
    creators: [it.name, it.handle ? `@${it.handle}` : '', [fmt(it.followers) && `${fmt(it.followers)} followers`, fmt(it.likes) && `${fmt(it.likes)} likes`].filter(Boolean).join(' · ')],
    videos: [it.author?.name || it.caption || '(no caption)', it.author?.name ? it.caption : it.author?.handle ? `@${it.author.handle}` : '', fmt(it.stats?.views) ? `${fmt(it.stats.views)} views` : ''],
  }[type];
  return `<li><span class="n">${it.rank}</span>${img ? `<img src="${esc(img)}" referrerpolicy="no-referrer" alt="" onerror="this.replaceWith(Object.assign(document.createElement('span'), { className: 'ph' }))">` : '<span class="ph"></span>'}
    <div style="min-width:0"><div class="t">${esc(t)}</div>${s ? `<div class="s">${esc(s)}</div>` : ''}</div><span class="m">${esc(m)}</span></li>`;
}

async function send(type) {
  show('Importing…', 'Saving the list to your dashboard.');
  $('#tagRow').hidden = true;
  let res;
  for (;;) {
    res = await fetch('/api/import/tiktok', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payload, type, password }),
    }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) })).catch(() => null);
    if (res?.status !== 401) break;
    const wrong = !!password;
    localStorage.removeItem(PW_KEY);
    const entered = prompt(`${wrong ? 'Wrong password. ' : ''}Enter the dashboard's refresh password to import:`);
    if (!entered) return show('Not imported', 'A password is needed to import on this dashboard.', false);
    password = entered.trim();
  }
  if (res && res.status !== 401 && password) localStorage.setItem(PW_KEY, password);
  if (!res) return show('Not imported', 'Could not reach the dashboard. Is it running (npm start)?', false);

  // A blocked page (e.g. Top Ads) can't be saved as any type, so hide the type picker.
  $('#actions').hidden = !!res.blocked;
  $('#type').value = res.type || type || '';
  $('#resave').hidden = !res.needsType;
  if (res.error) {
    $('#preview').innerHTML = '';
    const hint = res.blocked || res.needsType ? '' : ' Pick the right list type above and press "Save as this type", or try the bookmark again with the list showing.';
    return show(res.needsType ? 'Which list is this?' : 'Nothing imported', res.error + hint, res.needsType ? undefined : false);
  }
  const where = [res.region, res.period && `last ${res.period} days`].filter(Boolean).join(', ');
  const notMY = res.region && !/malaysia/i.test(res.region)
    ? ` ⚠ This list is for ${res.region}, not Malaysia. On the TikTok page, change the country menu to Malaysia, wait for the list to reload, then click the bookmark again.`
    : '';
  const plus = res.also?.videos ? ` + ${res.also.videos} videos` : '';
  const old = res.oldBookmark === 'slow'
    ? ' Tip: a faster bookmark is out (this tab opens at once). To get it, refresh the dashboard, open "How to import TikTok trends", delete the old bookmark and drag the new one in.'
    : res.oldBookmark
      ? ' ⚠ Your bookmark is an old version, so some details are missing. Refresh the dashboard, open "How to import TikTok trends", delete the old bookmark and drag the new one in.'
      : '';
  const lostText = (b) => ({ ok: ' ✓ Saved to your backup.', saving: ' Copying to your backup…', off: ' ⚠ This online dashboard has no backup set up, so this list will disappear the next time the server restarts. Set GITHUB_TOKEN on the host (see README).', failed: ' ⚠ The backup copy could not be saved, so this list may disappear the next time the server restarts.' }[b] || '');
  // Pulls of the same list on the same day stack, e.g. the "anime" list then the "travel" list.
  const stacked = res.pulls > 1
    ? ` Added to your list: it now has ${res.total} ${NAMES[res.type]} from ${res.pulls} pulls${res.tag ? `, and this pull replaced any earlier "${res.tag}" pull` : ''}.`
    : '';
  const done = (b) => show(`✓ Imported ${res.count} TikTok ${NAMES[res.type]}${plus}`, `${where ? where + '. ' : ''}They're on your dashboard now.${stacked}${notMY}${old}${lostText(b)} Wrong type? Pick another below.`, true);
  done(res.backup);
  $('#preview').innerHTML = (res.preview || []).map((it) => row(res.type, it)).join('');
  showTag(res);
  // The copy to GitHub runs after the dashboard has the list; say when it's done.
  if (res.backup === 'saving') watchBackup(done);
}
async function watchBackup(done) {
  const mine = ++backupWatch;
  for (let i = 0; i < 40 && mine === backupWatch; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const r = await fetch('/api/import/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) })
      .then((x) => x.json()).catch(() => null);
    if (mine !== backupWatch) return;
    if (r?.backup && r.backup !== 'saving') return done(r.backup);
  }
}
let backupWatch = 0;

// The pull's tag (TikTok One's audience category), read from the page. Changing it here re-tags what was just saved.
let saved = [];
function showTag(res) {
  saved = res.saved || [];
  $('#tagRow').hidden = !saved.length;
  if (!saved.length) return;
  const choices = [...new Set([...(res.tags || []), ...(res.tag ? [res.tag] : [])])];
  $('#tag').innerHTML = `<option value="">No tag</option>${choices.map((t) => `<option>${esc(t)}</option>`).join('')}<option value="__other">Other…</option>`;
  $('#tag').value = res.tag || '';
  $('#tagMsg').textContent = res.tag
    ? 'Read from the page. Wrong? Pick the right one.'
    : "Couldn't read the category from the page. Pick one so this list doesn't mix with others.";
}
$('#tag').addEventListener('change', async (e) => {
  let tag = e.target.value;
  if (tag === '__other') {
    tag = (prompt('Tag name (e.g. Anime):') || '').trim();
    if (!tag) return (e.target.value = '');
    e.target.insertAdjacentHTML('afterbegin', `<option>${esc(tag)}</option>`);
    e.target.value = tag;
  }
  $('#tagMsg').textContent = 'Saving…';
  const r = await fetch('/api/import/tiktok/tag', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ saved, tag, password }),
  }).then(async (x) => ({ ok: x.ok, ...(await x.json().catch(() => ({}))) })).catch(() => ({ error: 'Could not reach the dashboard.' }));
  $('#tagMsg').textContent = r.ok ? (tag ? `✓ Tagged "${tag}".` : '✓ Tag removed.') : `⚠ ${r.error || 'Could not change the tag.'}`;
});

$('#type').addEventListener('change', () => ($('#resave').hidden = false));
$('#resave').addEventListener('click', () => $('#type').value && send($('#type').value));

$('#pasteGo').addEventListener('click', () => {
  try {
    payload = JSON.parse($('#paste').value);
    $('#pasteBox').hidden = true;
    send();
  } catch {
    show('Not imported', 'That doesn\'t look like a copied list. Click the bookmark on a Creative Center page again.', false);
  }
});

// The bookmark opens this tab first (#reading), then sends the list in the address once it has read the page.
let waiting = null;
window.addEventListener('hashchange', () => {
  const p = readHash();
  if (!p) return;
  clearTimeout(waiting);
  payload = p;
  $('#pasteBox').hidden = true;
  send();
});

payload = readHash();
if (payload) send();
else if (location.hash === '#reading') {
  show('Reading the TikTok page…', 'The list arrives here in a moment. Keep this tab open.');
  waiting = setTimeout(() => {
    $('#pasteBox').hidden = false;
    show('Still waiting for the list', 'Nothing came from the TikTok page. Close this tab, make sure the list is showing on the TikTok page, and click the bookmark again.', false);
  }, 30_000);
} else {
  $('#pasteBox').hidden = false;
  show('Import from TikTok Creative Center', 'Open a Creative Center trends page, choose Malaysia, and click the "Send to Social Pulse" bookmark. It opens this page with the list.');
}
