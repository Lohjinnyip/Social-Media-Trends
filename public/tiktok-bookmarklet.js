// Source of the "Send to Social Pulse" bookmark. The dashboard turns this file
// into a javascript: bookmark, replacing __ORIGIN__ with its own address.
//
// It runs only when you click it, on the page you are looking at, and reads the
// list that is already on screen. It does not log in or call TikTok's servers.
// It sends the raw cards to the dashboard, which parses them (server/providers/tiktokImport.js),
// so parsing can be fixed without reinstalling the bookmark.
(() => {
  const ORIGIN = '__ORIGIN__';
  const MAX_CARDS = 200;

  // Creative Center (ads.tiktok.com/business/creativecenter/…) and TikTok One (ads.tiktok.com/creative/…).
  if (!/(^|\.)tiktok\.com$/.test(location.hostname) || !/creative/i.test(location.pathname)) {
    alert('Open a TikTok Creative Center or TikTok One trends page first, choose Malaysia, then click this bookmark again.');
    return;
  }

  // The dashboard tab opens straight away (it says "Reading the TikTok page…") and gets the list
  // when it's ready, so the click feels instant even on a big page.
  const win = window.open(`${ORIGIN}/import.html#reading`, '_blank');

  // Reading an element's text or size makes the browser measure the page, so each is read once.
  const seenVisible = new Map();
  const seenText = new Map();
  const visible = (el) => {
    let v = seenVisible.get(el);
    if (v === undefined) seenVisible.set(el, (v = !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)));
    return v;
  };
  const text = (el) => {
    let t = seenText.get(el);
    if (t === undefined) seenText.set(el, (t = (el.innerText || '').trim()));
    return t;
  };
  const fail = (msg) => {
    try { win?.close(); } catch {}
    alert(msg);
  };
  const inSvg = (el) => !!el.closest('svg,canvas,select,option,[role="listbox"],[role="menu"]');

  // Turn a set of marker elements (one per list item) into the list's cards:
  // climb from each marker while the parent still holds only that one marker.
  function cardsFrom(markers) {
    const set = [...new Set(markers)];
    // How many markers each ancestor holds, counted once by walking up from every marker.
    const held = new Map();
    for (const m of set) for (let el = m; el; el = el.parentElement) held.set(el, (held.get(el) || 0) + 1);
    const cards = new Set();
    for (const m of set) {
      let el = m;
      while (el.parentElement && el.parentElement !== document.body && held.get(el.parentElement) === 1) el = el.parentElement;
      cards.add(el);
    }
    return expand([...cards].filter((c) => text(c).split('\n').filter((l) => l.trim()).length >= 2));
  }

  // Add same-component siblings the markers missed (e.g. top 3 ranks shown as medal icons).
  function expand(cards) {
    if (cards.length < 3) return cards;
    const sig = (el) => (typeof el.className === 'string' && el.className.trim() ? `${el.tagName}.${el.className}` : '');
    const tally = new Map();
    for (const c of cards) if (sig(c)) tally.set(sig(c), (tally.get(sig(c)) || 0) + 1);
    const [best, n] = [...tally.entries()].sort((a, b) => b[1] - a[1])[0] || [];
    if (!best || n < cards.length * 0.6) return cards;
    const same = [...document.querySelectorAll(cards.find((c) => sig(c) === best).tagName)]
      .filter((el) => sig(el) === best && visible(el) && text(el));
    const merged = [...new Set([...cards, ...same])].filter((el, _, all) => !all.some((o) => o !== el && o.contains(el)));
    return merged.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  }

  const leaves = [...document.body.querySelectorAll('*')].filter((el) => el.childElementCount === 0 && !inSvg(el) && visible(el));

  // Strategy 1: rank numbers 1, 2, 3 … in page order (longest consecutive run).
  function byRank() {
    const nums = leaves.map((el) => ({ el, n: /^\d{1,3}$/.test(text(el)) ? Number(text(el)) : 0 })).filter((x) => x.n > 0);
    let best = [];
    for (let i = 0; i < nums.length; i++) {
      if (nums[i].n > 5) continue;
      const run = [nums[i]];
      for (let j = i + 1; j < nums.length && run.length < MAX_CARDS; j++) if (nums[j].n === run[run.length - 1].n + 1) run.push(nums[j]);
      if (run.length > best.length) best = run;
    }
    if (best.length < 3) return { cards: [], ranks: new Map() };
    const cards = cardsFrom(best.map((x) => x.el));
    const ranks = new Map();
    for (const c of cards) {
      const hit = best.find((x) => c.contains(x.el));
      if (hit) ranks.set(c, hit.n);
    }
    return { cards, ranks };
  }

  // Strategy 2: hashtag labels such as "# viralmalaysia".
  function byHashtag() {
    // textContent is cheap (no measuring), so it rules most elements out before innerText is read.
    const tagLike = /^#\s?[^\s#]{1,100}$/u;
    const all = [...document.body.querySelectorAll('*')].filter((el) => el.childElementCount <= 3 && el.textContent.length <= 120
      && tagLike.test(el.textContent.trim()) && !inSvg(el) && tagLike.test(text(el)) && visible(el));
    const deepest = all.filter((el) => !all.some((o) => o !== el && el.contains(o)));
    return { cards: cardsFrom(deepest), ranks: new Map() };
  }

  // Strategy 3: the biggest group of same-styled blocks that each hold several lines.
  // `exclude`: skip blocks inside or around these (the main list). `needImage`: only blocks with a picture.
  function byRepeat({ exclude = [], needImage = false } = {}) {
    const groups = new Map();
    for (const el of document.body.querySelectorAll('div,li,a,article,section,tr')) {
      if (typeof el.className !== 'string' || !el.className.trim() || !visible(el)) continue;
      if (needImage && !el.querySelector('img,video')) continue;
      // No text at all, or far more than a card holds: skip without measuring.
      const raw = el.textContent;
      if (!raw.trim() || raw.length > 6000) continue;
      if (exclude.some((x) => x.contains(el) || el.contains(x))) continue;
      const lines = text(el).split('\n').filter((l) => l.trim()).length;
      if (lines < 2 || lines > 40) continue;
      const k = `${el.tagName}.${el.className}`;
      const g = groups.get(k) || { els: [], lines: 0 };
      g.els.push(el);
      g.lines += lines;
      groups.set(k, g);
    }
    let best = { els: [], score: 0 };
    for (const g of groups.values()) {
      const els = g.els.filter((el) => !g.els.some((o) => o !== el && o.contains(el)));
      if (els.length < 4) continue;
      const score = els.length * Math.min(g.lines / g.els.length, 10);
      if (score > best.score) best = { els, score };
    }
    return { cards: best.els, ranks: new Map() };
  }

  const isHashtagPage = /hashtag/i.test(location.pathname);
  const tries = isHashtagPage ? [byHashtag, byRank, byRepeat] : [byRank, byHashtag, byRepeat];
  let found = { cards: [], ranks: new Map() };
  for (const t of tries) {
    const r = t();
    if (r.cards.length >= Math.max(5, found.cards.length + 1)) { found = r; break; }
    if (r.cards.length > found.cards.length) found = r;
  }

  if (!found.cards.length) {
    fail('Could not find a trend list on this page. Make sure the list is showing (scroll down to it), then click the bookmark again.');
    return;
  }

  // A second list beside the main one, e.g. TikTok One's video cards next to its keyword list.
  const extra = byRepeat({ exclude: found.cards, needImage: true }).cards.slice(0, 60);

  // The data the page already loaded for a card but doesn't print, e.g. the video's ID or its
  // sound. Read from the page's React props: the card's component and a few of its parents.
  const LONG_ID = /^\d{15,20}$/;
  // `withKeys`: also list the prop names (for the first few cards only), to help fix parsing.
  function dataOf(card, withKeys) {
    const out = { ids: [], music: [], links: [], user: '', keys: [] };
    const fiberKey = Object.keys(card).find((k) => k.startsWith('__reactFiber$'));
    let fiber = fiberKey && card[fiberKey];
    for (let level = 0; fiber && level < 8; level++, fiber = fiber.return) {
      const props = fiber.memoizedProps;
      if (!props || typeof props !== 'object') continue;
      const found = { ids: [], music: [], links: [], user: '' };
      const seen = new Set();
      // `other`: inside a sound or creator object, whose title/desc isn't the video's caption.
      const visit = (o, depth, other) => {
        if (!o || typeof o !== 'object' || seen.has(o) || depth > 4 || seen.size > 2000 || o.$$typeof || o.nodeType || o === window) return;
        seen.add(o);
        for (const k of Object.keys(o).slice(0, 80)) {
          let v;
          try { v = o[k]; } catch { continue; }
          // The whole caption, paragraphs included (the card prints it in several lines).
          if (!other && typeof v === 'string' && /^(title|desc|description|caption|content|text|video_?(desc|title|caption)|item_?(desc|title))$/i.test(k) && v.trim().length > (found.caption || '').length) found.caption = v.trim();
          // Video-named fields first; a bare "id" could be the creator's.
          if ((typeof v === 'string' || typeof v === 'number') && /^(item_?id|video_?id|aweme_?id|vid|id)$/i.test(k) && LONG_ID.test(String(v))) found.ids[/^(id|vid)$/i.test(k) ? 'push' : 'unshift'](String(v));
          // The video file itself (TikTok One's "videoLink"), so the dashboard can play it without TikTok's embed.
          else if (typeof v === 'string' && !found.video && /^(video_?link|video_?url|play_?addr|play_?url)$/i.test(k) && /^https:\/\/[^/]+\.(tiktokcdn(-us|-eu)?\.com|tiktokv\.com|byteoversea\.com)\//.test(v)) found.video = v;
          // Links into tiktok.com (the video, the creator) and the creator's name.
          else if (typeof v === 'string' && /(link|url)$/i.test(k) && /^https:\/\/(www\.)?tiktok\.com\/@/.test(v)) found.links.push(v);
          else if (typeof v === 'string' && !found.user && /^(user_?name|unique_?id|nickname|author_?name)$/i.test(k) && v.length <= 60) found.user = v;
          else if (v && typeof v === 'object') {
            if (/music|sound|song|audio/i.test(k) && !Array.isArray(v)) {
              const title = v.title || v.music_name || v.musicName || v.song_name || v.name;
              const author = v.author || v.authorName || v.author_name || v.artist || v.owner_nickname || '';
              if (typeof title === 'string') found.music.push({ title, author: typeof author === 'string' ? author : '', id: String(v.id || v.music_id || v.musicId || v.id_str || ''), original: !!(v.original || v.is_original || v.isOriginal) });
            }
            visit(v, depth + 1, other || /music|sound|song|audio|author|user|creator|owner|account|profile/i.test(k));
          }
        }
      };
      visit(props, 0, false);
      if (withKeys && level < 4) {
        for (const k of Object.keys(props).slice(0, 15)) {
          out.keys.push(`${level}:${k}`);
          const v = props[k];
          // For name/link fields, the start of the value too, e.g. "1:data.userLink=https://www.tiktok.com/@…".
          if (v && typeof v === 'object' && !Array.isArray(v) && !v.$$typeof && !v.nodeType) {
            out.keys.push(...Object.keys(v).slice(0, 25).map((s) => `${level}:${k}.${s}${typeof v[s] === 'string' && /link|url|name/i.test(s) ? '=' + v[s].slice(0, 50) : ''}`));
          }
        }
      }
      // Many IDs means this is the whole list's component, not this card's: stop here.
      if (new Set(found.ids).size > 3) break;
      if (found.ids.length || found.music.length) {
        out.ids = [...new Set(found.ids)].slice(0, 3);
        out.music = found.music.slice(0, 2);
        out.links = [...new Set(found.links)].slice(0, 4);
        out.user = found.user;
        out.video = found.video || '';
        out.caption = (found.caption || '').slice(0, 2200);
        break;
      }
    }
    return out;
  }

  const abs = (u) => { try { return new URL(u, location.href).href; } catch { return null; } };
  const toCard = (c, i) => ({
    meta: dataOf(c, i < 3),
    rank: found.ranks.get(c) || null,
    lines: text(c).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 40).map((l) => l.slice(0, 2200)),
    links: [...new Set([...c.querySelectorAll('a[href]'), ...(c.matches('a[href]') ? [c] : [])].map((a) => abs(a.getAttribute('href'))).filter((u) => u && /^https?:/.test(u)))].slice(0, 8),
    images: [...new Set([...c.querySelectorAll('img[src],video[poster]')].map((m) => abs(m.getAttribute('src') || m.getAttribute('poster'))).filter((u) => u && /^https?:/.test(u)))].slice(0, 4),
    frames: [...c.querySelectorAll('iframe[src]')].map((f) => abs(f.getAttribute('src'))).filter(Boolean).slice(0, 2),
  });
  const cards = found.cards.slice(0, MAX_CARDS).map(toCard);
  const extraCards = extra.map(toCard);

  // What is picked on the page outside the lists: a typed search word, chosen menu values, selected tabs
  // or chips (e.g. "Anime" or "Travel"). The dashboard uses the ones that differ between pulls as labels.
  const inLists = (el) => [...found.cards, ...extra].some((c) => c.contains(el) || el.contains(c));
  const shortText = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const typed = [...document.querySelectorAll('input:not([type]),input[type="search"],input[type="text"]')]
    .filter((el) => visible(el) && !inLists(el)).map((el) => shortText(el.value));
  const picked = [...document.querySelectorAll('[aria-selected="true"],[aria-checked="true"],[aria-pressed="true"],[class*="selection-item"],[class*="selected"],[class*="active"],[class*="checked"]')]
    .filter((el) => visible(el) && !inLists(el) && !el.closest('nav,header')).map((el) => shortText(text(el)));
  const filters = [...new Set([...typed, ...picked].filter((s) => s && s.length <= 40))].slice(0, 16);
  // TikTok One's "Select an audience" row: its first menu is the interest category (e.g. "News & Entertainment"),
  // which the dashboard uses as the pull's tag.
  const audience = (() => {
    const head = [...document.querySelectorAll('body *')].find((el) => el.childElementCount === 0 && /^select an audience$/i.test(text(el)) && visible(el));
    for (let box = head && head.parentElement; box && box !== document.body; box = box.parentElement) {
      const menus = [...box.querySelectorAll('[class*="select" i],[role="combobox"]')].filter((el) => visible(el) && !inLists(el) && !el.contains(head) && shortText(text(el)) && !text(el).includes('\n'));
      if (menus.length) return shortText(text(menus[0])).slice(0, 60);
    }
    return '';
  })();

  // The selected filters are printed on the page, e.g. "Malaysia" and "Last 7 days".
  const pageText = text(document.body).slice(0, 20000);
  const payload = {
    // Bookmark version: keep equal to BOOKMARK_VERSION in server/providers/tiktokImport.js.
    v: 9,
    filters,
    audience,
    pageUrl: location.href,
    pageTitle: document.title,
    capturedAt: new Date().toISOString(),
    region: (pageText.match(/\b(Malaysia|Singapore|Indonesia|Thailand|Philippines|Vietnam|Brunei|United States|United Kingdom|Australia|Japan|Korea)\b/) || [])[1] || null,
    period: (pageText.match(/\b(?:Last|Past)\s+(\d{1,3})\s+days?\b/i) || [])[1] || null,
    cards,
    extraCards,
  };

  const url = `${ORIGIN}/import.html#${encodeURIComponent(JSON.stringify(payload))}`;
  // Send the list to the tab opened at the start. If the browser blocked that tab, or cut it off
  // from this page, open it now with the list in its address.
  let sent = false;
  try {
    if (win && !win.closed) { win.location.replace(url); sent = true; }
  } catch {}
  if (!sent && !window.open(url, '_blank')) {
    navigator.clipboard?.writeText(JSON.stringify(payload)).then(
      () => alert(`Your browser blocked the pop-up. The list was copied instead: open ${ORIGIN}/import.html and paste it there.`),
      () => alert('Your browser blocked the pop-up. Allow pop-ups for this site and click the bookmark again.'),
    );
  }
})();
