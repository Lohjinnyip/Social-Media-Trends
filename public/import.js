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
  if (location.hash.length < 2) return null;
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
  const old = res.oldBookmark
    ? ' ⚠ Your bookmark is an old version, so some details are missing. Refresh the dashboard, open "How to import TikTok trends", delete the old bookmark and drag the new one in.'
    : '';
  const lost = { ok: ' ✓ Saved to your backup.', off: ' ⚠ This online dashboard has no backup set up, so this list will disappear the next time the server restarts. Set GITHUB_TOKEN on the host (see README).', failed: ' ⚠ The backup copy could not be saved, so this list may disappear the next time the server restarts.' }[res.backup] || '';
  // Pulls of the same list on the same day stack, e.g. the "anime" list then the "travel" list.
  const stacked = res.pulls > 1
    ? ` Added to today's list: it now has ${res.total} ${NAMES[res.type]} from ${res.pulls} pulls. Tomorrow's first pull starts a new list; earlier days stay on the Backup page.`
    : '';
  show(`✓ Imported ${res.count} TikTok ${NAMES[res.type]}${plus}`, `${where ? where + '. ' : ''}They're on your dashboard now.${stacked}${notMY}${old}${lost} Wrong type? Pick another below.`, true);
  $('#preview').innerHTML = (res.preview || []).map((it) => row(res.type, it)).join('');
}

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

payload = readHash();
if (payload) send();
else {
  $('#pasteBox').hidden = false;
  show('Import from TikTok Creative Center', 'Open a Creative Center trends page, choose Malaysia, and click the "Send to Social Pulse" bookmark. It opens this page with the list.');
}
