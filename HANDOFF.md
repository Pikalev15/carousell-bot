# Carousell optimization handoff — 2026-11-01

Implemented paginated lightweight dashboard reads, active-view loading, fingerprinted compressed assets, shared browser limit, comparable-based buying/resale valuation, price-specific feedback, and selective informative Telegram alerts/digests. Existing dirty user work was preserved. No deployment, live Telegram test, or production configuration change was made.

Valuation defaults to enabled; explicit `valuation.mode: shadow` is rollback. See docs/valuation-rollout.md. Asking-price estimates do not establish sold prices or realized profit. Unknown/ambiguous product variants remain unsupported.

Runtime evidence: /home/pehNAS/AI/Runtime/orchestration-team/carousell-speed-20261101. Baseline source archive and implementation-manifest.json distinguish task changes from existing work. Independent full suite passed 180/180 before final small fixes. Final coordinator verification passed 181/181 across 31 files, build and local fail-closed dashboard fixture. Focused snooze/cache regressions passed 11/11. Temporary SQLite on NAS btrfs stalled; final runs used tmpfs /tmp with logs saved under coordinator-final/. Last bounded independent reviewer inspected final changes but its execution checks stalled; do not label the last run independently reproduced.

Initial JS gzip reduced about28%; target50% unmet. Page100 transfers about8KB gzip. Warm caching helps repeated exact scopes; cold10k full responses remain expensive and benchmark runs vary considerably. No established live search latency or recommendation precision improvement. Do not quote warm burst results as general system speed.

Final small fixes enforce snoozes, refresh cached age/override inputs, isolate local JSON beside an explicitly supplied DB (or CAROUSELL_LOCAL_DATA_DIR), and derive benchmark initial JS from actual HTML references. Telegram delivery assumes one server process; acceptance and local persistence cannot be atomic. Queued freshness uses local marketplace data.

Next operational step: review coordinator-final-verification.md in the runtime evidence folder, then build/restart through the existing deployment process if requested. Never send real test messages as part of tests. Keep live state outside synchronized source.

## 2026-12-25 parser and SQLite performance

Compared with 923950a using synthetic fixtures on the NAS. Median paired speedups across three alternating runs were 1.45×, 1.10× and 1.23× for 124, 910 and 2,515 KB pages. The medium page regressed in one run. Two in-memory 10k-row runs measured warm server snapshot medians of 0.011–0.017 ms versus 79–95 ms for uncached listing reads. Full server state, first reads, and network requests have different costs. Frozen snapshot records are opt-in. Normal readJson calls still return mutable records. Bulk updates patch the snapshot after commit.

Run node scripts/benchmark-parser.js for standalone synthetic timings. CAROUSELL_DB_PATH=:memory: node --test passed 185/185. Six additional comparisons against the original source passed, including 150 randomized pages. No deployment or live scrape. Existing sync and runtime file changes are outside this work.
