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

// What the import page says about the copy to GitHub.
const lostText = (b) => ({ ok: ' ✓ Saved to your backup.', saving: ' Copying to your backup…', off: ' ⚠ This online dashboard has no backup set up, so this list will disappear the next time the server restarts. Set GITHUB_TOKEN on the host (see README).', failed: ' ⚠ The backup copy could not be saved yet (GitHub may be limiting saves for a while); the dashboard tries again by itself. Until then this list is only on this server.' }[b] || '');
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
  const old = res.oldBookmark === 'update'
    ? ' Tip: a new bookmark is out. On TikTok One it pulls all your categories in one click. To get it, refresh the dashboard, open "How to import TikTok trends", delete the old bookmark and drag the new one in.'
    : res.oldBookmark
      ? ' ⚠ Your bookmark is an old version, so some details are missing. Refresh the dashboard, open "How to import TikTok trends", delete the old bookmark and drag the new one in.'
      : '';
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

// ── "Pull all" on TikTok One: this window lists the categories, the TikTok page switches and reads each one ──
// Messages are taken only from the page that opened this window, and only from a tiktok.com address
// (or, on your own computer, from localhost for testing).
const fromTikTok = (e) => !!e.source && e.source === window.opener && (/^https:\/\/([a-z0-9-]+\.)*tiktok\.com$/.test(e.origin)
  || (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(e.origin)));
