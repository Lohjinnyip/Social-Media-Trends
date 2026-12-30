# Malaysia Social Pulse

A live dashboard with three tabs. **Videos** holds the trending videos and *This week*, across the full width. **Trends & News** holds the sounds, hashtags and Google searches side by side (the same height, each list scrolling inside), with the news under them. **👀 Watching** holds the videos you saved with ☆ Save and the hashtags, topics and sounds you pinned with ☆, with a count on the tab.

It shows:

- **Trending videos in Malaysia** from TikTok, Instagram (Reels) and Facebook, ranked by how fast they are gaining views.
- **The music and sounds used** in those videos: licensed tracks and original sounds (voiceovers, SFX, remixes), how many trending videos use each one, and audio previews where TikTok provides them.
- **YouTube's official Malaysia trending chart**, including Shorts, plus Malaysia's trending music videos. Free.
- **Trending hashtags**: TikTok Creative Center's official Malaysia ranking, plus hashtags found in the current trending videos.
- **Trending Google searches in Malaysia**. Free, no key.
- **Latest Malaysian news** from Google News MY (English and Bahasa Malaysia), Free Malaysia Today, Malay Mail, New Straits Times and Bernama. Each headline shows the outlet that published it (for Google News, the outlet behind the story, e.g. The Star or Harian Metro), with a colour of its own. Chips above the list show one outlet's headlines; outlets with a single headline share an *Other outlets* chip. **By outlet** puts each outlet's latest headlines in a column of their own.

All data refreshes automatically on the server and is pushed to open browsers in real time. You never need to reload the page.

## Quick start

```bash
npm install
cp .env.example .env    # then add your APIFY_TOKEN
npm run check           # verifies your keys (no paid scrapes)
npm start               # http://localhost:3000
```

News and Google Trends work immediately with no keys. Other panels show setup instructions until a provider is configured.

## Sign-in

Online, the whole dashboard is behind a sign-in page: one username and password, yours, with no sign-up.

- The username is `LOGIN_USERNAME` and the password is `REFRESH_PASSWORD`. Set both in Render → your service → **Environment**. Forgot them? They're shown there.
- On a public host (Render, or `NODE_ENV=production`) the site stays closed until both are set; the sign-in page says what is missing. On your own computer it is open unless you set both in `.env`.
- Signing in keeps you signed in for 30 days in that browser, also across server restarts. While signed in, refresh, import, tags, remove and pins don't ask for the password. **Sign out** is at the top right. Changing the username or password (or `SESSION_SECRET`, optional) signs every browser out.
- The import page the bookmark opens (`/import.html`) is reachable without signing in, because it shows nothing of the dashboard: saving still needs your session or the password.
- After 30 wrong sign-ins (from anyone) within 15 minutes, new sign-ins wait 15 minutes. Browsers already signed in are not affected.

### View-only share links

**🔗 Share** (top right, signed in) makes a link like Google Drive's "anyone with the link can view": whoever opens it sees the whole dashboard (videos, lists, This week, history charts, the Watching panel, Excel downloads) without your username or password. They can't refresh, import, tag, remove or pin; those buttons are hidden for them and the server refuses them anyway. The header shows **👁 View only**.

- Name each link after who has it. **Turn off** stops that link at once, and anyone who opened it loses access on their next load.
- The list of links is saved with the imports (so the backup keeps it), but it holds only each link's id: a working link also needs the server's secret, derived from `REFRESH_PASSWORD` (and `SESSION_SECRET`, if set). Changing the password turns every link off; make new ones afterwards.
- A viewer stays in for 30 days in that browser, as long as the link is on. Opening your own link while signed in keeps you signed in as the owner.

## Free vs paid sources

| Source | Cost | Key needed |
|---|---|---|
| Malaysian news (RSS) | Free | No |
| Google Trends: trending searches in Malaysia | Free | No |
| YouTube: official Malaysia trending chart + trending music | Free (10,000 quota units/day, about 250 used) | `YOUTUBE_API_KEY` |
| TikTok / Instagram / Facebook via Apify | Paid per result; Free plan gives $5/month | `APIFY_TOKEN` |

### Get a free YouTube API key (about 5 minutes)

1. Go to https://console.cloud.google.com/ and sign in with any Google account.
2. Create a project: click the project picker at the top → **New project** → name it, e.g., `social-pulse` → **Create**.
3. Enable the API: open https://console.cloud.google.com/apis/library/youtube.googleapis.com and click **Enable**.
4. Create the key: **APIs & Services → Credentials → Create credentials → API key**. Copy it.
5. Recommended: click the key → **API restrictions → Restrict key → YouTube Data API v3** → Save.
6. Put it in `.env` as `YOUTUBE_API_KEY=...`, then run `npm run check` and `npm start`.

