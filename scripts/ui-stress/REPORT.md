# Carousell Bot UI stress audit and fixes

## Current fix status

All 11 findings below are fixed in source following the user's “Fix all” request. The existing local edits were preserved. The NAS Docker container was rebuilt and redeployed, verified at 2026-11-01T03:42:57+00:00. Docker health and the live health API passed; SQLite and the scheduler are active, and all four served UI files match the fixed source. The dashboard remains on port 3010. Rollback image: `carousell-bot:before-ui-fixes-20261101`.

| # | Applied fix | Current source |
| --- | --- | --- |
| 1 | Independent startup requests retain successful/previous data, show a persistent failure notice, and recover on refresh; benchmark errors have specific copy | `public/app.js:527` |
| 2 | Search controls wrap to the available main-pane width | `public/styles.css:4207` |
| 3 | Long card, seller, search-history, blocked-seller, health, and diagnostics text wraps within shrinkable tracks; large prices remain intact | `public/styles.css:807`, `public/styles.css:1239`, `public/styles.css:4290` |
| 4 | Mobile detail labels stack above values; long values and description URLs wrap | `public/styles.css:1489`, `public/styles.css:4300` |
| 5 | Credential text can shrink and wrap; status styling targets direct children, and mobile settings panels stack their controls | `public/styles.css:1282`, `public/styles.css:2760`, `public/styles.css:4295` |
| 6 | Mobile Settings has synchronized, persistent theme/density controls; navigation now uses the Settings label | `public/index.html`, `public/app.js:1472` |
| 7 | Image-less cards keep the existing neutral placeholder and image track | `public/duplicate-ui.js:68` |
| 8 | Missing condition displays “Not listed” in both base and active detail renderers | `public/app.js`, `public/duplicate-ui.js` |
| 9 | Image initials use a full grapheme, preserving emoji | `public/app.js:1110` |
| 10 | The rounded one-day value uses “day” | `public/app.js:1545` |
| 11 | Matching form/API length budgets reject oversized local input and validate imports before writes; unchanged legacy watch/target text survives toggles | `src/inputLimits.js`, `test/inputLimits.test.js` |

Local length budgets: plain search/watch/target queries and filter phrases **200**, categories **120**, reasons **500**, target notes **1,000** UTF-16 code units, matching HTML maxlength semantics. New oversized values receive HTTP 400 with a field-specific error; they are not silently truncated. Scraped listing titles/descriptions and parsed start-URL metadata remain uncapped by this change. Existing stored text is not migrated or trimmed.

Verified after the final source edits:

- `node --test`: **143 passed, 0 failed**.
- `node scripts/ui-stress/regressions.mjs`: **all 11 targeted regressions passed**. Includes successful refresh clearing an error, failed refresh retaining previous data, exact input boundaries, legacy watch/target toggles, invalid PATCHes, and imports making no changes when validation fails.
- `UI_STRESS_OUTPUT=/home/pehNAS/AI/Runtime/carousell-bot/ui-stress/after node scripts/ui-stress/check.mjs`: **181 view/state/size combinations, 0 horizontal-overflow cases, 0 browser exceptions**. Covers the seven fixture states at 320/1280/2560px, light rendering, 200% root text, and compact Demo/Worst-case layouts.
- Listing detail dialog: **280px client width and 280px scroll width** at 320px viewport, versus 599px scroll width before.
- Listing batching still renders **48**, then **96** after Show more. User-supplied markup still renders as literal text. Missing-photo and broken-emoji fallbacks were checked.
- `git diff --check` passed. Before-fix targeted browser checks failed for all 11 findings; backend checks also failed before validation was implemented.

The browser visibility probe excludes the contents of closed details elements, so hidden feedback buttons are not mistaken for visible overflow.

Updated screenshots and measurements: `/home/pehNAS/AI/Runtime/carousell-bot/ui-stress/after/`. The original audit evidence below remains outside that subfolder. `regressions-after.txt`, `unit-after.txt`, and `browser-after.txt` contain the check output. The development toggle remains available on the NAS at `http://127.0.0.1:43719/?data=worst`.

## Original audit

The original audit covered the working-tree `public/` UI, including `duplicate-ui.js`, `likes-ui.js`, `refined-feedback.js`, and notification detail extensions. It recorded the following failures before fixes. Line numbers in the original findings refer to that pre-fix source.

The development prototype replaces responses at the fetch boundary before app initialization. No real database, scraper, scheduler, token, or notification service is used. Browser findings below are visually checked or measured in Chromium; source analysis identifies proposed fix locations.

## What broke before fixes