/** POST with the password rule of this page: asks for it when the server wants it. */
async function postJson(url, body) {
  for (;;) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, password }) })
      .then(async (x) => ({ status: x.status, ...(await x.json().catch(() => ({}))) })).catch(() => null);
    if (r?.status !== 401) {
      if (r && r.status < 400 && password) localStorage.setItem(PW_KEY, password);
      return r;
    }
    const wrong = !!password;
    localStorage.removeItem(PW_KEY);
    const entered = prompt(`${wrong ? 'Wrong password. ' : ''}Enter the dashboard's refresh password to import:`);
    if (!entered) return { status: 401, error: 'A password is needed to import on this dashboard.' };
    password = entered.trim();
  }
}
const PICK_KEY = 'socialPulsePullPick';
// TikTok One's "Audiences interested in trending topics on TikTok" tab: offered once, after the categories.
const TRENDING = 'Trending on TikTok';
let batch = null;
function batchMode() {
  $('#result').hidden = true;
  $('#batchBox').hidden = false;
  document.title = 'Pull TikTok One · Social Pulse';
  window.addEventListener('message', onBatchMessage);
  setTimeout(() => {
    if (!batch) $('#bMsg').textContent = 'No answer from the TikTok page. Close this window, make sure TikTok One is open, and click the bookmark there again.';
  }, 20_000);
}
async function onBatchMessage(e) {
  if (!fromTikTok(e) || !e.data?.sp) return;
  const m = e.data;
  if (m.type === 'hello') {
    e.source.postMessage({ sp: 1, type: 'hi' }, e.origin);
    if (batch) return;
    batch = { tell: (msg) => e.source.postMessage({ sp: 1, ...msg }, e.origin), options: [...(m.options || []), ...(m.trending && m.options?.length ? [TRENDING] : [])], current: m.current || '', rows: new Map(), saving: Promise.resolve(), ok: 0, total: 0 };
    if (m.debug) showDebug(m.debug);
    $('#bMsg').textContent = 'Reading which categories you pulled before…';
    const r = await postJson('/api/import/tiktok/remembered', {});
    batch.pulled = r?.pulled || [];
    return showPick(r?.error);
  }
  if (!batch) return;
  if (m.type === 'current') batch.payload = m.payload;
  else if (m.type === 'status') setRow(m.category, m.state === 'videos' ? 'Waiting for the videos…' : m.state === 'keyword' ? `Videos of keyword ${m.n} of ${m.of}: ${m.kw}…` : 'Switching and reading…');
  else if (m.type === 'list') batch.saving = batch.saving.then(() => saveOne(m.category, m.payload));
  else if (m.type === 'fail') { setRow(m.category, `⚠ ${m.error}`, 'err'); showDebug(m.debug); }
  else if (m.type === 'done' || m.type === 'error') {
    if (m.error) $('#bMsg').textContent = `⚠ Stopped: ${m.error}`;
    batch.saving.then(finishBatch);
  }
}
const pulledAt = (name) => batch.pulled.find((p) => p.tag.toLowerCase() === name.toLowerCase())?.at;
const dayOf = (iso) => new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short' });
let countdown = null;
function showPick(error) {
  const { options, current } = batch;
  $('#bOnly').textContent = `Only ${current || 'the one on screen'}`;
  if (!options.length) {
    // The menu didn't open by itself: the list on screen can still be imported.
    $('#bMsg').textContent = `Couldn't open TikTok's category menu by itself, so only the list on screen${current ? ` (${current})` : ''} can be imported now.${error ? ` ${error}` : ''}`;
    $('#bPick').hidden = false;
    $('#bList').hidden = true;
    $('#bGo').hidden = true;
    document.querySelector('.bsel').hidden = true;
    return;
  }
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem(PICK_KEY) || '[]'); } catch {}
  const before = options.filter((o) => pulledAt(o));
  const lower = (a) => a.map((x) => x.toLowerCase());
  const ticked = new Set(lower(saved.length ? saved : before.length ? before : [current]));
  // The trending tab is new to lists saved before it was offered: ticked until it has been pulled once.
  if (options.includes(TRENDING) && !pulledAt(TRENDING)) ticked.add(TRENDING.toLowerCase());
  $('#bList').innerHTML = options.map((o) => `<label><input type="checkbox" value="${esc(o)}"${ticked.has(o.toLowerCase()) ? ' checked' : ''}><span>${o === TRENDING ? '📈 Trending topics on TikTok <small>(the second tab, same for every category)</small>' : esc(o)}${o === current ? ' <small>(on screen)</small>' : ''}<br><small>${pulledAt(o) ? `last pulled ${esc(dayOf(pulledAt(o)))}` : 'never pulled'}</small></span></label>`).join('');
  $('#bMsg').textContent = before.length
    ? `Ticked: the categories you chose last time (or pulled before). Change them if you like.${error ? ` ${error}` : ''}`
    : `Tick the categories to pull. Next time they're remembered.${error ? ` ${error}` : ''}`;
  $('#bPick').hidden = false;
  // It starts only when Pull is pressed.
  updateGo();
}
const picked = () => [...document.querySelectorAll('#bList input:checked')].map((i) => i.value);
function updateGo(extra = '') {
  const n = picked().length;
  $('#bGo').disabled = !n;
  $('#bGo').textContent = `Pull ${n} categor${n === 1 ? 'y' : 'ies'}${extra}`;
}
function stopCountdown() { clearInterval(countdown); countdown = null; }
$('#bPick').addEventListener('click', (e) => { if (countdown && !e.target.closest('#bGo')) { stopCountdown(); updateGo(); } });
$('#bList').addEventListener('change', () => updateGo());
$('#bAll').addEventListener('click', () => { document.querySelectorAll('#bList input').forEach((i) => (i.checked = true)); updateGo(); });
$('#bNone').addEventListener('click', () => { document.querySelectorAll('#bList input').forEach((i) => (i.checked = false)); updateGo(); });
$('#bPrev').addEventListener('click', () => { document.querySelectorAll('#bList input').forEach((i) => (i.checked = !!pulledAt(i.value))); updateGo(); });
$('#bGo').addEventListener('click', () => { stopCountdown(); go(); });
$('#bOnly').addEventListener('click', async () => {
  stopCountdown();
  if (!batch) return;
  // The list on screen follows the first hello by a moment.
  for (let i = 0; i < 40 && !batch.payload; i++) await new Promise((r) => setTimeout(r, 250));
  if (!batch.payload) return ($('#bMsg').textContent = 'The list from the TikTok page didn\'t arrive. Close this window and click the bookmark again.');
  batch.tell({ type: 'pull', categories: [] });
  startProgress([batch.current || 'On screen']);
  await saveOne(batch.current || 'On screen', batch.payload);
  finishBatch();
});
function go() {
  const list = picked();
  if (!list.length || !batch) return;
  try { localStorage.setItem(PICK_KEY, JSON.stringify(list)); } catch {}
  // The one on screen first: it needs no switching.
  // The trending tab last (unless it is on screen), so the categories are read on the first tab without switching back.
  const order = [...list.filter((x) => x === batch.current), ...list.filter((x) => x !== batch.current && x !== TRENDING), ...list.filter((x) => x === TRENDING && x !== batch.current)];
  startProgress(order);
  batch.tell({ type: 'pull', categories: order });
}
function startProgress(names) {
  $('#bPick').hidden = true;
  $('#bProg').hidden = false;
  $('#bEnd').hidden = false;
  batch.total = names.length;
  // The TikTok tab closed halfway: finish with what arrived.
  const watch = setInterval(() => {
    if (batch.finished) return clearInterval(watch);
    if (!window.opener || window.opener.closed) { clearInterval(watch); batch.saving.then(finishBatch); }
  }, 2000);
  $('#bMsg').textContent = `Pulling ${names.length} categor${names.length === 1 ? 'y' : 'ies'}. Leave the TikTok page open; you can watch it switch.`;
  $('#bProg').innerHTML = names.map((n) => `<li data-name="${esc(n)}"><span>${esc(n)}</span><span class="st">Waiting</span></li>`).join('');
}
function setRow(name, status, cls = '') {
  const li = [...document.querySelectorAll('#bProg li')].find((x) => x.dataset.name === name);
  if (!li) return;
  li.className = cls;
  li.querySelector('.st').textContent = status;
}
async function saveOne(category, p) {
  setRow(category, 'Saving…');
  const r = await postJson('/api/import/tiktok', { payload: p });
  if (!r || r.error || r.status >= 400) return setRow(category, `⚠ ${r?.error || 'Could not reach the dashboard.'}`, 'err');
  batch.ok++;
  batch.backup = r.backup;
  const notes = [r.region && !/malaysia/i.test(r.region) && `region ${r.region}`, p.sameAsBefore && 'same list as the one before'].filter(Boolean);
  setRow(category, `✓ ${r.count} ${NAMES[r.type] || r.type}${r.also?.videos ? ` + ${r.also.videos} videos${r.also.keywords > 1 ? ` of ${r.also.keywords} keywords` : ''}` : ''}${notes.length ? ` · ⚠ ${notes.join(', ')}` : ''}`, notes.length ? 'err' : 'ok');
}
function finishBatch() {
  if (!batch || batch.finished) return;
  batch.finished = true;
  $('#bStop').hidden = true;
  $('#bDash').hidden = false;
  // Rows the TikTok page never got to (stopped, or the page was closed).
  for (const li of document.querySelectorAll('#bProg li')) if (/^(Waiting|Switching)/.test(li.querySelector('.st').textContent)) li.querySelector('.st').textContent = 'Not pulled';
  $('#bMsg').textContent = batch.ok
    ? `Done: ${batch.ok} of ${batch.total} categor${batch.total === 1 ? 'y' : 'ies'} pulled. They're on your dashboard now.`
    : 'Nothing was pulled.';
  const say = (b) => ($('#bBackup').textContent = lostText(b).trim());
  say(batch.backup);
  if (batch.backup === 'saving') watchBackup(say);
}
$('#bStop').addEventListener('click', () => {
  batch?.tell({ type: 'stop' });
  $('#bStop').disabled = true;
  $('#bMsg').textContent = 'Stopping after the current category…';
});
function showDebug(d) {
  if (!d) return;
  $('#bDebug').hidden = false;
  $('#bDebugText').value += `${JSON.stringify(d, null, 1)}\n`;
}

payload = readHash();
if (payload) send();
else if (location.hash === '#batch') batchMode();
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