No billing account or card is needed. If you go over the free quota, requests just fail until the next day.

### Free TikTok?

There is no free, official TikTok API for trending videos. TikTok's Research API is limited to approved academics, and its Display API only returns your own videos. Running a hidden browser to scrape TikTok is against TikTok's terms, so it isn't included. Free alternatives:

- **Import from Creative Center (free):** TikTok's Creative Center lists Malaysia's trending hashtags, songs, creators and videos. The dashboard gives you a **📥 Send to Social Pulse** bookmark that copies the list you're viewing into the dashboard. See [Import TikTok trends](#import-tiktok-trends-free) below.
- YouTube Shorts and YouTube's trending music cover much of the same short-video and music trends.
- Apify's Free plan ($5/month) can run TikTok on its own. Set a long `SOCIAL_REFRESH_MINUTES` and use `npm run check` to see the cost.

### Import TikTok trends (free)

1. On the dashboard, click **📥** on the *TikTok import* chip, or **How to import TikTok trends** in the hashtags panel.
2. Show your bookmarks bar (Ctrl+Shift+B) and drag **📥 Send to Social Pulse** onto it. You only do this once.
3. Each day, open a Creative Center list (Hashtags, Songs, Creators or Videos), set the region to **Malaysia**, and press *View more* until the whole list shows. With a TikTok One account, its *Insight Spotlight → User insight* page (Malaysia) also works: one click imports its topic list and the trending videos beside it.
4. Click the bookmark. A tab opens showing what was imported, and the dashboard updates live. Repeat for each list.

**Pull all your TikTok One categories at once.** On TikTok One (the page with *Select an audience*), the bookmark opens a small Social Pulse window beside the page instead of a tab. It lists the categories in that menu and ticks the ones you pulled before (or chose last time), and waits: change the ticks if you like, then press **Pull**. The TikTok page then switches the menu to each category in turn, waits for the list to change, reads it and sends it; the window saves each one and shows ✓ or ⚠ per category, then puts the menu back. **Stop** ends it after the current category; **Only …** imports just the list on screen. If the menu can't be opened by the bookmark (TikTok changed its page), the window says so, still offers the list on screen, and shows *Details for fixing* to send on. Needs bookmark version 19. It finds the category box by its name (one of TikTok One's categories, never the country box), presses what is under that name, recognises the choices by the text that appears (not by class names), scrolls through long menus (also ones that hide the scrollbar and move only with the mouse wheel), and in a menu that keeps several choices takes the earlier category off. It also reads a category shown inside a read-only text box. If it still can't find the category box, it imports the list on screen as one pull and saves that part of the page with the last import in the backup, so it can be fixed. After each list it waits up to 12 seconds for the *Related content* videos (they load later than the hashtags), and reads pictures that haven't loaded yet; if videos are shown but can't be read, that part of the page is saved the same way. It takes the videos from the *Related content* column (cards that say "Views"), not other pictures on the page. If TikTok One shows its "A system error occurred" box while a category loads, that category isn't saved, so the earlier pull is kept; it pauses a moment between categories, as switching fast brings those errors on. The server keeps a short note per category of what was read beside the list (`readByTag` in the backup), to see why a category has no videos.

**The "trending topics on TikTok" tab.** Above the keyword list, TikTok One has two tabs: *Audiences interested in 'Games'* (the category in the menu) and *Audiences interested in trending topics on TikTok*, whose list is the same whatever the category. The pull window offers it once, as **📈 Trending topics on TikTok** (ticked until it has been pulled once). It is pulled after the categories: the bookmark presses that tab, waits for its list, reads it and its top 5 keywords' videos, saves them as the tag **Trending on TikTok** (never as a category), then presses the first tab again. If you start on that tab, categories are read after going back to the first tab, and the tab and menu are put back at the end. A list imported with *Only …* while that tab is on screen is saved as *Trending on TikTok* too, when the page marks which tab is selected. Needs bookmark version 19.