| # | Severity | Field | Worst-case value | Observed behavior | Proposed fix and location |
| --- | --- | --- | --- | --- | --- |
| 1 | Broken | Initial load / optional API state | Only `/api/training/benchmark` returns 503; every other startup endpoint succeeds | Dashboard stats and pipeline stay blank; the toast says the server is unavailable. Listings, watches, and activity also fail to receive their successful responses. | Isolate optional startup failures, retain successful responses, and show a specific benchmark error. `public/app.js:528` (`Promise.all` and the single assignment after it). |
| 2 | Broken | Desktop search controls | Ordinary demo data at 1280px | The form is 969px wide with 1156px of contents. Search web extends to x=1339 and Search more to x=1427, outside the viewport. Focusing/clicking through automation scrolls the main pane horizontally, moving its heading/query under the sidebar. | Reflow earlier based on available main-pane width, and use shrinkable/wrapping tracks. Avoid relying on horizontal clipping. `public/styles.css:4181`, `public/styles.css:4226`. |
| 3 | Broken | Listing title and seller text | `northwind.refurbished.enterprise.computers.singapore` plus the long MacBook title | At 320px the card header extends to x=362; the title and seller text are cut off at the screen edge. It occurs in dashboard cards, search results, and Listings. | Apply `min-width: 0` through the card header and metadata children; allow long seller identifiers to wrap with `overflow-wrap: anywhere`. Keep badges from forcing the text column wider. `public/styles.css:807`, `public/styles.css:825`, `public/styles.css:2169`. |
| 4 | Broken | Listing detail values | Same seller, `S$12,345,678.9`, long collection location, 2KB description | The 280px-wide mobile dialog has 599px of scrollable content; detail rows become 581px wide. Seller, amount, location, and description need horizontal scrolling. | Stack label/value rows on narrow screens; use `minmax(0, 1fr)` and wrapping on values and pasted URLs. Keep amounts intact. `public/styles.css:1471`, `public/styles.css:1483`, `public/styles.css:1492`. |
| 5 | Broken | Gmail credential/status layout | `sam@example.com`; then `bartholomew.fitzgerald@northwind-industries-holdings.example.com` | At 320px even demo status content extends to x=378; the long-email case extends to x=916. Content is clipped by the main pane. | Make the status grid tracks and nested credential text columns shrinkable, then wrap or truncate the email within its allocated space. `public/styles.css:1263`, `public/styles.css:2696`, `public/styles.css:2738`, `public/styles.css:2748`. |
| 6 | Broken | Display-control availability | Mobile viewport, no special data | Theme and density buttons are hidden with the sidebar utilities at mobile widths, with no alternate entry point. A real click times out because the theme button is invisible; both work at desktop width. | Expose those existing controls in mobile Settings or a reachable display menu. `public/styles.css:3020`, `public/index.html:58`. |
| 7 | Ugly | Missing product photo | Listing 4 has no image URLs | Removing the image leaves the content in the first, fixed image track: 184px inside a 969px desktop card, and 88px inside a 294px mobile card. Most of the card is empty and actions stack in a tiny column. | Preserve a placeholder, or explicitly make an image-less card span the full grid. `public/duplicate-ui.js:90`, `public/styles.css:2108`, `public/styles.css:3113`. |
| 8 | Ugly | Optional condition | Missing `condition` on listing 4 | The details view prints `undefined`. This is verified against a mocked partial response; it does not claim current saved listings contain this value. | Render a useful fallback such as “Not listed” for absent condition. Apply it to the active extension renderer and the base renderer. `public/duplicate-ui.js:262`, `public/app.js:1192`. |
| 9 | Ugly | Broken-image initial | `🦊 Gaming PC — Ryzen 9, RTX 4080 Super`, image returns 404 | The fallback contains an isolated UTF-16 surrogate (`\ud83e`) and displays a replacement glyph. | Extract a whole grapheme (`Intl.Segmenter`) or use a neutral photo placeholder. `public/app.js:1098`, `public/app.js:1099`; the error handler consumes that initial at `public/app.js:177`. |
| 10 | Ugly | Listing age | Exactly 1440 minutes old | Cards and dashboard rows say `1 days`. | Choose singular/plural after rounding, or use localized relative-time formatting. `public/app.js:1518`. |
| 11 | Fragile | Length constraints | Listing text, filter phrases/reasons, local watch queries | Examined forms have no `maxlength`; SQLite uses unrestricted `TEXT`, and the examined watch normalization trims without a length cap. No local size budget protects these surfaces. External marketplace limits were not established. | Set explicit limits for locally created queries/rules at both form and API boundaries, based on product requirements. Keep rendering robust for imported and scraped values. `public/index.html:205`, `src/store.js:200`, `src/store.js:369`, `src/store.js:384`, `src/store.js:405`. |

