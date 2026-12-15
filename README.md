# boss-scraper-puppeteer

[![Build binaries](https://github.com/niumao/boss-scraper-puppeteer/actions/workflows/build.yml/badge.svg)](https://github.com/niumao/boss-scraper-puppeteer/actions/workflows/build.yml)

English | [中文](README_CN.md)

A BOSS直聘 (zhipin.com) job scraper built on the native Chrome DevTools Protocol (CDP). It reuses an already-logged-in real browser session to fetch job data, including plaintext salary.

## Core strategy

Instead of letting Puppeteer navigate/drive the page (which tends to trigger anti-automation detection), this tool connects to a manually launched Chromium/Chrome instance and, in the context of the already-logged-in real page, runs `fetch()` via `Runtime.evaluate` to call BOSS's internal search/detail APIs directly. This reuses the page's real login cookies, so the response includes the plaintext `salaryDesc` field before it gets font-obfuscated — no DOM parsing needed.

## Requirements

- Node.js (CommonJS)
- A locally installed Chromium or Chrome (snap chromium / google-chrome etc. — see candidate paths in `CONFIG.browserPaths` in `scripts/scraper.js`)
- Dependencies: `ws` (CDP WebSocket client)

## Install

```bash
npm install
```

## Usage

1. Launch the browser and log in (login only, no scraping):

   ```bash
   node scripts/scraper.js --login
   ```

   Opens a browser window using an isolated profile (`~/snap/chromium/common/boss-scraper-profile`) where you complete BOSS直聘 login (QR code or phone number).

2. Check login status (optional, writes no files):

   ```bash
   node scripts/scraper.js --check-login
   ```

3. Start scraping:

   ```bash
   node scripts/scraper.js --keyword "AI Agent" --city 上海
   ```

   Defaults to 5 pages (~75 jobs) and fetches the full JD for each job's detail page; see Options below to adjust.

4. List supported cities / scrape history / resume an interrupted task:

   ```bash
   node scripts/scraper.js --list-cities 江
   node scripts/scraper.js --list
   node scripts/scraper.js --resume
   ```

5. Close the browser:

   ```bash
   node scripts/scraper.js --close
   ```

## Options

```
--login         Launch the browser and log in (login only, no scraping)
--check-login   Check login status (calls the search API, checks for plaintext salary)
--close         Close the browser
--resume        Resume an interrupted detail scrape (job list done, details incomplete)
--list          List all scrape history
--list-cities   Print supported cities (optional keyword filter, e.g. --list-cities 江)
--keyword STR   Search keyword (default: AI Agent)
--city STR      City name or city code (default: 上海)
--pages N       Number of pages to scrape, ~15 jobs/page (default 5, max 20)
--no-detail     Skip detail pages, list only (faster)
--format FMT    Output format, json or csv (default: json)
```

## Output

- `~/.boss-scraper-puppeteer/job-result/boss_jobs_<start_time>_<keyword>_<city>.json` — list data (title, salary, company, boss active status, etc.)
- `~/.boss-scraper-puppeteer/job-result/boss_details_<start_time>_<keyword>_<city>.json` — detail data (full JD, skill tags, etc.)

  The start time is formatted as `YYYYMMDD_HHMM` (e.g. `20261215_1043`), not a raw timestamp — e.g. `boss_jobs_20261215_1043_AI_Agent_上海.json`. It comes first so sorting filenames also sorts by time; keyword/city are appended so you can tell files apart at a glance.
- `--format csv` additionally writes a matching `.csv` (list data)

Data is written incrementally during scraping (write to a temp file, then rename), so an abnormal exit doesn't lose already-fetched data. Task status is recorded as `running` / `completed` / `interrupted`.

## Processing results (merge / salary / filter)

`scripts/results.js` post-processes the `boss_jobs_*.json` / `boss_details_*.json` files above. It can be run standalone or via `scraper.js result` (same behavior either way):

```bash
# 1. Merge a jobs (jt) file with its matching details (jd) file by job_id
node scripts/scraper.js result merge --jt boss_jobs_xxx.json --jd boss_details_xxx.json --out full.json

# 2. Parse the salary string into structured min/max/unit/annual estimate
node scripts/scraper.js result salary --in full.json --out full.json

# 3. Filter by salary range, city, company, tag, etc.
node scripts/scraper.js result filter --in full.json --min 20 --max 40 --city 上海 --out result.json

# Or run results.js directly, no scraper.js wrapper needed:
node scripts/results.js filter --in full.json --min 20 --max 40 --format csv --out result.csv
```

Run `node scripts/results.js --help` (or `scraper.js result --help`) for the full list of filter options (`--unit`, `--company`, `--tag`, `--has-jd`, `--sort`, `--limit`, `--format`).

## Rate limiting & risk control

- Weighted random delay between pages and detail fetches: 70% chance of 3–8s, 30% chance of 8–18s
- On a risk-control response code (`code === 37` or `31`), automatically pauses for 18s and retries up to 60 times (~18 minutes); you can manually solve a CAPTCHA/slider in the browser during that window
- Non-risk-control failures are retried once, then skipped if still failing

## City lookup table

`data/city_codes.json` — 374 built-in cities, lookup by Chinese city name or city code. If the file is missing, a 20-city built-in fallback table is used instead.

## Building a standalone binary

```bash
npm run build
```

Bundles `scraper.js` (and the `results.js` it delegates to) with `esbuild`, then uses Node's built-in Single Executable Application (SEA) support to produce a single-file binary — `dist/boss-scraper` on Linux, `dist/boss-scraper.exe` on Windows. The binary accepts all the same flags/subcommands as the script:

```bash
./dist/boss-scraper --list-cities 江
./dist/boss-scraper result filter --in full.json --min 20 --max 40
```

## Disclaimer

For personal learning / technical research only. Scraping relies on your own logged-in account and session — follow BOSS直聘's terms of service and applicable local laws. Do not use this for commercial resale, bulk scraping, or other abusive purposes.

## Tech think

This project's architecture was compared against a similar project, [eatmoreduck/boss-zhipin-scraper](https://github.com/eatmoreduck/boss-zhipin-scraper) (Python + CDP). Both share the same core idea: connect to an already-logged-in real Chrome/Chromium via CDP, reuse its login state and cookies, and read the plaintext salary field before it's font-obfuscated — instead of parsing the rendered DOM.

The implementation differences are worth noting as possible improvement directions for this JS codebase:

| Dimension | This project (JS) | eatmoreduck (Python) |
|---|---|---|
| How requests are made | Runs `fetch()` via `Runtime.evaluate` in an already-open real tab, actively constructing the API URL | Creates a hidden background tab (`Target.createTarget` + `Target.attachToTarget`), navigates the real page + simulates scrolling to trigger infinite scroll, and passively captures responses via `Network.requestWillBeSent` / `loadingFinished` / `getResponseBody` |
| Behavior simulation | None — only throttling delays, no scroll/mouse simulation | Randomized scroll distance, random pauses, occasional scroll-back to mimic a real browsing trajectory |
| Background tab visibility | Not an issue — uses the existing visible tab | Injects a visibility-override script into the background tab so it reports itself as visible, preventing the browser from throttling infinite-scroll requests in a hidden tab |
| Rate limiting | Only weighted random delay (3–8s / 8–18s), no hard cap on total requests per run | Hard cap of 500 requests per run, plus a more conservative inter-page delay (12–22s) |
| Risk-control detection | Only checks `code === 37 \|\| code === 31` (see `classifyResponse()`) | Also matches keywords in the response `message` (e.g. "环境存在异常"), covering unknown error codes |
| Incremental diffing | None — every scrape is an independent file | An `is_new` field, matched against a prior baseline by keyword/city/company filter, flags newly-seen jobs each run |

Potential things to borrow into this project (directional notes, not immediate work):

1. **Actively firing `fetch()` carries more risk**: constructing the URL and firing it via `Runtime.evaluate`, compared to passively listening to requests generated by real scrolling/navigation, lacks the corroborating "real browsing" signals (scroll/navigation events) and is easier to flag as non-human. If risk control escalates later, consider switching to "background tab + real scroll trigger + passive capture" instead of firing `fetch()` directly.
2. **No hard request cap per run**: currently there's only a retry-count cap for risk-control pauses (`CONFIG.restrictedMaxRetry`), no total-requests-per-run circuit breaker. Could add a `maxRequestsPerRun` to proactively stop long-running sessions before risk signals accumulate.
3. **Risk-control detection could use a keyword fallback**: `classifyResponse()` (`scripts/scraper.js`) currently only recognizes `code === 37/31`. Could also keyword-match `data.message` (e.g. containing "异常"/"验证") as a fallback for unknown error codes that still indicate risk control.
4. **Cross-run incremental marking**: for ongoing job-watching use cases, an `is_new`-style approach — matching this run against the previous run's results by `keyword + city` and flagging newly-seen jobs — would reduce the manual effort of diffing historical data, building on top of `cmdScrape`/`cmdList`.

These aren't "right vs. wrong" — they're two different tradeoffs: this project is simpler and more direct (active fetch, less code), while the reference project is closer to real human behavior (passive listening + simulated scrolling — more detection-resistant but heavier to implement). Noting these here for now; worth revisiting if this scraper actually starts hitting risk control often enough to justify migrating toward "passive listening + simulated scrolling."
