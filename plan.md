# Faster Carousell Bot with Better Deals and Quieter Telegram

## Summary

Improve the existing system in stages, giving dashboard responsiveness and search-to-alert speed equal priority. Preserve current uncommitted work.

Confirmed problems include repeated listing enrichment, unnecessary browser waits, inconsistent scoring between channels, and a server override that discards the scorer’s confidence and risk requirements.

## 1. Speed and JavaScript size first

- Measure dashboard startup, API p50/p95 latency, search-to-first-results, hydration time, memory, and JavaScript transfer size using isolated datasets of 1,000 and 10,000 listings.
- Reuse existing store versioning and caches; cache shared market, duplicate, and scoring calculations by relevant data version. Filter before expensive enrichment and batch price-history reads.
- Add opt-in paginated listing responses with lightweight summaries. Load full descriptions and histories when opening details; preserve existing API responses for current callers.
- Load dashboard data by active view instead of fetching every section at startup. Keep bounded rendering and debounce filters.
- Add a small JavaScript build using esbuild: minify assets, consolidate overlapping UI extensions, and defer secondary views. Serve compressed, fingerprinted assets with caching; keep authenticated API data private.
- Return initial search results before detail hydration finishes. Prioritize promising candidates, skip unchanged fresh details, replace blanket network-idle waits with data-ready checks, and enforce one shared browser concurrency limit of four pages.

**Initial targets:** halve initial JavaScript transfer and warm dashboard/API latency; reduce controlled search-to-first-results time by at least 40%. Record actual results against the baseline.

## 2. One evidence-based valuation system

- Use one valuation result across dashboard, search, alerts, and digest. Preserve confidence and risk gates after every score adjustment.
- Compare matching product models and material variants, including storage/capacity and condition. Exclude the candidate itself, duplicate/reposted comparables, placeholders, services, and incompatible bundles.
- Use recent, independent comparable listings; report median, sample size, age, and confidence. Require at least five compatible listings from three sellers for supported automatic recommendations. Broad category prices remain context only.
- Separate buying value, resale potential, personal preference, and risk. Preference cannot make an overpriced item qualify.
- Buying-value eligibility requires at least 15% savings against supported comparable asking prices.
- Estimate resale proceeds at **90% of comparable median**, subtract purchase price and **S$10 costs**, and flag resale opportunities only with **S$30 estimated profit and 15% return on total cost**. Make these defaults editable and label estimates clearly.

## 3. Make feedback improve the right behavior

- Separate feedback about price, relevance, spam, and personal interest. “Too expensive” should adjust value judgments for comparable items rather than broadly penalizing their words or sellers.
- Retain existing labels and negotiated prices. Save listing price, product identity, and valuation evidence alongside new feedback so later price changes do not rewrite its meaning.
- Retrain once per feedback batch; base prediction confidence on relevant examples. Apply bounded learned adjustments when evidence is sparse.
- Show feedback counts, recent model updates, and held-out recommendation quality. Evaluate on unseen listings with duplicate groups kept together.

## 4. Telegram: selective alerts plus a useful digest

- Send instant alerts only for supported buying-value or resale opportunities, with low risk and sufficient details. Price drops must pass the same requirements.
- Default to **two instant alerts per hour**, quiet hours **23:00–07:30 Singapore time**, and a **07:45 daily digest** containing up to eight supported deals plus two clearly marked speculative finds.
- Each recommendation shows asking price, comparable range and count, savings, confidence, main risks, and estimated resale profit when applicable.
- Deduplicate across overlapping watches and reposts. Re-alert only after a further price drop of at least 5% and S$10, followed by a fresh eligibility check.
- Revalidate queued items before delivery; remove stale or unavailable recommendations. Persist delivery state, retry transient failures, and respect Telegram rate limits.
- Acknowledge feedback by updating the existing message or callback instead of sending another chat message.

## Validation and rollout

- Run existing tests, then add behavioral coverage for pagination, cache invalidation, concurrency limits, scoring consistency, sparse comparables, feedback changes, and Telegram retries/deduplication.
- Test valuation against representative bad recommendations and labeled good deals. Require better held-out recommendation precision without achieving it simply by recommending nothing.
- Benchmark before and after on the same datasets and hardware.
- Deliver performance changes first. Run new scoring against stored data without sending alerts, review disagreements, then enable scoring and Telegram changes with rollback settings.

**Assumptions and limits:** retain Node, SQLite, and plain JavaScript; no framework rewrite or paid AI dependency. Live performance and sold-price accuracy remain unverified. Asking-price comparisons can improve selection, but cannot establish achievable resale profit.
