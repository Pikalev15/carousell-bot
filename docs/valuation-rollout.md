# Comparable valuation rollout

## Runtime default

New configurations use the comparable buying gate by default. An explicit `valuation.mode: "shadow"` remains an immediate rollback setting; `"enabled"` makes the same gate explicit. Existing persisted configurations are respected. No runtime configuration or deployment was changed as part of this implementation.

All estimates are derived from recent compatible listing asking prices. They are not confirmed sale prices and do not establish realized resale profit. Unknown product families and ambiguous material variants remain unsupported. `like_new` is grouped with used/good condition; `new` and `sealed` form a separate condition group.

The comparable valuation is returned on listing scores as `score.valuation`. New configurations default to the comparable buying gate. An explicit shadow setting preserves legacy `score.is_deal`; alerts and email still require supported comparable evidence and pass the shared risk gates.

Enable the new buying recommendation gate after review with an authenticated request:

```http
PATCH /api/config/valuation
Content-Type: application/json

{"mode":"enabled"}
```

The `enabled` mode requires at least five compatible current asking prices from at least three independent sellers, at least 15% savings versus the asking-price median, sufficient details, and the existing score confidence/risk gates. Category medians remain context only. Defaults are S$10 resale costs, S$30 minimum estimated resale profit, and 15% return on total cost; these can be changed with the same endpoint using `resaleCosts`, `minProfit`, and `minReturn`.

Rollback immediately with `{"mode":"shadow"}`. This preserves valuation evidence and legacy scoring while disabling the new buying gate. The estimate is based on asking prices; neither comparable asking prices nor resale estimates guarantee a sale price.

Before enabling, compare shadow results against labeled outcomes and inspect false positives, sparse product families, duplicate/repost grouping, and listing detail quality. The current held-out quality field reports `insufficient_evidence` until enough labels exist; it does not infer precision from training labels.