## Decisions for you

- Long identifiers: recommend wrapping seller names and full detail values. Keep short dashboard pipeline titles truncated because Review opens the full title.
- Missing photos: recommend a stable neutral placeholder, preserving alignment; full-width image-less cards are also reasonable.
- Mobile display controls: recommend putting the existing theme/density actions in Settings.
- Length limits: choose product limits for local input; do not silently truncate imported listing titles or descriptions.

## What held up

- Six main views navigated without browser exceptions in 145 recorded view/state/size combinations.
- Listing batching rendered 48 cards for 1,284 inputs, then 96 after “Show 48 more”; it did not render every listing at once.
- Empty Listings, Search, Watchlist, Activity, and alert states have explanatory copy. Dashboard uses empty pipeline/deal messages.
- The one-item fixture rendered; listing counts were not assumed to be arrays of several items.
- A missing seller display name has a fallback in the source; no claim is made about an exhaustive optional-field audit.
- Generated panoramic and portrait images use fixed layout boxes and `object-fit: cover`; they did not stretch the image area.
- `<b>RTX 3080</b> &amp; original box` renders literally, without creating a user-supplied `<b>` element (asserted).
- CJK, Vietnamese diacritics, and Arabic listing text render without browser exceptions. This is not a full bidirectional-language review.
- Notification details at 320px stayed within a 280px dialog; the alert panel stayed within 318px. Its detail text has explicit wrapping.
- The notification detail renderer uses “1 like” for the one-like case. The date singular bug is separate.
- Dark and light rendering completed; increasing the root text size to 200% caused no JavaScript exceptions but did not repair the existing layout failures.

## Original surface map and limits

“No cap found” below means no explicit field-length/range cap found in the examined frontend forms, renderer, and relevant store/API code. It is not a claim about Carousell's own service limits. SQLite `TEXT` fields are unrestricted locally. Defaults and display slices are not storage limits.

| Rendered fields | Data boundary / source | Type and local limit | Optional / fallback |
| --- | --- | --- | --- |
| Listing title; title initial; dialog title; action title payload | `/api/listings`, `/api/deals`, `/api/search` → `card`, `pipelineRow`, `openDetails` | String, no cap found; initial incorrectly slices one UTF-16 code unit | Title stored column is NOT NULL with fallback; partial payload rendering assumes title |
| Seller name, seller URL/ID, rating/likes, reputation label/history | Listing payload; seller reputation endpoint; `sellerMarkup`, extension renderers | Strings/number, no cap found; links escaped; likes compacted | Name fallback; reputation defaults in badge helper; optional detail response fetched separately |
| Price, historical prices, market median/delta/sample size, duplicate count | Listing payload and `/api/listings/:id/price-history` | Numbers, no frontend display-length cap; sparkline SVG fixed-size | Price defaults to zero; sparse history produces a message |
| Description, location, condition | Listing payload → detail/card renderers | String; description multiline, no cap found | Description/location fallback; condition fallback missing |
| Post type, classification reasons | Listing classification → card and detail | Classifier strings / list of strings; no display-length cap; list length not capped in base renderer | Classification required by normal list renderer; empty reasons have copy |
| Deal/price/preference scores; explanation summary/components; relevance score and matching terms | Listing score/search relevance → card, scoreExplanation, queryMatchExplanation | Numeric and string/list fields; no display-length cap; score supplied by backend | Most explanation/relevance blocks optional |
| Stats: listings, filtered, bad pricers, spam, rules; pipeline totals/averages | `/api/filters/stats`; derived listing/filter/label arrays | Counts/percentages; raw counts, no locale grouping in renderStats | Null counts default zero |
| List lengths and similar variants | API arrays; duplicate-ui batching; details variant slice | Listings/search 48 per batch; deals 4 or 6; pipeline 6; details variants 6; search history 8 | Empty messages provided by active extension renderers |
| Search query/history mode/timestamp and Repeat/Run payload | `/api/search/history`, search results, current query | Strings and timestamp; no local query cap found here; history display 8 | Empty history message |
| Watch query/category/ceiling/status/last run; preset names and terms | `/api/watchlist`, `/api/config.categoryPresets` | Strings, money, bool/date/list; no query length cap found; quick preset display first 6 terms | Optional ceiling/category/time defaults |
| Price-target query/price/status/update time | `/api/price-targets` | String, number, bool/date; query trimmed, no cap in examined normalizer | Empty target message; update time optional |
| Filter phrase/type/reason; blocked seller name/ID/reason | Blacklist endpoints → table rows and remove/unblock payloads | Strings, no cap found; SQLite TEXT | Reasons optional; seller name falls back to ID |
| Training examples/good/bad counts, trained time; benchmark precision/recall/accuracy/sample size/recommendation | Model and benchmark endpoints | Numeric/date fields, no frontend display cap | Zero/Never/n/a defaults; entire optional request can block initial load |
| Alert count/type/title/message/created/read state; notification listing facts/actions | `/api/alerts`; detail fetch; notification extension | Number/string/date/bool; no text cap found; alert list rendered in scroll panel | Empty alert message; type/message/time fallbacks |
| Activity type/title/detail/timestamp | `/api/activity` → activityRow | Strings/date, no display-length cap; dashboard first 6 | Empty activity message; title/type fallback |
| Scheduler enabled/running state, interval/jitter, last/next time | `/api/scheduler` and health/config → widget/form | Boolean, numbers, dates; fixed state labels | Paused/not scheduled defaults |
| Health status, store mode, uptime, telegram status/error, queued/unread alerts, target/deal/watch counts, issue title/detail | `/api/system/health` → renderSystemHealth | Booleans, strings, counts/duration; recent issues display first 1 | Defaults available for partial objects |
| Diagnostics last query/time, hydration completed/total/query/id, watch queries/count, recent error/count | `/api/search/diagnostics` | Strings/date/count; active job selected, watches preview first 3 | None yet/Idle/no errors defaults |
| Telegram credential preview/chat ID/status/error/verified time, enabled; email user/recipient/password preview/send time/source/status/missing list | `/api/config` → settings forms/status | Strings/date/boolean, no display text cap; fixtures use no credentials | Missing/not configured defaults; long email exposes intrinsic sizing |
| Backup included/protected labels and loaded time | Static labels plus render timestamp | Fixed strings/date | Always rendered in settings |
| Button and badge text, busy/error text, toast message | Static UI strings plus data types/statuses, API errors, titles/queries in messages | Strings, no broad localization or dynamic-label cap | Error handling present; optional initial failure is global |
| Theme/density, active view, loading/error state | localStorage; DOM controls; requests | Known state strings; dark/light and comfortable/compact | Mobile hides display controls |

