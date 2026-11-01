# Carousell Bot frontend redesign

The working dashboard was redesigned using `design-taste-frontend`, adapted to an application rather than a marketing page. Existing search, review, filtering, watchlist, training, settings, notifications, and display controls remain available.

## Direction and idea

Direction: **The product performs**, seed **453107470**, consumer-app sector, quiet tone. The existing coral palette and interface type family were retained; no direction redraws were made. The marketing hero/section blueprints were adapted to the actual app workflows rather than introducing a landing page, sponsor grid, or invented content.

Idea: **Carousell's asking prices, genuine product photos, and deal scores become a personal market desk.** The live interaction is the existing Carousell search, with the shortlist, full listing review, and watched searches immediately accessible.

Subject inventory:

- Carousell Singapore and Singapore-dollar asking prices.
- Personal monitoring on the NAS, with scheduled saved searches.
- GPU, PC component, laptop, camera, and accessory searches.
- Asking-price history and comparisons with observed market prices.
- Price targets for things the user actually wants.
- Duplicate listings, manual merge/split overrides, and similar items.
- Seller history and blocked sellers.
- Telegram alerts and email digest settings.
- Manual good/bad/relevance feedback that informs ranking.
- Long seller names, incomplete listings, missing photos, and multilingual titles.

Screen argument:

- Overview: start a search and identify worthwhile listings; proof is the real photo, price, and score.
- Search: narrow the item and inspect why a result matches.
- Listings: review seller, price, condition, history, and duplicate evidence.
- Watchlist: keep monitoring a query or target price without repeating the search manually.
- Activity: understand what changed and why an alert appeared.
- Settings: control filtering, training, connections, backups, and display preferences.

## What changed

- Replaced the accumulated stylesheet overrides with a shared flat surface, type, control, spacing, and responsive system.
- Brought the shortlist above monitoring details, removed decorative heading labels, and reduced competing visual chrome.
- Made the main search the coral action, with neutral listing actions and semantic score/status colours.
- Self-hosted the Inter variable font, with its licence bundled in `public/assets/fonts/Inter-LICENSE.txt`.
- Kept light/dark and comfortable/compact modes, with mobile access to both controls.
- Made mobile listing headers pair a small photo with the title; price, explanation, and actions use the full row below.
- Added keyboard focus transfer for All listings, current-view announcements in navigation, and a readable loading status.
- Removed repeated entries from the review queue and formatted large counts.
- Retained reduced-motion support, visible focus, wrapping long values, and the previous worst-case fixes.

## Real-data loading fixes

Reviewing the existing 19,556-listing collection exposed backend work that prevented the frontend from loading reliably. The deployment includes the following bounded fixes:

- Reuse shared market-price summaries rather than sorting the same category for every listing.
- Index duplicate candidates by ID, seller, and shared photo/title evidence; normalize and hash once per listing. Preserve date windows, repeated-token behavior, manual overrides, and grouping order.
- Ignore Carousell application assets under its CDN `components/` and `build/` paths as product photos or duplicate evidence. Help/delivery icons had joined unrelated products into enormous false groups.
- Add an ordered covering index for per-listing price-history reads.
- Reuse the default scoring projection between startup Listings and Deals, while applying their separate filtering/scoped medians and invalidating on state changes.
- Give dashboard API requests a bounded 30-second budget for the large stored collection, with independent request errors and visible loading feedback.

Saved listings were not deleted or rewritten. Runtime review used a consistent private SQLite snapshot and a GET-only server started with `server.listen`, not `startServer`; scheduler, scraper, digest, and Telegram polling jobs were not started in that preview. Production jobs remain NAS jobs.

## Visual review

ROUND 1
Seen in one second: competing boxes and system status, ahead of the listings.
Idea: put the actual price comparison first.
Live thing: existing Carousell search.
Layout words: overview=stacked panels / listings=rows / monitoring=card grids.
Scores: design 5.5 · usability 6.5 · creativity 5.0 · content 7.0 → overall 5.9.
Caps applied: baseline style gate failed gradients, shadows, small text, and decorative heading labels.
Top three problems:
1. Service/metric panels delay the shortlist; move the shortlist up.
2. Layered borders, gradients, and shadows compete with the data; replace them with tone and space.
3. Mobile shows the desktop composition squeezed; use a separate photo/header and full-row reading order.