**The videos of the top 5 keywords.** *Related content* only shows the videos of the keyword selected in the *Keyword list* (#1 at first). So in each category, after reading the list and #1's videos, the bookmark presses keywords #2 to #5 in turn, as you would by hand, waits for *Keyword selected* to name each one and its videos to load (up to 15 seconds), and reads them: about 5 × 28 videos per category instead of 28, which adds roughly 15–25 seconds per category. The window shows "Videos of keyword 3 of 5: …" while it works and "+ 140 videos of 5 keywords" when saved. Each video keeps the keyword it came from (`keyword`); its card in *Trending videos* shows it (🔑 aiteam · 🏷 Games). A video shown for two keywords is saved once, with the first. Needs bookmark version 18 or later (`KEYWORDS` in `public/tiktok-bookmarklet.js` sets how many).

**↻ Pull all** (top right) has a tick box per platform: **TikTok** opens TikTok One in a new tab (then click the bookmark there) and links the Creative Center hashtags and music pages; **Instagram** and **Facebook** are pulled by the server when connected (Apify, paid; greyed out with the reason otherwise); **YouTube** and **News & Google Trends** are pulled by the server for free. Your ticks are remembered.

Click an imported video's picture to play it in the dashboard. The pop-up also links to the creator's TikTok page and to the video on TikTok. Beside the player it lists the caption, hashtags, sound and creator, each with a copy button (click one hashtag to copy just that one; **Copy everything** copies all of it). Each hashtag shows how popular it is in the lists you've pulled (its rank and views among TikTok One's topics or Creative Center's hashtags, per audience tag) and how many dashboard videos use it. TikTok One doesn't give a video's sound, so for imported videos it's left out. The bookmark sends whole captions (up to 2,200 characters) from version 6; from version 8 it takes them from the page data, so captions the card prints over several lines keep every paragraph (the server only uses that text if it contains the line the card shows). From version 7 it also sends the link to each video's file (TikTok One's `videoLink`). The pop-up plays that file in its own player, through `/api/media`, so it works even where TikTok's embed player refuses to play. The link is signed and stops working after about a day; then the pop-up falls back to TikTok's embed player and says so.

How it works:

- The bookmark only reads the list already on your screen, and for *pull all* it switches the *Select an audience* menu and presses the top keywords as you would by hand. It doesn't log in, call TikTok's servers or run in the background; closing the Social Pulse window stops it.
- It opens `/import.html` on your dashboard with the list attached, and that page saves it to `data/tiktok-import.json`. Imports survive restarts.
- Imported hashtags and creators appear in the hashtags panel (each list shows its top part; *Show all* opens the rest). Songs appear under *Sounds & music*, with "original sound" entries filed under *Original / SFX*. Videos appear in the TikTok video grid.
- **Movement since the previous pull.** Hashtags, topics and songs are compared with the same list (and the same tag, e.g. *Games*) from the last pull on an earlier day, read from the monthly archive. Chips show **NEW**, **▲ n** or **▼ n**, where places are counted among the items on both lists, so an item rises only by passing others. Each list shows "vs 17 Dec: 12 new · 3 ▲ · 5 ▼ · 4 dropped" (hover for the dropped names), and *New / Rising / Falling* filters the TikTok lists. This needs the gist backup (`GITHUB_TOKEN`), and starts once a list has been pulled on two different days.
- **Daily reminder.** A bar under the status strip lists the TikTok pulls not done today (Malaysia time): TikTok One topics, Creative Center hashtags, and the Commercial Music Library when it was saved for a region other than Malaysia or is over a week old. It also lists watched items that are new, moved 3+ places or dropped out. ✕ hides it until the next day.
- **History of an item.** Click a hashtag or topic chip (or 📈 beside a music-library song) for its place day by day over the last 4 weeks: one line per list and tag it was on, place 1 at the top, a gap on days it wasn't on the list, dashes across days the list wasn't pulled. *Show as a table* lists the same. Ctrl+click a chip still opens TikTok. History comes from the monthly archive, so it needs `GITHUB_TOKEN`, and a day counts only if that list was pulled that day.
- **This week.** A panel under the videos compares each list's (and tag's) first and last pull of the last 7 days: biggest climbers and fallers (2+ places, counted among the items on both pulls), most consistent (on the most pulls, then best average place), new arrivals and dropped out. Pick the list (topics, hashtags, music library) and a category. It needs the same list pulled on two different days.
- **This week → Top posts.** The week's best TikTok, Instagram and Facebook posts, side by side: most viewed, or most likes + comments, and by default only posts published in the last 30 days (hashtag searches bring back old posts too). Each post appears once, with the biggest numbers it reached and what found it (the TikTok One category, or the Instagram/Facebook hashtag or account). **⬇ Excel** downloads every post of the week shown. TikTok's come from the TikTok One imports in the archive; Instagram's and Facebook's from a week of Apify pulls that the server keeps with the imports (in the gist backup, not the daily archive).
- **Watchlist.** Pin a hashtag or topic with **☆ Watch** in its pop-up, or a sound with ☆ in its row. The *Watching* panel shows where each is now (place and movement per list, or "not in the current lists", or "dropped out of …"). Pins are saved with the imports, so the backup keeps them; up to 200.
- **Saved videos.** **☆ Save** under a video card (or in its pop-up) keeps a copy of the card in *Watching → Saved videos* until you remove it, even after the video drops out of the trending lists or is removed with 🧹. While it is still trending the card shows its newest numbers; after that, the numbers from when it was saved. TikTok and Facebook pictures can expire after a while: the card then shows the caption instead, and the video still plays and opens. Saved with the imports (so the backup keeps them); up to 500. Saving a video also follows its sound and its first five hashtags (leaving out #fyp-style ones) in the panel below, each marked "From saved video: …" (up to 1,000 of these, apart from the 200 you can pin by hand); removing the video unfollows those, unless another saved video uses them or you pinned them yourself. The **All / TikTok / Instagram / Facebook / YouTube** bar at the top of the tab filters both. The hashtags, topics and sounds can be shown **By video** (a box per saved video with its sound and hashtags, "Also in N other saved videos" on shared ones, and a box for what you pinned yourself; the box title plays the video) or **By type** (Sounds, Hashtags and Topics sections, the ones shared by the most saved videos first).
- **Downloads.** **⬇ Excel** in *Sounds & music* and *Trending hashtags* saves what the panel shows with its current filters, every row (not just the top part), as an .xlsx file (opens in Excel or Google Sheets) with a fixed header row, filter arrows, fitted columns, numbers as numbers and clickable links. Hashtags has a *List* column (trending hashtags, TikTok One topics, in trending videos) with category, place, views, posts, movement and when it was pulled.
- Each list type keeps its latest import.
- The bookmark sends raw text and links. The dashboard does the parsing in `server/providers/tiktokImport.js`, so if TikTok changes its page, that parser can be fixed without reinstalling the bookmark. The last raw capture is kept in the same file to help with that.
- If `REFRESH_PASSWORD` is set, importing asks for it too. The import page remembers it in that browser after it works once.

#### Importing into the online dashboard

A bookmark sends to the dashboard it was dragged from. For the online dashboard, open its import pop-up and drag that button in too: it is named **📥 Send to Social Pulse (online)** so it doesn't get confused with your local one.

- Set `REFRESH_PASSWORD` on the host. Online, importing is off until it is set.
- Free hosts such as Render's free plan wipe their disk on every restart, redeploy and sleep, which would delete your imports. To keep them, set `GITHUB_TOKEN` on the host and the dashboard keeps a copy in a private GitHub Gist, which it reads back when it starts:
  1. On GitHub, open **Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate new token (classic)**.
  2. Name it "Social Pulse backup", choose **No expiration** (or a date you'll remember), tick only **gist**, and generate it.
  3. In Render, open the service → **Environment** → add `GITHUB_TOKEN` with the token. The site restarts on its own.
  4. After the first import, the server log shows the gist's id. Setting it as `GIST_ID` is optional; it only saves a lookup at startup.
  5. Running the dashboard on your computer too, with the same token? Set `BACKUP_NAME=local` there and leave its `GIST_ID` empty (or set it to the local gist's id). Its gists are then titled "Social Pulse (local): …", so the local and online dashboards keep separate backups and archives instead of overwriting each other's.
- `npm run check` tests the token. The import page warns when an online import has no backup.
- The copy to GitHub (about 2 MB) takes a few seconds, so it runs after the import is saved on the server: the import page says "Imported" at once, then "✓ Saved to your backup" when the copy is done. The copy waits until saves stop for 15 seconds (2 minutes at most), so a whole *Pull all* is one copy, not one per category: GitHub allows only 100 gist updates an hour per account (each copy is two: the backup and today's archive file), and the local and online dashboards share that hour when they use the same token. If GitHub refuses a copy ("API rate limit exceeded"), the import page says so and the server tries again by itself when the limit lifts; a server that restarts with newer data than its backup sends it at startup. When Render stops the server, it finishes the copy first.
- Pulls stack instead of replacing each other, and each is tagged with TikTok One's audience category (the first menu under *Select an audience*, e.g. "Games"). A new pull of a tag replaces that tag's earlier pull; other tags stay for a week. Untagged pulls stack until the day ends (Malaysia time). The import page shows the tag it read and lets you change it (`POST /api/import/tiktok/tag`). The dashboard groups topics by tag, and its 🏷 buttons and video menu show one tag at a time. Earlier days stay in the backup's history. Needs bookmark version 5.
- To see what the backup holds, open the **📦 Backup** tab (or the **📦 See saved backup** button in the import pop-up; `/backup.html` now opens the tab). Today opens at once from the server's own copy, with no call to GitHub. **📅 Earlier days** reads the list of saved days from GitHub, and picking one reads that day only (`/api/import/backup/days`, `/api/import/backup?day=YYYY-MM-DD`). Its **TikTok / Instagram / Facebook / YouTube** buttons switch platform. Videos show as the dashboard's cards (play, ☆ Save; 48 at a time), and TikTok's topics, hashtags, songs and creators and YouTube's music chart as lists; **Download** saves the day as JSON. Since 21 Dec 2026 the backup also keeps every Instagram, Facebook and YouTube video the dashboard sees each day (and YouTube's music chart), each with its newest numbers and the best place it reached that day (`server/dayLog.js`, `platformDays` in the backup; the backup itself holds YouTube's today and yesterday and Instagram's and Facebook's last 5 pull days, the monthly archive every day). YouTube is read every 30 minutes, so its pulls are saved to GitHub only when they bring videos not yet seen that day, else at most every 3 hours. Recent days are read from the gist's history (its newest 500 saves). Every day is also kept in a monthly archive: one more private gist per month, "Social Pulse: TikTok imports archive · 2026-12", with one file per day. Older days are read from there, so they never run out. Days saved before the archive existed are copied into it when the server starts.
- **🏷 Tags on every platform** (the menu next to the platform tabs in *Trending videos*): TikTok's pulls (category, *Trending on TikTok*, *@creator*), Instagram's and Facebook's source (the hashtag or account the pull found the post with, e.g. *#viralmalaysia* or *@worldofbuzz*), and YouTube's category (*Music*, *Gaming*…). The menu lists the tags of the platform tab you're on (all of them, grouped, on *All*). Picking an Instagram, Facebook or YouTube tag switches to that platform's tab; a TikTok tag narrows TikTok only, as before. Each Instagram, Facebook and YouTube card shows its tag under the caption.
- **＋ Follow** on a card (signed in only): **Instagram** and **Facebook** add the account or page to the ⚙ Apify lists (pulled on the pull days, at no extra cost: they share one total, so each gets fewer posts; at most 10). **YouTube** follows the channel: its 8 newest uploads are read with the chart, again every 2 hours (free, about 2 quota units a channel; at most 20). **TikTok** adds the creator to a list (at most 30) shown under *TikTok lists to update* until pulled that day, with a link to their page: open it, scroll to load the videos you want, and click the 📥 bookmark there. It reads the videos on screen (plays, likes, comments and shares when TikTok's page holds them, else the play count shown) and saves them as the tag *@creator*; importing a creator's page also follows them. **⭐ Followed creators** in the 🏷 menu shows only the creators you follow, on every platform. Click **★ Following** to stop. The YouTube and TikTok lists are kept with the imports (`follows`, in the backup). Needs bookmark version 20 for TikTok creator pages.
- **📅 Posted when** (next to the sort menu in *Trending videos*): *Past 7 days* or *Past 30 days* shows only the videos posted since then, so the old viral posts a hashtag search brings back drop out. The count shows how many of the total are left (e.g. 77 of 586), and the choice is remembered in that browser. TikTok One imports carry no date, so a TikTok video's date comes from its id (the first part of the number is the time it was posted); the card shows it too (“64d ago”). Facebook hashtag results have no date at all and always show. *🧹 Remove* then takes off only the videos shown.
- To clear old videos off the dashboard, choose a platform tab (and a TikTok tag, if you like) and press **🧹 Remove** in *Trending videos*. With a tag chosen, only that tag's TikTok videos go; otherwise every video in the tab. It needs `REFRESH_PASSWORD`. The videos stay in the saved JSON and the backup (faded in the 📦 Backup tab). A later pull of the same video shows it again, and **↩ Restore** brings back everything removed. Removals are forgotten after 30 days.
- To get rid of a tag (e.g. one typed by mistake), pick it in the tag menu of *Trending videos* and press **✕ Remove tag**. It needs `REFRESH_PASSWORD`. The tag comes off every pull that has it; the pulls stay, untagged, until your next untagged pull of the same list replaces them.

## Where the data comes from

TikTok, Instagram and Facebook have **no official API that returns "trending videos in a country"**:

| Platform | Official API reality | What this app uses |
|---|---|---|
| TikTok | Research API is limited to approved academics. Display API only returns your own videos. | Apify `clockworks/tiktok-scraper`: searches Malaysian queries and hashtags from a Malaysian proxy for the last 24h, sorted by likes. Returns full music metadata. Apify `automation-lab/tiktok-trends-scraper` adds Creative Center Malaysia hashtags and Explore sounds. |
| Instagram | Graph API hashtag search needs a Business account and returns no music info. Limited to 30 hashtags per week. | Apify: Reels from hashtags (`apify/instagram-hashtag-scraper`, `IG_HASHTAGS`) and the newest Reels of chosen accounts (`apify/instagram-reel-scraper`, `IG_PAGES`), with song and artist. Graph API is supported as a fallback. |
| Facebook | Graph API only reads pages you manage, unless your app has *Page Public Content Access*. | Apify: posts from a list of Malaysian pages (`apify/facebook-posts-scraper`, `FB_PAGES`) and public posts with chosen hashtags (`apify/facebook-hashtag-scraper`, `FB_HASHTAGS`). Photo and text posts are kept too; videos come first. Graph API is supported as a fallback. |
| News | — | Free RSS feeds. A `NEWSAPI_KEY` is optional. |

One Apify token covers all three platforms: sign up at [console.apify.com](https://console.apify.com) and copy it from *Settings → API & Integrations*.

### Cost

Apify charges **per result** (prices read 2026-11-22). Rates on the Free plan / Starter plan:

| Actor | Price per result |
|---|---|
| TikTok videos (`clockworks/tiktok-scraper`) | $0.0037 / $0.003, plus $0.0013 / $0.001 for each add-on. This app uses two: the Malaysia location and the 24h date filter. |
| TikTok trends (`automation-lab/tiktok-trends-scraper`) | $0.05 per sound run + $0.0062 per sound, $0.002 per Creative Center hashtag |
| Instagram Reels by hashtag (`apify/instagram-hashtag-scraper`) | $0.0026 / $0.0023 |
| Instagram Reels by account (`apify/instagram-reel-scraper`) | $0.0026 / $0.0023, plus $0.001 a run |
| Instagram video files the hashtag search left out (`apify/instagram-scraper`, `IG_FILL_VIDEOS`) | $0.0027 / $0.0023 per Reel looked up |
| Facebook posts by page (`apify/facebook-posts-scraper`) | $0.005 / $0.004, plus $0.001 a run and $0.002 / $0.001 for the date filter |
| Facebook posts by hashtag (`apify/facebook-hashtag-scraper`) | $0.005 |

The post counts (`IG_HASHTAG_POSTS`, `IG_PAGE_POSTS`, `FB_PAGE_POSTS`, `FB_HASHTAG_POSTS`) are totals per pull: each is shared out over its list, and the Apify run is capped at it (Apify's `maxItems`), so that's what you pay for. The older per-item settings `IG_RESULTS_LIMIT` (per hashtag) and `FB_RESULTS_PER_PAGE` (per page) still apply when the totals aren't set.

Estimated monthly cost with the default result counts, worst case:

| Social refresh every | Free-plan prices | Starter prices |
|---|---|---|
| 30 min | ~$650 | ~$525 |
| 3 h | ~$113 | ~$93 |
| 6 h | ~$59 | ~$49 |
| **12 h (default)** | **~$33** | **~$28** |
| 24 h | ~$19 | ~$17 |

`npm run check` prints the estimate for your exact `.env`, and the server logs it on startup. Other ways to keep cost down:

- Results are cached in `data/cache.json`, so restarting the server does **not** re-scrape while the cache is fresh. With the gist backup (`GITHUB_TOKEN`), the paid sources' last results are kept there too, so a host that wipes its disk on restart (Render) doesn't pay for them again either.
- A manual "↻ refresh" on a paid source is throttled to once every 2 min. Each click costs one refresh.
- Lower `TIKTOK_RESULTS_PER_QUERY`, the post totals above, or the number of queries.
- Set a monthly usage limit in Apify (*Settings → Usage & Billing*) as a hard cap.
- Use the token for fewer platforms with `APIFY_SOURCES` (for example `APIFY_SOURCES=instagram`).

**Fixed pull days:** `SOCIAL_DAYS=mon-fri` (or `mon,wed,fri`, or `daily`) with `SOCIAL_TIME=09:00` pulls TikTok, Instagram and Facebook (whichever use Apify) once a day on those days, Malaysia time, instead of every `SOCIAL_REFRESH_MINUTES`. A server that was asleep at that time (Render's free plan sleeps when nobody visits) pulls when it next wakes, unless the next pull is under 4 hours away. On Render the dashboard keeps itself awake: every 10 minutes it visits its own `/healthz` (Render sets `RENDER_EXTERNAL_URL`; `KEEP_AWAKE=off` turns it off). It does this only from 7 am to 1 am Malaysia time (`KEEP_AWAKE_HOURS=7-1`; `0-0` means all day), so it sleeps overnight and uses about 560 of Render's 750 free instance hours a month, which every free service on the account shares, instead of all of them. A sleeping server can't wake itself: the GitHub Action in `.github/workflows/wake.yml` visits it at about 7 am and 8 am (GitHub often runs it hours late), trying for up to 10 minutes and noting on the run's page what the site answered when it wasn't "ok", and any visit to the site wakes it too (it takes 30-50 s to start). GitHub pauses scheduled Actions in a repository with no pushes for 60 days; Actions → Wake the site → Enable workflow turns it back on. A failed pull is tried again an hour later, at most 3 times. The ↻ button still pulls at any time (each click is paid for).

**Instagram and Facebook on Apify's free plan ($5/month):** set `APIFY_SOURCES=instagram,facebook`, `SOCIAL_DAYS=mon-fri`, and each of the four post totals to `5`. That's 20 posts a weekday (10 Instagram Reels, 10 Facebook posts; about 100 a week), about $0.08 a pull, $0.40 a week, under $2 a month. Refresh intervals are capped at 24 days.

**Card pictures that last:** Instagram's and Facebook's picture links expire about 4 days after a pull, but posts stay on the dashboard longer (stacked under later pulls, in the 📦 Backup tab, saved videos). So when a post is pulled the server keeps a small copy of its picture (360 px wide, about 18 KB, made with the `sharp` package), served from `/api/pic/<id>` (`server/pictures.js`). The copies are kept for the newest 8 pull days, and for saved videos while they're saved, on disk (`data/pictures/`) and in a private gist of their own, "Social Pulse: card pictures", which is read back when the disk has been wiped. Without `sharp` (or GitHub) cards use the CDN links as before.

**About 100 Instagram and Facebook videos without paying for more:** when a pull brings fewer than 100 posts, Trending videos adds the posts of the pulls before it, a whole day at a time, going back up to 4 pull days and never past a week (`stacked()` in `server/dayLog.js`). They come after the newest pull's posts (whatever the sort), each marked with the day it was pulled (📅 Sat 19 Dec), with its numbers from then. YouTube shows the chart's top 100 (free: the server already reads 200).

**⚙ Apify settings in the dashboard:** the **⚙ Apify** button changes the Instagram and Facebook hashtags, accounts, pages and post counts, the pull days and time, and whether Apify pulls Instagram and Facebook, without touching `.env` or Render. The page shows the estimated price per pull and per month as you type, and this month's Apify spend. Saving needs `REFRESH_PASSWORD` (or being signed in), and view-only links don't see the button. Only what you changed is saved, with the imports, so it's in the gist backup and survives Render's restarts. Everything else still comes from the env, and **Reset to defaults** goes back to it. Changes apply to the next pull; switching a platform on pulls it straight away. Each post count is capped at 50 and each list at 10. TikTok isn't in the panel (through Apify it costs about $0.50 a day, and the bookmark brings its data free); whether Apify pulls TikTok stays with `APIFY_SOURCES`. `APIFY_TOKEN` stays in the env and is never shown or stored by the dashboard.

Under each platform, **How each did · last 7 days** lists every hashtag and account: pulls, different posts it brought, how many were published this week, and its best post. It flags the ones that came back empty (with Apify's reason, e.g. a private or misspelt account) and those that only bring old posts, so you can see which to swap.

Under that, **Found by hashtags** lists the accounts (Instagram) and pages (Facebook) the week's hashtag searches found that aren't followed yet, the most popular first (a post older than this week counts a tenth, so an account going viral now ranks above one that did a month ago). **+ Follow** adds one to the Accounts / Pages box; **Save** keeps it, and from the next pull its newest posts come in. So the hashtags find accounts, and the accounts bring their fresh posts. Facebook's hashtag search isn't limited to Malaysia, so open a page before following it.

**Spending warning:** signed in as the owner, a banner shows once Apify's spend this month passes 80% of your Apify monthly limit (e.g. $4 of $5), and turns red at the limit, when Apify stops and Instagram and Facebook stop updating. It says when Apify's month starts again (Apify counts from your sign-up day, not the 1st). ✕ hides it until it gets worse or the month starts again. View-only links never see it.

News is free and refreshes every **3 min** (`NEWS_REFRESH_MINUTES`).

## How "trending" is calculated

Each video gets a score of weighted engagement (views + 8×likes + 15×comments + 25×shares) divided by `(hours since posted + 2)^1.3`. A video posted 2 hours ago with 300K views ranks above a 3-day-old video with 2M. The 🔥 figure on each card is views per hour. You can also sort by most views, most likes or newest.

## About "sound effects"

No platform exposes sound effects as a separate field. Each video has one audio track: either a **licensed song** or an **original sound**. Original sounds are what creators use for SFX, voiceovers and remixes. The *Original / SFX* filter in the Sounds panel shows those. Click a sound to open its TikTok or Instagram audio page and see every video using it.

## Configuration

Every setting is documented in [`.env.example`](.env.example). The most useful ones to tweak:

- `TIKTOK_SEARCH_QUERIES` / `TIKTOK_HASHTAGS`: what "Malaysian content" means for TikTok.
- `IG_HASHTAGS`: Instagram hashtags to pull Reels from.
- `FB_PAGES`: Facebook pages to watch. Viral/media pages work best.

## Project layout

```
server/
  index.js            Express server: scheduler, cache, SSE live stream, media proxy
  trendMoves.js       Day-on-day movement of the TikTok lists (NEW / up / down), from the monthly archive
  history.js          Day-by-day history of the same lists: item charts and the week's summary
  auth.js             Sign-in for the whole site (LOGIN_USERNAME + REFRESH_PASSWORD, signed cookie)
  config.js           Reads .env
  apifySettings.js    The ⚙ Apify panel's settings: saved changes on top of .env, and the price estimate
  postLog.js          A week of Instagram and Facebook posts: Top posts, and how each hashtag and account did
  providers/
    apify.js          Starts an Apify actor and waits for its dataset
    tiktok.js         Trending videos + Creative Center trends
    tiktokImport.js   Parses lists sent by the Creative Center import bookmark
    gistBackup.js     Keeps a copy of the imports in a private GitHub Gist (optional)
    instagram.js      Reels via Apify, or Meta Graph API fallback
    facebook.js       Page videos via Apify, or Meta Graph API fallback
    youtube.js        YouTube Data API: Malaysia trending chart + music
    searchTrends.js   Google Trends "trending now" RSS for Malaysia
    news.js           Malaysian RSS feeds (+ optional NewsAPI)
    util.js           Normalisation + trend scoring
public/               Dashboard (vanilla JS, no build step)
```

### API

- `GET /api/state`: current snapshot (videos, sounds, hashtags, news, source status). Built once per change and sent compressed (brotli or gzip); at the most data it is about 2.5 MB, or about 190 KB compressed.
- `GET /api/stream?v=2`: Server-Sent Events. Emits a small `changed` notice whenever anything changes; the page then downloads `/api/state`, and a tab in the background waits until it is looked at again. Without `?v=2` (pages opened before this change) it emits the whole `state` instead.
- `POST /api/refresh/:source`: `news`, `searchTrends`, `youtube`, `tiktok`, `instagram`, `facebook`, `tiktokTrends` or `all`. Send `{"password": "..."}` as JSON when `REFRESH_PASSWORD` is set. On a public host (Render, or `NODE_ENV=production`) this is off until it is set.
- `POST /api/login` `{"username", "password"}`, `POST /api/logout`, `GET /api/session`: sign-in. Every other path needs a session when sign-in is on, except `/login.html`, `/import.html` and `/healthz`; changes (`POST`) also accept `{"password"}` as before.
- `GET /api/apify-settings`: the ⚙ Apify panel's values, the env's values, what was changed, limits, estimate, this month's Apify spend and how each hashtag and account did. `POST /api/apify-settings/estimate` `{"values"}` prices values without saving; `POST /api/apify-settings` `{"values"}` or `{"reset": true}` saves (needs the password). Owner only.
- `GET /api/history?kind=tag|sound&key=`: one item's place per day over the last 4 weeks. `kind=sound` takes the song's id key (`id:…`).
- `GET /api/apify-usage`: this month's Apify spend `{ used, limit, resetsAt }`, for the warning banner. Owner only.
- `GET /api/weekly`: the week's summary per list and tag, and `posts`: the week's top TikTok, Instagram and Facebook posts.
- `POST /api/watch` `{"kind": "tag"|"sound"|"video", "key", "label", "hist", "video", "on"}`: pin or unpin (for a video, `video` is a copy of its card).
- `GET /api/shares`, `POST /api/shares` `{"name"}`, `POST /api/shares/off` `{"id"}`: view-only share links (owner only). `GET /s/<link>` opens one.
- `POST /api/import/tiktok/remembered`: the TikTok One categories pulled before, newest pull of each, for *pull all*.
- `POST /api/import/status`: whether the copy to the backup has finished (`saving`, `ok`, `failed`, `off`).
- `GET /api/media?url=`: relays TikTok/Instagram/Facebook CDN thumbnails and audio, which block hotlinking. Restricted to those CDN hosts only.