## Evidence and reproduction

Run `node scripts/ui-stress/serve.mjs` and use `http://127.0.0.1:43719/?data=worst` on the NAS. The server is left running for review. The development-only bottom control offers **Demo data / Worst case / Empty / One / 1,284 rows / Error / Partial error**. Change state and view; the URL preserves both.

Run `node scripts/ui-stress/check.mjs` to repeat the main audit. Source scripts passed Node syntax checks. Browser assertions for user-text escaping and 48→96 card batching passed. No browser exceptions were recorded.

Artifacts live outside source sync at `/home/pehNAS/AI/Runtime/carousell-bot/ui-stress/`:

- `measurements.json`: 145 cases; modal size; fallback code unit; mobile controls; batching result.
- `focused.json`: missing-image widths, unbreakable seller geometry, age text, 320px alert/notification measurements.
- `focused-extra.json`: awaited optional-condition detail, successful-versus-partial-failure state, and unscrolled desktop search geometry.
- `demo-1280-search-before.png`: ordinary search buttons outside the viewport.
- `worst-320-listings.png`, `worst-320-details.png`, `worst-320-settings.png`: clipping failures.
- `missing-image-320.png`, `missing-image-1280.png`: image-less column collapse.
- `worst-320-alerts.png`, `worst-320-notification.png`: focused notification checks.
- Demo/worst screenshots for all six views at 320, 1280, and 2560px.

The initial checker needed explicit waits for asynchronous search/detail rendering and a desktop resize before using the mobile-hidden theme control. The final successful run includes those corrections; do not interpret the discarded initial run as a production failure.

Unchecked scope: real authenticated API writes, actual scraping/notification delivery, touch hardware, exhaustive keyboard/screen-reader flows, native browser zoom, duplicate-group combinations, every filter combination, every classifier status, all malformed data cases, and RTL (not advertised by this app). 200% root font size was tested instead of native zoom. Some typography is defined in px, so that is limited accessibility coverage. Source fixes are complete and the NAS container has been redeployed and verified. The optional-condition finding applies to partial/missing API data, not a verified current database row.

The user requested `fix all`; the source fixes and verification are complete. Live deployment was completed following the user’s subsequent redeploy request.