ROUND 2
Seen in one second: search and the shortlist.
Idea: prices and real listings carry the interface.
Live thing: search and All listings navigation.
Layout words: overview=search stage / shortlist=two-column list / monitoring=secondary rows.
Scores: design 7.0 · usability 7.5 · creativity 6.5 · content 7.5 → overall 7.1.
Caps applied: application conventions considered separately from marketing-page picture and headline requirements.
Top three problems:
1. Large photos make mobile cards too tall; pair a small photo with the title and span the remaining fields.
2. The review queue repeats the same shortlist entries; remove duplicate IDs.
3. Real-data review cannot load reliably; resolve repeated projection work and false photo evidence before judging populated screens.

ROUND 3
Seen in one second: a search action and recognisable product/price comparisons.
Idea: the user's own marketplace data is the visual content.
Live thing: the original search/review/monitoring workflows.
Layout words: overview=search stage / shortlist=paired rows / review queue=list / market=metrics / monitoring=status rows.
Scores: design 7.5 · usability 8.0 · creativity 6.5 · content 8.0 → overall 7.5.
Caps applied: this is an app-specific self-review, not a gallery-site or independent jury certification.
Remaining limits:
1. The API still transfers the collection in full, although rendering is batched; server pagination remains future work for low-memory mobile devices.
2. Older unhydrated listings intentionally show neutral photo placeholders until detail refresh supplies trustworthy images.
3. Physical touch hardware and complete screen-reader flows were not tested.

## Validation and explicit scope adaptations

- **151 Node tests passed**, with the overall suite using an isolated pre-initialized database. New tests cover duplicate-scale behavior and evidence, market summaries, the history query plan, projection caching/filtering/invalidation, and excluding website icons.
- **All 11 original UI regressions passed.** The missing-image check now measures the actual title column because mobile uses CSS `display: contents` for its shared card content wrapper.
- **181 browser view/state/size combinations passed** without horizontal overflow or browser exceptions: Demo, Worst case, Empty, One, 1,284 rows, Error, Partial error; 320/1280/2560px; light and dark rendering; enlarged root text and compact layouts.
- Additional checks passed for the loaded local font, unique review queue, keyboard navigation/focus, persisted theme, reduced motion, grouped counts, and primary-action contrast.
- Source style lint: **0 failures**. Its Inter warning is intentional: the drawn direction retained the existing type family, now actually loaded locally.
- The final browser style gate has **0 failures with explicit app allowances**. Its checks for gradients, shadows, overflow, real font loading, contrast, and other applicable rules remain active.

The marketing-specific allowances are explicit: `few-pictures` and `focal-point` do not require adding arbitrary photography or a giant display headline to an operational dashboard; `eyebrow` covers meaningful metric labels/status values rather than decorative heading copy; `body-size` covers 13px secondary interface metadata, with 16px base/body text; `covered-text` covers scrolling beneath the persistent mobile navigation, with bottom clearance to reach the last control. No whole-page `data-ui` exemption was used.

The remaining gate warnings are defensible app conventions: repeatable listing/status rows, no marketing footage, and restrained motion rather than animating every panel. The standard inspector samples too soon for the real collection, so a runtime-local adapter waits for the existing `is-loading` state to finish before running the original probes and rules. It changes readiness only. A content-ready HTML snapshot was also inspected; the final gate uses the actual read-only app URL so font origins and live image loading are measured correctly.

The normal data fixture and worst-case fixtures remain development-only and excluded from the production image. No invented customer proof, testimonials, logos, or sales statistics were added. Product photographs come from the existing listing records and their Open actions link to Carousell. No stock photographs or video were added. Inter is from the Inter Project Authors, distributed under the bundled SIL Open Font License 1.1: https://github.com/rsms/inter.

Evidence lives outside source sync in `/home/pehNAS/AI/Runtime/carousell-bot/design-taste/`: final three-width screenshots, `inspect-final.json`, `lint-final.txt`, `unit-final.txt`, targeted/browser checks, profiling output, and private snapshot review artifacts. The private database and full API payloads are not part of the source or Docker image.

## Deployment

Deployed on 1 November 2026 to `http://192.168.18.78:3010`, image `sha256:7e77217ded0c4e5d1bbd3fa8580a6be595e677188de232182c472bedf7034425`. The image matched all 13 checked source/font files; seven live frontend/font responses also matched their source hashes. The populated live mobile dashboard and All listings navigation passed without overflow or browser exceptions, with 19,587 listings, a healthy SQLite connection, and the scheduler enabled. No manual search or notification-send actions were triggered during verification.

Docker's scheduled health probe passed after live UI verification; the container is running and healthy. Rollback image: `carousell-bot:before-redesign-20261101`. The NAS port and mounted data/log directories are preserved. Private deployment evidence is in the runtime evidence directory alongside `deployment.json` and `live-mobile.png`.
