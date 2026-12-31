// Source of the "Send to Social Pulse" bookmark. The dashboard turns this file
// into a javascript: bookmark, replacing __ORIGIN__ with its own address.
//
// It runs only when you click it, on the page you are looking at, and reads the
// list that is already on screen. It does not log in or call TikTok's servers.
// On TikTok One (the page with "Select an audience") it can also pull several categories in a row:
// it switches that menu as you would by hand and reads each list (see pullAll below).
// It sends the raw cards to the dashboard, which parses them (server/providers/tiktokImport.js),
// so parsing can be fixed without reinstalling the bookmark.
(() => {
  const ORIGIN = '__ORIGIN__';
  const MAX_CARDS = 200;

  // Creative Center (ads.tiktok.com/business/creativecenter/…), TikTok One (ads.tiktok.com/creative/…), and a
  // creator's own page (www.tiktok.com/@name) for the creators you follow.
  const creatorPage = /(^|\.)tiktok\.com$/.test(location.hostname) && !/creative/i.test(location.pathname)
    ? (/^\/@([\w.]{2,30})\/?$/.exec(location.pathname) || [])[1] || null : null;
  if (!/(^|\.)tiktok\.com$/.test(location.hostname) || (!/creative/i.test(location.pathname) && !creatorPage)) {
    alert('Open a TikTok Creative Center or TikTok One trends page (choose Malaysia), or a creator\'s own TikTok page, then click this bookmark again.');
    return;
  }

  // Reading an element's text or size makes the browser measure the page, so each is read once per reading
  // (a fresh reading each time, since "pull all" changes the page between readings).
  let seenVisible = new Map();
  let seenText = new Map();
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
  const inSvg = (el) => !!el.closest('svg,canvas,select,option,[role="listbox"],[role="menu"]');
  // A box's words as shown: its text, else the value of a text box in it (some menus show their choice in a
  // read-only text box, which has no text of its own), else its title.
  const boxText = (el) => {
    const t = text(el).replace(/\s+/g, ' ').trim();
    if (t) return t;
    const fields = el.matches('input,textarea') ? [el] : [...el.querySelectorAll('input,textarea')];
    const v = fields.map((f) => (f.value || '').trim()).filter(Boolean).join(' ');
    return v || (el.getAttribute('title') || '').trim();
  };
  // A picture in a card: an image (also one not loaded yet, whose address waits in data-src), a video's poster,
  // or a background picture.
  const PICTURE = 'img,video,picture,[style*="url("]';
  const pictureUrls = (c) => [...c.querySelectorAll(PICTURE)].map((m) => m.getAttribute('src') || m.getAttribute('data-src')
    || m.getAttribute('poster') || (m.getAttribute('srcset') || '').split(/\s/)[0] || ((m.getAttribute('style') || '').match(/url\(["']?([^"')]+)/) || [])[1]);
  // Page HTML made short enough to send for fixing: no drawings, styles or long data.
  const stripHtml = (html) => (html || '').replace(/<svg[\s\S]*?<\/svg>/g, '<svg/>').replace(/\s(optionslist|style|data-inspector|data-rc-id)="[^"]*"/g, '').replace(/\s+/g, ' ');
  // Category names compared without case, arrows or other symbols ("Travel▾" is "Travel").
  const norm = (v) => (v || '').toLowerCase().replace(/[^\p{L}\p{N}&]+/gu, ' ').trim();
  const sameName = (a, b) => !!norm(b) && (norm(a) === norm(b) || norm(a).startsWith(norm(b) + ' '));
  // TikTok One's interest categories: keep in step with CATEGORIES in server/providers/tiktokImport.js.
  const CATEGORIES = [
    'Apparel & Accessories', 'Apps', 'Baby, Kids & Maternity', 'Beauty & Personal Care', 'Business Services', 'Education',
    'Financial Services', 'Food & Beverage', 'Games', 'Health', 'Home Improvement', 'Household Products', 'Life Services',
    'News & Entertainment', 'Pets', 'Sports & Outdoor', 'Tech & Electronics', 'Travel', 'Vehicle & Transportation',
  ];
  const isCategory = (s) => CATEGORIES.some((c) => norm(c) === norm(s));
  const PLACES = /\b(malaysia|singapore|indonesia|thailand|philippines|vietnam|brunei|united states|united kingdom|australia|japan|korea|regions?|countr(y|ies))\b/i;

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

  // TikTok One's "Related content 29" heading over its video cards.
  const relatedHead = () => [...document.querySelectorAll('body *')].find((el) => el.childElementCount <= 2 && /^related content\b/i.test((el.textContent || '').trim()) && (el.textContent || '').length < 40 && visible(el));
  const relatedShown = () => !!relatedHead();
  // TikTok One's two tabs over its keyword list: "Audiences interested in 'Games'" (the category in the menu) and
  // "Audiences interested in trending topics on TikTok" (the same list whatever the category). The second one is
  // pulled once, as its own tag (TRENDING), never as a category.
  const TRENDING = 'Trending on TikTok';
  const TREND_TAB = /^\s*audiences interested in trending topics\b/i;
  function findTabs() {
    const all = [...document.querySelectorAll('body *')].filter((el) => el.childElementCount <= 3 && el.textContent.length < 120
      && /^\s*audiences interested in\b/i.test(el.textContent) && !inSvg(el) && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
    const tabs = all.filter((el) => !all.some((o) => o !== el && el.contains(o)));
    return { trend: tabs.find((el) => TREND_TAB.test(el.textContent)) || null, cat: tabs.find((el) => !TREND_TAB.test(el.textContent)) || null };
  }
  // Is a tab the selected one? true / false, or null when the page doesn't say (no aria or class marks it).
  function marked(el, other) {
    for (let c = el, i = 0; c && i < 4 && !(other && c.contains(other)); c = c.parentElement, i++) {
      const a = c.getAttribute('aria-selected');
      if (a === 'true') return true;
      if (a === 'false') return false;
      if (/(^|[-_\s])(active|selected|checked|current)([-_\s]|$)/i.test(c.getAttribute('class') || '')) return true;
    }
    return null;
  }
  /** True when the trending-topics tab is the one on screen, false when the category tab is, null if unknown. */
  function trendOn() {
    const { trend, cat } = findTabs();
    if (!trend) return false;
    const t = marked(trend, cat);
    if (t !== null) return t;
    return marked(cat, trend) === true ? false : null;
  }
  const VIEWS = /\bviews?\b/i;
  const videoCount = (p) => (p?.extraCards || []).filter((c) => c.images.length && c.lines.some((l) => VIEWS.test(l))).length;
  // One reading of the page: its list (and the cards beside it), the chosen filters and the audience menu.
  function readPage() {
    seenVisible = new Map();
    seenText = new Map();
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
      // The rank numbers of one list look alike. A number that only happens to come next (a video's "101"
      // comments below a top-100 list) doesn't, and would pull that whole part of the page into the list.
      const look = (el) => `${el.tagName}.${el.getAttribute('class') || ''}<${el.parentElement?.tagName}.${el.parentElement?.getAttribute('class') || ''}`;
      const tally = new Map();
      for (const x of best) tally.set(look(x.el), (tally.get(look(x.el)) || 0) + 1);
      const [usual, many] = [...tally.entries()].sort((a, b) => b[1] - a[1])[0] || [];
      // Only numbers past the end of the list are dropped (the selected item's own number may look different).
      if (many >= best.length * 0.6) while (best.length && look(best[best.length - 1].el) !== usual) best.pop();
      if (best.length < 3) return { cards: [], ranks: new Map() };
      // And a list's cards are alike in size: one far bigger than the rest holds more than a list item.
      const sized = cardsFrom(best.map((x) => x.el));
      const lengths = sized.map((c) => c.textContent.length).sort((a, b) => a - b);
      const middle = lengths[Math.floor(lengths.length / 2)] || 0;
      const cards = sized.length >= 5 ? sized.filter((c) => c.textContent.length <= Math.max(middle * 8, 400)) : sized;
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
    function byRepeat({ exclude = [], needImage = false, within = document.body } = {}) {
      const groups = new Map();
      for (const el of within.querySelectorAll('div,li,a,article,section,tr')) {
        if (typeof el.className !== 'string' || !el.className.trim() || !visible(el)) continue;
        if (needImage && !el.querySelector(PICTURE)) continue;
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
        // Video cards say "Views": a group of pictures that mostly does wins over others (creators, icons).
        const videoLike = needImage && els.filter((el) => VIEWS.test(el.textContent)).length >= els.length / 2;
        const score = els.length * Math.min(g.lines / g.els.length, 10) * (videoLike ? 100 : 1);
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
      return { error: 'Could not find a trend list on this page. Make sure the list is showing (scroll down to it), then click the bookmark again.' };
    }

    // A second list beside the main one, e.g. TikTok One's video cards next to its keyword list.
    // TikTok One's are under its "Related content" heading, in the column beside the list: look there first
    // (other pictures on the page, such as icons or creators, are not videos).
    let related = relatedHead();
    while (related && related.parentElement && related.parentElement !== document.body && !found.cards.some((c) => related.parentElement.contains(c))) related = related.parentElement;
    const inRelated = related ? byRepeat({ exclude: found.cards, needImage: true, within: related }).cards : [];
    const extra = (inRelated.length >= 2 ? inRelated : byRepeat({ exclude: found.cards, needImage: true }).cards).slice(0, 60);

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
      images: [...new Set(pictureUrls(c).map((u) => abs(u)).filter((u) => u && /^https?:/.test(u)))].slice(0, 4),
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
    // TikTok One's "Select an audience" row: [Games ▾] [Age ▾] [Gender ▾] [Language ▾] [Malaysia × ▾] Search Reset.
    // The category box (e.g. "Games") gives the pull's tag, and is the menu "pull all" switches. It is found by its
    // text, one of TikTok One's categories; the country box (it holds a "Malaysia ×" tag) is never taken for it.
    let audienceMenu = null;
    let audienceRow = null;
    const audience = (() => {
      const all = [...document.querySelectorAll('body *')];
      const head = all.find((el) => el.childElementCount === 0 && /^select an audience$/i.test(text(el)) && visible(el))
        || all.find((el) => el.childElementCount <= 3 && /^select an audience\b/i.test(text(el)) && text(el).length < 60 && visible(el));
      const clean = (el) => shortText(boxText(el)).replace(/[^\p{L}\p{N})]+$/u, '').slice(0, 60);
      // Climb from the heading until a category box turns up, but not past the part of the page holding the lists.
      let fallback = null;
      for (let box = head && head.parentElement; box && box !== document.body; box = box.parentElement) {
        const inRow = (el) => !el.contains(head) && !head.contains(el) && !inLists(el) && visible(el);
        // The outermost element that reads as just a category name, and is a box of its own (not the whole row).
        // Its name may be text, or the value of a read-only text box inside it.
        const named = [...box.querySelectorAll('*')].filter((el) => el.textContent.length <= 60 && boxText(el) && !inSvg(el) && inRow(el) && isCategory(clean(el)));
        const width = box.getBoundingClientRect().width || 1;
        const outer = named.filter((el) => !named.some((o) => o !== el && o.contains(el)));
        const known = outer.find((el) => el.getBoundingClientRect().width < width * 0.6) || outer[0];
        if (known) {
          audienceRow = box;
          audienceMenu = known;
          return clean(known);
        }
        // Else the first menu-like box that isn't for country, age, gender or language.
        const menus = [...box.querySelectorAll('[class*="select" i],[class*="cascader" i],[class*="dropdown" i],[role="combobox"]')]
          .filter((el) => inRow(el) && shortText(boxText(el)) && !boxText(el).includes('\n'));
        const other = menus.find((el) => !PLACES.test(boxText(el)) && !el.querySelector('[class*="tag" i]') && !/^(age|gender|language|all)$/i.test(clean(el)));
        if (menus.length && !fallback) fallback = { box, menu: other || null };
        if ([...found.cards, ...extra].some((c) => box.contains(c))) break;
      }
      if (fallback) {
        audienceRow = fallback.box;
        audienceMenu = fallback.menu;
      }
      return audienceMenu ? clean(audienceMenu) : '';
    })();

    // The selected filters are printed on the page, e.g. "Malaysia" and "Last 7 days".
    const pageText = text(document.body).slice(0, 20000);
    const payload = {
      // Bookmark version: keep equal to BOOKMARK_VERSION in server/providers/tiktokImport.js.
      v: 22,
      filters,
      audience,
      // 'trending' when the list is TikTok One's "trending topics on TikTok" tab (saved as its own tag, not the category).
      scope: trendOn() === true ? 'trending' : '',
      pageUrl: location.href,
      pageTitle: document.title,
      capturedAt: new Date().toISOString(),
      region: (pageText.match(/\b(Malaysia|Singapore|Indonesia|Thailand|Philippines|Vietnam|Brunei|United States|United Kingdom|Australia|Japan|Korea)\b/) || [])[1] || null,
      period: (pageText.match(/\b(?:Last|Past)\s+(\d{1,3})\s+days?\b/i) || [])[1] || null,
      cards,
      extraCards,
    };
    // On a page with the audience row but no category box found: send that part of the page (kept with the
    // last import in the backup), so the bookmark can be fixed without asking for details.
    if (!audienceMenu && /select an audience/i.test(pageText)) {
      let area = audienceRow || [...document.querySelectorAll('body *')].find((el) => /^select an audience/i.test(text(el)) && text(el).length < 60);
      while (area && area.parentElement && area.parentElement !== document.body && area.outerHTML.length < 3000) area = area.parentElement;
      const fields = area ? [...area.querySelectorAll('input,textarea')].map((f) => `${f.getAttribute('class') || ''}=${f.value}`).join(' | ') : '';
      payload.audienceHtml = `${fields ? `fields: ${fields}\n` : ''}${stripHtml(area?.outerHTML || '(no "Select an audience" heading found)')}`.slice(0, 8000);
    }
    // TikTok One shows videos ("Related content") but none were read: send that part of the page, so it can be fixed.
    if (relatedShown() && videoCount({ extraCards }) < 2) {
      let area = relatedHead();
      while (area && area.parentElement && area.parentElement !== document.body && area.outerHTML.length < 4000) area = area.parentElement;
      payload.relatedHtml = stripHtml(area?.outerHTML || '').slice(0, 8000);
    }
    // `list`: the main list's cards on the page, in the same order as payload.cards (pull all presses them).
    return { payload, menu: audienceMenu, row: audienceRow, list: found.cards.slice(0, MAX_CARDS) };
  }

  // ── A creator's own TikTok page (tiktok.com/@name): the videos on screen, sent as one list tagged "@name" ──
  // Only what the page already shows (scroll down first for more). The numbers TikTok loaded for each video
  // (plays, likes, comments, shares, caption, sound) are read from the page's own data when it has them.
  if (creatorPage) {
    const handle = creatorPage.toLowerCase();
    // The video data the page holds for a tile: an object with this id and its stats, in the tile's React props.
    const itemOf = (el, id) => {
      const k = Object.keys(el).find((x) => x.startsWith('__reactFiber$'));
      const seen = new Set();
      const find = (o, depth) => {
        if (!o || typeof o !== 'object' || depth > 4 || seen.has(o) || o.$$typeof || o.nodeType || o === window || seen.size > 3000) return null;
        seen.add(o);
        if (String(o.id) === id && (o.stats || o.statsV2 || typeof o.desc === 'string')) return o;
        for (const key of Object.keys(o).slice(0, 60)) {
          let v;
          try { v = o[key]; } catch { continue; }
          if (v && typeof v === 'object') { const r = find(v, depth + 1); if (r) return r; }
        }
        return null;
      };
      for (let f = k && el[k], i = 0; f && i < 12; f = f.return, i++) {
        const r = find(f.memoizedProps, 0);
        if (r) return r;
      }
      return null;
    };
    const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : String(Number(v)));
    const cards = [];
    const seenIds = new Set();
    for (const a of document.querySelectorAll('a[href*="/video/"], a[href*="/photo/"]')) {
      const m = /\/@([^/?#]+)\/(?:video|photo)\/(\d{8,})/.exec(a.href);
      // Only this creator's own videos (not other people's in "You may like").
      if (!m || m[1].toLowerCase() !== handle || seenIds.has(m[2])) continue;
      seenIds.add(m[2]);
      const tile = a.closest('[data-e2e="user-post-item"]') || a.parentElement || a;
      const it = itemOf(a, m[2]) || itemOf(tile, m[2]);
      const st = { ...(it?.statsV2 || {}), ...(it?.stats || {}) };
      const shownViews = (tile.querySelector('[data-e2e="video-views"]')?.textContent || '').trim();
      const img = tile.querySelector('img');
      const caption = (typeof it?.desc === 'string' && it.desc.trim()) || (img?.getAttribute('alt') || '').trim();
      const pair = (label, v) => (v ? [label, v] : []);
      const music = it?.music && typeof it.music.title === 'string'
        ? [{ title: it.music.title, author: typeof it.music.authorName === 'string' ? it.music.authorName : '', id: String(it.music.id || ''), original: !!it.music.original }] : [];
      cards.push({
        rank: cards.length + 1,
        lines: [caption || `Video by @${handle}`, ...pair('Views', num(st.playCount) || shownViews), ...pair('Likes', num(st.diggCount)), ...pair('Comments', num(st.commentCount)), ...pair('Shares', num(st.shareCount))].filter(Boolean),
        links: [`https://www.tiktok.com/@${handle}/video/${m[2]}`],
        images: [...new Set(pictureUrls(tile).filter((u) => /^https?:/.test(u || '')))].slice(0, 2),
        frames: [],
        meta: { ids: [m[2]], music, user: handle, caption, video: typeof it?.video?.playAddr === 'string' ? it.video.playAddr : '', links: [] },
      });
      if (cards.length >= MAX_CARDS) break;
    }
    if (!cards.length) return alert(`No videos of @${creatorPage} found on this page. Wait for the videos to show (scroll down a little), then click the bookmark again.`);
    const shownName = (document.querySelector('[data-e2e="user-subtitle"]')?.textContent || '').trim();
    sendOne({
      v: 22,
      pageUrl: `https://www.tiktok.com/@${handle}`,
      pageTitle: document.title,
      capturedAt: new Date().toISOString(),
      region: null,
      period: null,
      filters: [],
      audience: '',
      creator: handle,
      creatorName: shownName || null,
      cards,
      extraCards: [],
    });
    return;
  }

  const first = readPage();
  if (first.error) return alert(first.error);
  if (first.menu && window.__socialPulsePulling) return alert('Already pulling your categories. Wait for it to finish, or close the Social Pulse window to stop it.');
  if (first.menu) return pullAll(first);
  sendOne(first.payload);

  // ── One list: open the import page with it ──
  function sendOne(payload) {
    const url = `${ORIGIN}/import.html#${encodeURIComponent(JSON.stringify(payload))}`;
    if (!window.open(url, '_blank')) {
      navigator.clipboard?.writeText(JSON.stringify(payload)).then(
        () => alert(`Your browser blocked the pop-up. The list was copied instead: open ${ORIGIN}/import.html and paste it there.`),
        () => alert('Your browser blocked the pop-up. Allow pop-ups for this site and click the bookmark again.'),
      );
    }
  }

  // ── TikTok One: pull every category you choose, one after another ──
  // A small Social Pulse window opens beside this page (so this page stays visible and keeps working).
  // It lists the categories in this page's menu, ticks the ones you pulled before, and saves each list
  // this page sends it. This page switches the "Select an audience" menu, waits for the list to change,
  // reads it, and moves on. The two talk with postMessage; nothing else on the page is touched.
  function pullAll(start) {
    const w = 480;
    const h = Math.min(screen.availHeight - 40, 820);
    const left = (screen.availLeft || 0) + screen.availWidth - w - 10;
    const win = window.open(`${ORIGIN}/import.html#batch`, 'socialPulsePull', `popup,width=${w},height=${h},left=${left},top=${(screen.availTop || 0) + 10}`);
    if (!win) return sendOne(start.payload);
    window.__socialPulsePulling = true;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const say = (msg) => { try { win.postMessage({ sp: 1, ...msg }, ORIGIN); } catch {} };
    const label = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    const shown = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    // A click as a person makes it: pointer and mouse events at the element's middle.
    const press = (el) => {
      const r = el.getBoundingClientRect();
      const o = { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      const p = { ...o, pointerId: 1, isPrimary: true, pointerType: 'mouse' };
      el.dispatchEvent(new PointerEvent('pointerdown', p));
      el.dispatchEvent(new MouseEvent('mousedown', o));
      el.focus?.({ preventScroll: true });
      el.dispatchEvent(new PointerEvent('pointerup', { ...p, buttons: 0 }));
      el.dispatchEvent(new MouseEvent('mouseup', { ...o, buttons: 0 }));
      el.dispatchEvent(new MouseEvent('click', { ...o, buttons: 0 }));
    };
    // The open menu's choices: short one-line texts that showed up when the menu was pressed, outside the menu
    // box. They are found by their text, not by class names (TikTok's differ from other sites'). Group headings
    // and tooltips are not choices.
    const HEADING = /group[-_]?(label|title|header|name)|optgroup/i;
    const TIP = '[role="tooltip"],[class*="tooltip" i]';
    const ownText = (el) => { for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) return true; return false; };
    const textEls = (menu) => [...document.body.querySelectorAll('*')].filter((el) => ownText(el) && !menu.contains(el)
      && !el.closest('svg,script,style') && !el.closest(TIP) && shown(el) && label(el).length <= 50
      && !(el.innerText || '').trim().includes('\n') && !HEADING.test(`${el.getAttribute('class') || ''} ${el.parentElement?.getAttribute('class') || ''}`));
    // The texts that weren't there before, from the layer holding most of them (the menu's own).
    const layerOf = (el) => { let c = el; while (c.parentElement && c.parentElement !== document.body) c = c.parentElement; return c; };
    const newChoices = (menu, before) => {
      const groups = new Map();
      for (const el of textEls(menu)) if (!before.has(el)) groups.set(layerOf(el), [...(groups.get(layerOf(el)) || []), el]);
      const cats = (g) => g.filter((el) => isCategory(label(el))).length;
      return [...groups.values()].sort((a, b) => cats(b) - cats(a) || b.length - a.length)[0] || [];
    };
    // Where to press to open the menu: what is under its name (the click handler can sit on an inner part, and a
    // press only reaches the element pressed and the ones around it), then its trigger. Never an icon or a "×".
    const strip = stripHtml;
    const named = (el) => `${el.tagName.toLowerCase()}.${(el.getAttribute('class') || '').trim().split(/\s+/).slice(0, 3).join('.')}`;
    const CLOSE = '[class*="close" i],[class*="clear" i],[aria-label*="clear" i],[aria-label*="remove" i]';
    let lastTried = [];
    let lastPopup = '';
    let lastAppeared = [];
    const menuTargets = (menu) => {
      const r = menu.getBoundingClientRect();
      let hit = document.elementFromPoint(r.left + Math.min(r.width / 3, 60), r.top + r.height / 2);
      while (hit && hit.closest('svg')) hit = hit.closest('svg').parentElement;
      const ok = (el) => el && menu.contains(el) && !el.closest(CLOSE);
      const inner = [...menu.querySelectorAll('[class*="trigger" i],[role="combobox"],[aria-haspopup],[class*="selector" i],input')];
      return [...new Set([hit, ...inner, menu.firstElementChild, menu].filter(ok))].slice(0, 5);
    };
    // The box the choices scroll in (a long menu may draw only the rows in view). Some menus hide the browser's
    // scrollbar and draw their own, so a box that hides its overflow counts too, but only inside the menu's layer.
    const scroller = (el, layer = layerOf(el)) => {
      for (let b = el?.parentElement; b && b !== document.body; b = b.parentElement) {
        if (b.scrollHeight > b.clientHeight + 4 && /auto|scroll|overlay/.test(getComputedStyle(b).overflowY)) return b;
        if (b === layer) break;
      }
      for (let b = el?.parentElement; b && b !== document.body; b = b.parentElement) {
        if (b.scrollHeight > b.clientHeight + 4 && b.clientHeight > 40) return b;
        if (b === layer) break;
      }
      return null;
    };
    // Category names on show outside the menu box: an open menu (a long one shows several at once).
    const shownCategories = (menu) => textEls(menu).filter((el) => isCategory(label(el)));
    async function openMenu(menu) {
      // A menu left open by an earlier try would be shut by the press below, so close it first.
      if (shownCategories(menu).length >= 3) {
        closeMenu();
        await sleep(350);
      }
      const before = new Set(textEls(menu));
      const layers = new Set(document.body.children);
      lastTried = [];
      const found = (now) => {
        const layer = layerOf(now[0]);
        const box = scroller(now[0], layer);
        return { box, layer, before, opts: box ? now.filter((el) => box.contains(el)) : now };
      };
      for (const t of menuTargets(menu)) {
        lastTried.push(named(t));
        press(t);
        // Open when category names show up. Other new texts are not enough: when TikTok One shows an error it
        // draws the page afresh, and its texts ("Expand", "Related content" …) count as new too.
        for (let i = 0; i < 20; i++) {
          await sleep(150);
          const now = newChoices(menu, before);
          if (now.filter((el) => isCategory(label(el))).length >= 2) return found(now);
        }
        // Open after all, with its choices there before the press (it didn't close): use them.
        const open = shownCategories(menu);
        if (open.length >= 3) return found(open);
        // A menu of names not known as categories: only from a layer that wasn't on the page before the press,
        // with texts that weren't there either (page parts drawn afresh are not a menu).
        const other = newChoices(menu, before);
        const hadText = new Set([...before].map(label));
        if (other.length >= 2 && !layers.has(layerOf(other[0])) && other.filter((el) => !hadText.has(label(el))).length >= 2) return found(other);
        // Nothing usable opened: keep what did show up for "Details for fixing", and shut it before pressing
        // elsewhere (a second press could close a menu that did open).
        const appeared = textEls(menu).filter((el) => !before.has(el));
        if (appeared.length && !lastAppeared.length) lastAppeared = appeared.slice(0, 30).map((el) => `${named(el)}: ${label(el)}`);
        const layer = [...document.body.children].filter((el) => !layers.has(el) && shown(el)).pop();
        if (layer && !lastPopup) lastPopup = strip(layer.outerHTML).slice(0, 2500);
        closeMenu();
        await sleep(250);
      }
      return { box: null, layer: null, before, opts: [] };
    }
    // Visit every choice of the open menu, scrolling through it when it is long; stops when visit returns true.
    async function eachChoice(menu, opened, visit) {
      for (const el of opened.opts) if (visit(el)) return true;
      if (!opened.opts.length) return false;
      const { box, layer, before } = opened;
      // The rows on show now: new since the menu opened, in the menu's layer (and its scrolling box).
      const rows = () => textEls(menu).filter((x) => (box ? box.contains(x) : layer.contains(x) && !before.has(x)));
      const names = () => rows().map(label).join('|');
      if (box) {
        box.scrollTop = 0;
        box.dispatchEvent(new Event('scroll'));
        await sleep(150);
      }
      let still = 0;
      for (let i = 0; i < 300 && still < 3; i++) {
        const here = rows();
        for (const el of here) if (visit(el)) return true;
        const was = names();
        const top = box ? box.scrollTop : 0;
        const step = Math.max(30, Math.floor((box?.clientHeight || 200) * 0.7));
        if (box) {
          box.scrollTop = top + step;
          box.dispatchEvent(new Event('scroll'));
          await sleep(160);
        }
        // A menu that draws its own scrollbar moves with the wheel; any menu moves to show its last row.
        if (!box || box.scrollTop === top || names() === was) {
          const last = here.sort((a, b) => a.getBoundingClientRect().bottom - b.getBoundingClientRect().bottom).pop();
          if (last) {
            const r = last.getBoundingClientRect();
            last.dispatchEvent(new WheelEvent('wheel', { deltaY: step, deltaMode: 0, bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5 }));
            last.scrollIntoView?.({ block: 'start' });
          }
        }
        await sleep(160);
        still = names() === was ? still + 1 : 0;
      }
      return false;
    }
    // Find a choice by name (scrolling if needed) and bring it into view. A long menu may draw its rows afresh
    // when it scrolls, so the row drawn there now is returned.
    async function reach(menu, opened, name, also = () => true) {
      let hit = null;
      await eachChoice(menu, opened, (el) => (sameName(label(el), name) && also(el) ? (hit = el, true) : false));
      if (!hit) return null;
      hit.scrollIntoView?.({ block: 'nearest' });
      await sleep(150);
      if (!hit.isConnected) hit = textEls(menu).find((el) => (opened.box ? opened.box.contains(el) : !opened.layer || opened.layer.contains(el)) && sameName(label(el), name)) || null;
      return hit;
    }
    async function menuNames(menu) {
      const opened = await openMenu(menu);
      const names = [];
      await eachChoice(menu, opened, (el) => { const n = label(el); if (!names.includes(n)) names.push(n); });
      if (opened.box) opened.box.scrollTop = 0;
      closeMenu();
      return names;
    }
    // Ticked in the menu (menus that keep several choices mark them).
    const isPicked = (el) => {
      for (let c = el, i = 0; c && i < 5; c = c.parentElement, i++) {
        if (c.getAttribute('aria-selected') === 'true' || c.getAttribute('aria-checked') === 'true' || /selected|checked/i.test(c.getAttribute('class') || '')) return true;
        if (c.querySelector?.('input[type="checkbox"]:checked')) return true;
      }
      return false;
    };
    // Switch the menu to a category; '' when done, else what went wrong. In a menu that keeps several
    // choices (it stays open after a pick), the category before is taken off again.
    async function choose(menu, name, previous) {
      const opened = await openMenu(menu);
      const pick = await reach(menu, opened, name);
      if (!pick) {
        if (opened.opts.length) {
          const seen = [];
          await eachChoice(menu, opened, (el) => { if (!seen.includes(label(el))) seen.push(label(el)); });
          lastAppeared = seen.slice(0, 40);
          const holder = opened.box || opened.layer;
          lastPopup = `${opened.box ? `scroll box ${opened.box.scrollTop}/${opened.box.scrollHeight}/${opened.box.clientHeight} ${getComputedStyle(opened.box).overflowY}: ` : 'no scroll box: '}${strip(holder?.outerHTML).slice(0, 2500)}`;
        }
        closeMenu();
        return opened.opts.length ? `"${name}" isn't in the menu.` : "TikTok's category menu didn't open.";
      }
      const box = opened.box || scroller(pick);
      const layer = box || pick;
      press(innermost(pick));
      await sleep(400);
      // Still open after the pick: a menu that keeps several choices.
      if (layer.isConnected && shown(layer)) {
        if (previous && !sameName(name, previous)) {
          const now = { ...opened, box, opts: textEls(menu).filter((x) => (box ? box.contains(x) : opened.layer?.contains(x) && !opened.before.has(x))) };
          const old = await reach(menu, now, previous, isPicked);
          if (old && isPicked(old)) {
            press(innermost(old));
            await sleep(300);
          }
        }
        closeMenu();
      }
      return '';
    }
    // Close an open menu: Escape, then a press on an empty spot of the page.
    function closeMenu() {
      for (const t of [document.activeElement, document.body, document]) t?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
      press(document.body);
    }
    // The deepest element that still holds just the choice's name (its own click handler may sit there).
    const innermost = (el) => {
      for (let c = el; c; ) {
        const kids = [...c.children].filter((k) => label(k) === label(el));
        if (kids.length !== 1) return c;
        c = kids[0];
      }
      return el;
    };
    const debug = (menu, extra = {}) => ({
      menu: strip(menu?.outerHTML).slice(0, 2500),
      pressed: lastTried,
      appeared: lastAppeared,
      popup: lastPopup,
      row: strip(start.row?.outerHTML).slice(0, 1500),
      url: location.href,
      ...extra,
    });
    const sigOf = (p) => p.cards.slice(0, 6).map((c) => c.lines.join('|')).join('\n');

    // ── The videos of the top keywords, not just #1 ──
    // TikTok One's "Related content" shows the videos of the keyword selected in its Keyword list (#1 at first).
    // For each category, #2 … #KEYWORDS are pressed in turn as you would by hand, and each one's videos are read.
    // Every video card carries the keyword it came from (kw). The keyword list itself is read once, as before.
    const KEYWORDS = 5;
    // A keyword card reads "2 / avengersdoomsday / Video views: 179.8M / 0%": its name is the line that isn't a number.
    // (A keyword may end in "view", e.g. "techreview": only a line starting with "Video views" is the count.)
    const kwName = (card) => (card?.lines || []).find((l) => !/^\d{1,3}$/.test(l) && !/^(video )?views?\b/i.test(l) && !/^\S{0,2}\s*\d+(\.\d+)?\s*%$/.test(l)) || '';
    // "Keyword selected: aiteam" above the videos.
    const selectedKw = () => (/keyword selected:?[ \t]*([^\n]+)/i.exec(document.body.innerText || '')?.[1] || '').trim();
    const vidSig = (p) => (p.extraCards || []).slice(0, 4).map((c) => c.lines.slice(0, 3).join('|')).join('\n');
    const withKw = (cards, kw) => cards.map((c) => ({ ...c, kw }));
    async function moreKeywords(payload, category) {
      if (!relatedShown() || videoCount(payload) < 2) return payload;
      const names = payload.cards.slice(0, KEYWORDS).map(kwName);
      const first = selectedKw() || names[0];
      let extra = withKw(payload.extraCards, first);
      let prevVids = vidSig(payload);
      for (let k = 1; k < names.length && !stopped && !win.closed; k++) {
        const kw = names[k];
        if (!kw || sameName(kw, first)) continue;
        say({ type: 'status', category, state: 'keyword', n: k + 1, of: names.length, kw });
        // The card on the page now (TikTok may have drawn the list afresh): the one ranked k + 1, else the (k + 1)th.
        const r0 = readPage();
        const i = r0.payload ? r0.payload.cards.findIndex((c) => c.rank === k + 1) : -1;
        const card = r0.list?.[i >= 0 ? i : k];
        if (!card || !sameName(kwName(r0.payload?.cards[i >= 0 ? i : k]), kw)) continue;
        card.scrollIntoView?.({ block: 'nearest' });
        await sleep(200);
        press(card);
        // Wait for "Keyword selected" to name it and its videos to come in and settle (up to 15 s).
        let got = null;
        let last = null;
        const t0 = Date.now();
        while (Date.now() - t0 < 15_000 && !stopped) {
          await sleep(600);
          const r = readPage();
          if (!r.payload) continue;
          const sel = selectedKw();
          const sig = vidSig(r.payload);
          const picked = !sel || sameName(sel, kw) || sameName(kw, sel);
          if (picked && sig && sig !== prevVids && sig === last && videoCount(r.payload) >= 2) { got = r.payload; break; }
          last = sig;
        }
        if (!got) continue;
        prevVids = vidSig(got);
        extra = extra.concat(withKw(got.extraCards, kw));
        // A short pause between keywords: pressing fast makes TikTok One answer with errors.
        await sleep(500);
      }
      return { ...payload, extraCards: extra.slice(0, 300) };
    }
    // TikTok One's error box ("A system error occurred, please wait and try again") lists a code per error.
    const errorCodes = () => (/system error occur/i.test(document.body.innerText) ? new Set(document.body.innerText.match(/\b20\d{12,}[0-9A-F]{6,}\b/g) || []) : new Set());

    let acked = false;
    let stopped = false;
    let chosen = null;
    const onMessage = (e) => {
      if (e.source !== win || e.origin !== ORIGIN || !e.data?.sp) return;
      if (e.data.type === 'hi') acked = true;
      if (e.data.type === 'pull') chosen = Array.isArray(e.data.categories) ? e.data.categories.map(String) : [];
      if (e.data.type === 'stop') stopped = true;
    };
    window.addEventListener('message', onMessage);
    const finish = () => { window.__socialPulsePulling = false; window.removeEventListener('message', onMessage); };

    (async () => {
      try {
        // The categories in the menu.
        let menu = start.menu;
        const names = await menuNames(menu);
        // The category in the menu, written as in the menu; and the list on screen (that category, or the trending tab).
        const startCat = names.find((n) => sameName(start.payload.audience, n)) || start.payload.audience;
        const startTrend = start.payload.scope === 'trending';
        const current = startTrend ? TRENDING : startCat;
        const hasTrendTab = !!findTabs().trend;
        await sleep(200);
        // Hello until the window has loaded and answers (the dashboard may be waking up).
        for (let i = 0; i < 300 && !acked && !win.closed; i++) {
          say({ type: 'hello', options: names, current, trending: hasTrendTab, debug: names.length ? null : debug(menu, { note: 'no choices appeared when the menu was clicked' }) });
          await sleep(400);
        }
        if (!acked) return;
        say({ type: 'current', payload: start.payload });
        // Wait for the choice (the window may also just import the list on screen and stop).
        while (!chosen && !stopped && !win.closed) await sleep(250);
        if (!chosen?.length) return;
        let prev = sigOf(start.payload);
        // The videos beside the last list read (to spot old ones still on show after an error).
        let prevVids = vidSig(start.payload);
        // The category in the menu now, and whether the trending-topics tab is the one on screen.
        let onScreen = startCat;
        let onTrend = startTrend;
        // Press one of the two tabs and wait for its list (up to 20 s). Null if it didn't come.
        const switchTab = async (toTrend) => {
          const tabs = findTabs();
          const el = toTrend ? tabs.trend : tabs.cat;
          if (!el) return null;
          const was = readPage().payload;
          const sig0 = was ? sigOf(was) : '';
          press(innermost(el));
          let last = null;
          let same = 0;
          const t0 = Date.now();
          while (Date.now() - t0 < 20_000 && !stopped) {
            await sleep(500);
            const r = readPage();
            if (!r.payload) continue;
            const sig = sigOf(r.payload);
            const on = trendOn();
            const tabOk = on === null || on === toTrend;
            if (tabOk && sig !== sig0 && sig === last) return r.payload;
            // The page marks the tab as selected but the list stayed the same for 8 s: take it.
            same = on === toTrend && sig === sig0 ? same + 1 : 0;
            if (same >= 16) return r.payload;
            last = sig;
          }
          return null;
        };
        let n = 0;
        for (const name of chosen) {
          if (stopped || win.closed) break;
          // A short pause between categories: switching fast makes TikTok One answer with errors.
          if (n++) await sleep(1200);
          const knownErrors = errorCodes();
          const isTrend = name === TRENDING;
          say({ type: 'status', category: name, state: 'switching' });
          let payload;
          if (isTrend) {
            // The trending-topics tab: the same list whatever the category, so it is pulled once.
            payload = onTrend ? readPage().payload : await switchTab(true);
            if (!payload) {
              say({ type: 'fail', category: name, error: 'The "trending topics on TikTok" tab didn\'t open or its list didn\'t load in 20 seconds.' });
              continue;
            }
            onTrend = true;
          } else {
            // Categories are read on the first tab: go back to it if the trending tab is on screen.
            if (onTrend) {
              const back = await switchTab(false);
              if (!back) {
                say({ type: 'fail', category: name, error: 'Couldn\'t go back to the "Audiences interested in …" tab.' });
                continue;
              }
              onTrend = false;
              prev = sigOf(back);
              if (sameName(name, onScreen)) payload = back;
            }
            if (payload) {
              // (just read, above)
            } else if (sameName(name, onScreen)) {
              payload = readPage().payload || start.payload;
            } else {
              menu = readPage().menu || menu;
              let problem = await choose(menu, name, onScreen);
              // Once more after a pause (an error box from TikTok One can get in the way of the first try).
              if (problem && !stopped) {
                await sleep(2000);
                menu = readPage().menu || menu;
                problem = await choose(menu, name, onScreen);
              }
              if (problem) {
                say({ type: 'fail', category: name, error: problem, debug: debug(menu, { wanted: name }) });
                continue;
              }
              // Wait for the menu to show the new category and the list to change, then for it to settle.
              let last = null;
              let same = 0;
              const t0 = Date.now();
              while (Date.now() - t0 < 25_000 && !stopped) {
                await sleep(500);
                const r = readPage();
                if (!r.payload) continue;
                const sig = sigOf(r.payload);
                const menuOk = sameName(r.payload.audience, name);
                if (menuOk && sig !== prev && sig === last) { payload = r.payload; break; }
                same = menuOk && sig === prev ? same + 1 : 0;
                // The menu changed but the list stayed the same for 8 s: take it, flagged.
                if (same >= 16) { payload = { ...r.payload, sameAsBefore: true }; break; }
                last = sig;
              }
              if (!payload) {
                const r = readPage();
                say({ type: 'fail', category: name, error: sameName(r.payload?.audience, name) ? 'The list didn\'t load in 25 seconds.' : `The menu didn't change to "${name}".`, debug: debug(r.menu || menu, { wanted: name, menuNow: r.payload?.audience }) });
                continue;
              }
              onScreen = name;
            }
          }
          // The videos beside the list can come in later than the list: when the page has them, wait for them
          // (up to 12 s), with them in view so their pictures load.
          if (relatedShown() && videoCount(payload) < 2) {
            say({ type: 'status', category: name, state: 'videos' });
            relatedHead()?.scrollIntoView?.({ block: 'start' });
            const t1 = Date.now();
            let lastCount = -1;
            while (Date.now() - t1 < 12_000 && !stopped) {
              await sleep(600);
              const r = readPage();
              if (!r.payload || (!isTrend && !sameName(r.payload.audience, name))) continue;
              const n = videoCount(r.payload);
              if (n >= 2 && n === lastCount) { payload = r.payload; break; }
              lastCount = n;
              if (n >= 2) payload = r.payload;
            }
          }
          if ([...errorCodes()].some((c) => !knownErrors.has(c))) {
            // TikTok One's error is often about one part of the page only (some categories show it every time).
            // The list is still kept when it is this category's own: it changed from the one before and holds
            // a fair number of topics. Videos still the same as the last list's are old ones: they are left out.
            await sleep(2000);
            const r = readPage().payload;
            if (r && (isTrend || sameName(r.audience, name)) && sigOf(r) === sigOf(payload)) payload = { ...r, sameAsBefore: payload.sameAsBefore };
            const own = !payload.sameAsBefore && sigOf(payload) !== prev && (payload.cards?.length || 0) >= 5;
            if (!own) {
              const errAt = (document.body.innerText || '').search(/system error occur/i);
              say({ type: 'fail', category: name, error: 'TikTok One showed "A system error occurred" while loading it, so it wasn\'t saved (your earlier pull is kept). Pull it again in a minute.',
                debug: debug(readPage().menu || menu, { wanted: name, menuNow: payload.audience, topics: payload.cards?.length || 0, sameAsBefore: !!payload.sameAsBefore, changed: sigOf(payload) !== prev,
                  videos: videoCount(payload), firstTopics: (payload.cards || []).slice(0, 3).map((c) => c.lines.join(' | ')), errorText: errAt < 0 ? '' : document.body.innerText.slice(Math.max(0, errAt - 150), errAt + 250) }) });
              await sleep(3000);
              continue;
            }
            if (!vidSig(payload) || vidSig(payload) === prevVids) payload = { ...payload, extraCards: [] };
          }
          prev = sigOf(payload);
          prevVids = vidSig(payload) || prevVids;
          payload = await moreKeywords(payload, name);
          // The trending tab's list is saved as its own tag; a category's never counts as the trending tab.
          say({ type: 'list', category: name, payload: { ...payload, audience: isTrend ? onScreen : name, scope: isTrend ? 'trending' : '' } });
        }
        // Put the menu and the tab back where they were.
        if (!sameName(onScreen, startCat) && !win.closed) {
          menu = readPage().menu || menu;
          await choose(menu, startCat, onScreen);
        }
        if (onTrend !== startTrend && !win.closed) await switchTab(startTrend);
        if (shownCategories(menu).length >= 3) closeMenu();
        say({ type: 'done' });
      } catch (err) {
        say({ type: 'error', error: String(err?.message || err) });
      } finally {
        finish();
      }
    })();
  }
})();
