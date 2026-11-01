# Carousell Bot commercial viability council

2026-11-01T10:27:16Z

MODE: Standard (auto-selected — default). Five advisor lenses, five anonymized peer reviews, conditional debate and dual chairmen. Run with real Codex research workers, not five distinct model providers; agreement is not independent market validation. Calls batched to respect the user maximum of two workers. Research workers inherited coordinator settings; no coding workers were used. Runtime prompts/state remain in /tmp and journal is local under ~/.claude/skills/claude-council/journal rather than synchronized Brain. Skill shell scripts required CRLF normalization in memory. No outreach, deployment or live scrape was performed. Pre-existing working tree changes left intact. Existing sources and tests reviewed; no security audit claimed.
During peer review the user replaced AGENTS.md: Ponytail applies to coding only, so its general assessment closing lines were disabled for the remainder of this noncoding task.

## Framed question

DECISION: Is the current Carousell Bot project sellable, and is it worth promoting to sell?
CONTEXT: User asks for council assessment, not implementation or outreach. Project /home/pehNAS/AI/Projects/carousell-bot. README calls it a personal local/LAN/NAS tool for one trusted household, explicitly not hosted SaaS. Current package starts src/server.js; README runtime references are stale. Node/Playwright Chromium scraper, dashboard, watches, Telegram/email alerts, duplicate grouping, SQLite/JSON state, price history, manual feedback, comparable asking-price valuation. Valuation needs 5 compatible asking listings from 3 sellers, rejects sparse/ambiguous evidence; resale estimate is asking median times 0.9 minus costs, not confirmed sale/profit evidence. Local npm test on 2026-11-01: 180/180 pass. This does not establish live scraper reliability, customer usefulness, security or conversion. Working tree has many pre-existing edits, left untouched. Workspace scan: no CLAUDE.md or memory/ files found; assessment instead uses README, source/valuation.js, docs/valuation-rollout.md plus scoped source and package inspection. No observed customers, revenue, retention, realized profit, demand interviews or permission evidence; absence in inspected sources is not proof none exists.
MARKET EVIDENCE checked 2026-11-01: official https://college.carousell.com/carousell-plus/ advertises S$4.99/month or S$49.99/year including saved searches; do not assume exact alert latency or limits. Free source alternative https://github.com/theboi/carousell-monitoring advertises Singapore query monitoring, relevance/price scoring and Telegram batching every 6 hours, claims not independently tested. Current https://support.carousell.com/hc/en-us/articles/115011881808-Terms-of-Service section 2 prohibits automated access/acquisition/copying/monitoring via bots or scrapers and encouraging these acts. Describe as platform contractual/dependency risk, not a conclusion about criminal illegality. Self-hosting does not resolve it; any operating pilot needs a permitted data path or permission, not circumvention. No customer outreach authorized.
STAKES: User wants first revenue; about 20 project hours/week after Nov 3 exam and S$100/month building/launch budget per confirmed Brain startup. Opportunity cost matters; do not invent other project rankings.
OPTIONS: broad promotion of current product; narrow niche discovery then conditional paid pilot; hosted SaaS build; sell source as an asset; pause commercialization and retain personal/portfolio value. Distinguish user subscription from selling entire source project. Any prices, timeboxes or thresholds you propose are experiments, not proven market valuations.
PRIOR: No related council found.
BIAS AUDIT: Clean — no significant distortions detected.


## Bias audit

BIAS AUDIT: Clean — no significant distortions detected.

## Anonymization map

{
  "A": "executor",
  "B": "outsider",
  "C": "expansionist",
  "D": "red-team",
  "E": "first-principles"
}

## Advisors

### Red Team

1. THE FAILURE MODE — Broad promotion produces clicks and a few curious downloads, but nobody trusts the deal scores enough to pay. A buyer installs it, sees that scraping is prohibited by current Carousell terms, then worries the tool may break with a site change or put their account at risk. If you instead host it, you inherit browser reliability, customer support, account isolation, security, billing and data-handling work that this single-household local app was not built to carry. A technically polished release and passing tests will not rescue a value proposition that depends on unauthorized data access and estimates based on asking prices.

2. THE ROOT CAUSE — Treating a working personal utility as proof of a commercially sustainable, permitted product. Feature completeness answers whether the app runs; it does not establish that customers can safely rely on it or that its output makes them money.

3. THE MISSED SIGNAL — The strongest warning is the platform’s current terms expressly prohibiting scraper/bot access and monitoring. The competitive signal matters too: Carousell already sells a Plus subscription that includes saved searches, and a public free project advertises Carousell-to-Telegram alerts. No paid users, retention, realized savings, or permission evidence surfaced in the project review.

4. THE ALTERNATIVE — Do not broadly promote the scraper or sink time into SaaS. First talk to a narrow group of active Singapore buyers about the expensive, repetitive decisions they struggle with, and ask what they would pay for a compliant tool. In parallel, seek permission or identify an authorized data source. Only offer a small paid pilot after both a real buying signal and a permitted data path exist. If those conditions fail, keep the project as a portfolio asset or test selling the code as an asset with modest expectations.

=== CONFIDENCE ===
confidence: high
assumptions: Current terms apply to intended use; commercial users need durable and permitted access; no contrary customer or revenue evidence exists outside the inspected project.
what_would_change_my_mind: Written platform permission or a reliable authorized data source; several target users paying for a narrowly defined outcome; repeated evidence that the product generates value users can verify.
unknowns: User’s own live operating history, customer conversations, target niche and whether platform permission can be obtained.


### First Principles

REFRAMING A: Discard the assumption that a working product is already a business. Buyers pay for a recurring outcome they trust, not feature count or passing tests. With no observed users, retention, willingness to pay, or verified profit outcomes—and a data source whose terms prohibit automated monitoring—the project is technically substantial but commercially unproven. Validate one buyer segment’s pain and a permitted data path before promoting or building a hosted service.

REFRAMING B: Discard the assumption that “sellable” means a subscription product. Source code could be transferred as an asset, but a buyer would value it by what they can lawfully operate, maintain, and reuse. The current Carousell scraping dependency weakens that value; tests and NAS packaging help, while no sales evidence or clear license/transfer case is established. An asset sale is conceivable, but there is no basis to estimate a price.

REFRAMING C: Discard the assumption that the choice is between promotion and abandonment. The project may already earn portfolio value and serve its creator. Preserve that value while doing a small discovery test; pause commercialization if prospects require prohibited scraping or will not pay for a compliant alternative. That limits opportunity cost without requiring a full SaaS build.

STRONGEST: A — it answers the user’s revenue goal with the key gate: verify a specific paying need that can be served through an authorized, dependable data source. The product is plausibly sellable as code, but evidence does not support broad promotion, and building SaaS first would multiply costs before resolving its core dependency.
RUNNER-UP: C — it recognizes a useful middle path and values the existing work even if no business emerges. It catches the personal/portfolio return that a revenue-only test misses, but does not define what a buyer might acquire.

=== CONFIDENCE ===
confidence: medium
assumptions: The user prioritizes first revenue; inspected workspace evidence is representative; the cited current terms apply to the intended use.
what_would_change_my_mind: Several target users commit to pay for a sharply defined workflow; Carousell provides written permission or a stable authorized data interface; a buyer makes a concrete source/IP offer.
unknowns: User interviews, scraper reliability over time, legal ownership/license and transferable rights, willingness to pay, and whether another compliant data source works.


### Expansionist

OPTION X: Partner with a refurbisher or marketplace data provider that can supply listings under permission — upside: H / effort delta: H. One credible partner could resolve the central data-access barrier and reveal a real buyer, but partnership and integration work are substantial.

OPTION Y: Sell deployment and customization to self-hosting marketplace resellers — upside: M / effort delta: M. A one-time setup fee may fit the current LAN/NAS design better than SaaS, but support and the same scraping restriction limit scale.

OPTION Z: Test an import-first, marketplace-neutral deal-analysis tool using user-provided or otherwise authorized listing data — upside: M / effort delta: M. It could reuse the scoring, duplicate handling, and dashboard while removing dependence on scraping Carousell; importing useful data and finding a differentiated buyer remain real work.

DOMINANT: Z — because it preserves the strongest reusable product work while testing whether deal analysis itself is valuable, without making prohibited automated access the commercial foundation. Keep this as a small prototype or mock-data demonstration until buyers and a permitted source are confirmed.

WHY IT DOMINATES THE USER'S OPTIONS: Broad promotion would market an acquisition method the platform terms prohibit; hosted SaaS adds security and support burden to an app built for a trusted household. A source-code sale may find a buyer, but the buyer inherits that dependency. Niche discovery is still the right next step, but frame interviews around a data-source-independent outcome—finding mispriced inventory—and ask what inputs buyers can lawfully provide. If nobody will pay for that outcome, stop before the refactor. If demand is specifically for Carousell automation, seek written permission or an authorized source before piloting. These are directions to validate, not proven valuations.

=== CONFIDENCE ===
confidence: medium
assumptions: Some deal-analysis logic transfers without scraping; prospective buyers can supply or access data through an authorized path.
what_would_change_my_mind: Written permission or partner data makes the existing Carousell workflow viable; alternatively, interviews show nobody values the analysis apart from automated alerts.
unknowns: Who the strongest buyer segment is, what data they can provide, and whether they will pay for analysis or setup.


### Outsider

FIELD: I’m reading this as a medical-device quality engineer: before a tool reaches users, verify the intended use, safety constraints, performance evidence, and who accepts responsibility when it fails.

NAIVE READ: Someone has built a capable prototype and asks whether to advertise it or sell it. The test suite says its programmed behaviors pass; it says nothing about whether buyers rely on it, whether the estimates improve decisions, or whether it can keep operating against its data source.

BUBBLE SPOTS: “Sellable” blends two products with different evidence: recurring access to a service and transfer of source code. “Deal detection” can sound like verified savings even though this valuation uses current asking prices, not completed sales. “Self-hosted” describes where it runs; it does not answer whether automated access is permitted. Promotion is being considered before the product’s core operating dependency and intended buyer are established.

CROSS-DOMAIN INSIGHT: Use staged qualification gates. First define one buyer and a measurable outcome; test that outcome with a small set of real users. Separately establish a permitted, dependable data path. Only then offer a limited paid pilot with clear limits and observe renewal or repeat use. If either gate fails, broad promotion is premature. A source-code sale is a separate asset transaction: inventory ownership, license, setup burden, and support obligations, then seek actual buyer interest before assigning it a value. Passing software tests is necessary evidence of workmanship, not product acceptance.

=== CONFIDENCE ===
confidence: high
assumptions: The inspected workspace fairly represents the current product; no customer validation or written platform permission exists beyond the supplied evidence.
what_would_change_my_mind: Evidence of repeat customers, measured buyer outcomes, and a permitted data source.
unknowns: Actual usage and support history, target niche, legal ownership and license, and any interested acquirer.


### Executor

**OODA STAGE:** Orient/Decide. You have enough product and market information to choose the next experiment; you do not yet have enough evidence for a sales forecast.

**RICE (illustrative only):** Reach counts qualified buyer conversations or prospects in an initial small test, not a market-size estimate. Impact uses 1–3; confidence reflects how well this project’s evidence supports the outcome. Scores are relative planning aids.

| Option | Reach | Impact | Confidence | Effort | Score |
|---|---:|---:|---:|---:|---:|
| Broad promotion of current product | 10 | 2 | 10% | 2 weeks | 1.0 |
| Niche discovery, then conditional paid pilot | 5 | 3 | 35% | 1 week | 5.3 |
| Build hosted SaaS | 10 | 3 | 10% | 8 weeks | 0.4 |
| Sell source as an asset | 3 | 2 | 10% | 2 weeks | 0.3 |
| Pause commercialization; retain portfolio value | 0 revenue prospects | 1 | 90% | 0.1 weeks | 0 |

The narrow discovery test ranks highest because it can test willingness to pay before substantial build or promotion effort. Its score is still speculative. A pilot also depends on a permitted, dependable data source: the current Carousell terms prohibit scraper and bot access, while the project’s core workflow depends on scraping. A hosted version would add support, security, and reliability work before that issue is resolved.

**DATA COMPLETENESS CHECK**

- Qualified users’ willingness to pay for a specific workflow: **unknown**.
- Permission or a dependable authorized data source: **unknown**.
- Live reliability and outcomes, including whether deal estimates help users save or earn money: **unknown**.

**STATUS: DRAFT — BLOCKED ON** those three inputs for a confident go-to-market decision.

=== CONFIDENCE ===
confidence: medium
assumptions: The initial test is small; RICE inputs are illustrative, not forecasts; the inspected workspace reflects the evidence currently available.
what_would_change_my_mind: Several target users commit to a paid pilot; the data-access path is authorized; real usage demonstrates reliable, valuable outcomes.
unknowns: The three inputs in the data-completeness check.


## Peer reviews

Consensus scores: {"scores": [5, 4, 4, 4, 5], "mean": 4.4}

### Reviewer 1

1. **STRONGEST: B.** It separates recurring service sales from a source-code asset sale, then gives useful gates for the former: identify a buyer and measurable outcome, secure a permitted and dependable data path, and only then run a paid pilot and check for repeat use. It also correctly treats passing tests as workmanship evidence, not proof customers will accept the product.

2. **EXPLOITABLE WEAKNESS:** B offers no concrete low-cost test or pass/fail threshold. “A small set” of users and a “limited paid pilot” leave the decision maker guessing what evidence justifies spending more time; its medical-device lens may also impose more process than this small first-revenue experiment needs.

3. **COLLECTIVE MISS:** None turns discovery into a decision rule sized to the stated 20 hours/week and S$100/month constraints. A’s RICE scores are explicitly illustrative, while “several” users and a “small group” elsewhere do not say what level of commitment is enough to proceed.

4. CONSENSUS STRENGTH: 5. All advise against broad promotion or SaaS investment before validating a buyer and a permitted data path. The council would have been more useful if asked to propose competing experiments with explicit pass/fail criteria; the recommendations largely converge.


### Reviewer 2

1. **Strongest: E.** It separates subscription access from selling the code, which changes what “sellable” means. It also preserves portfolio and personal value while setting a clear commercial gate: validate a paying need and an authorized data path before promotion or SaaS investment.

2. **Most exploitable weakness in E:** “Several target users” and a “sharply defined workflow” are not decision thresholds. An opponent could ask how many prospects, what price commitment, and by when would justify continuing.

3. **Collective miss:** None turns the advice into a concrete first-revenue experiment with a target, price ask, timebox, and pass/fail threshold that fits the user’s stated time and budget. A’s illustrative RICE table is not such a threshold.

4. The advisors converge strongly on delaying broad promotion and hosted SaaS until demand and permitted data access are established, while differing on the path to test. A forced comparison of the Carousell-specific pilot and C’s import-first alternative, with measurable decision thresholds, would make the council more useful.
CONSENSUS STRENGTH: 4


### Reviewer 3

1. **Strongest: B.** It separates subscription service from source-code transfer, calls out that asking-price estimates are not verified savings, and gives usable gates: define a buyer and outcome, secure a permitted data path, then run a bounded paid pilot. That helps avoid mistaking passing tests for market acceptance.

2. **Most exploitable weakness:** B leaves the target buyer and differentiation unspecified. Carousell Plus already includes saved searches, and a free alert tool exists; an opponent could say B's discovery process does not yet identify why anyone would choose this product. C's import-first angle is a more concrete hypothesis to test.

3. **Collective miss:** None turns the recommendation into a decision rule tied to the user's 20 hours per week and S$100 monthly budget: what minimum evidence (such as paid commitments) justifies the next spend, and how much time/money to cap the test at. “Small discovery” is still underspecified for a first-revenue goal.

4. CONSENSUS STRENGTH: 4 — all reject broad promotion or SaaS now and favor narrow validation plus an authorized data path. The proposals differ meaningfully, especially C's import-first product direction, so they are not near-identical.


### Reviewer 4

1. **Strongest: E.** It directly answers both meanings of “sellable”: subscription service versus source-code asset. It also connects the recommendation to the first-revenue goal, flags the scraping dependency as a constraint on either path, and preserves portfolio value if commercialization fails.

2. **Exploitable weakness:** E recommends validating a paying need and authorized data path, but gives no concrete experiment, timebox, or threshold for deciding whether that evidence is strong enough. An opponent could call it directionally sound but not yet decision-ready.

3. **Collective miss:** No response turns “small/narrow discovery” into a measurable test with a defined prospect count, willingness-to-pay signal, and stop/go threshold, despite the user's limited time and launch budget.

4. CONSENSUS STRENGTH: 4
The recommendations strongly converge against broad promotion or SaaS now, while C offers a distinct import-first route. The council would be more useful with a sharper comparison of first-revenue prospects for a compliant pilot versus a source-code sale.


### Reviewer 5

1. **STRONGEST: C.** C adds a concrete path beyond generic customer discovery: test an import-first, marketplace-neutral analysis tool with user-provided or authorized data. That probes whether the valuable outcome is deal analysis while avoiding making prohibited scraping the commercial foundation, and it explicitly says to validate before refactoring.

2. **EXPLOITABLE WEAKNESS:** C assumes user-provided listing data is a viable permitted path. Buyers may still be restricted from collecting or sharing that data, so the alternative needs its own terms and workflow check before it can support a pilot.

3. **COLLECTIVE MISS:** No response sets a bounded experiment with a falsifiable threshold, such as a timebox and how many target buyers must commit to a specific paid pilot before further work. “Several” or “small discovery” leaves the stop/go decision subjective.

4. CONSENSUS STRENGTH: 5. The council nearly agrees: don’t broadly promote or build SaaS yet; first establish demand and permitted data access. It would be more useful with an assigned dissenting case—such as whether to prioritize a source-code asset sale over a compliant niche product—rather than five versions of the same gate.


## Debate

### Prosecutor

The consensus makes permitted automated data access a prerequisite for learning whether buyers will pay. That lets Carousell’s terms veto a workflow that could be tested with buyer supplied listings or exports, without scraping. It even names import first as an option, then sidelines it as unvalidated instead of treating it as the cheapest way to test the core value: cost adjusted valuation, price history, duplicate grouping and feedback.

The ignored signal is that much of the product’s decision support is separable from its scraper. If Lev follows the recommendation literally, he could spend scarce time seeking permission and interviewing users about a hypothetical compliant product, while never testing whether buyers will pay for the existing analysis workflow with manual inputs. A false negative would kill a viable decision tool because its current ingestion method is prohibited.

The single confirming evidence: one buyer pays for and repeats a pilot using buyer supplied listing data, with no bot access.


### Defender

1. CONCEDE: The scraper is separable from the analysis. A manual, buyer-supplied-data pilot could test whether valuation, price history and duplicate grouping help buyers without bot access. Treating permitted scraping as a prerequisite to learning would be too restrictive.

2. REBUT: This changes the first experiment, not the case against broad promotion or SaaS. The inspected materials show no observed buyers, revenue, repeat use or demand interviews. The valuation requires five compatible asking listings from three sellers and estimates resale value from asking prices; it is not evidence of realized profit. A paid pilot using buyer data is the narrow conditional pilot the consensus supports, not evidence for scaling.

3. COUNTER-EVIDENCE: The README describes a local tool for one trusted household, not a hosted product. Carousell Plus offers saved searches for S$4.99/month, while a free community monitor advertises alerts, so alerting alone faces substitutes. The 180 passing tests establish test-suite results, not live reliability or customer value.

4. REMAINING RISK: Buyer-supplied data may be sparse or fail to support useful decisions, and one repeat buyer would not establish broader demand. Track usable-data rates, paid repeat use and decisions informed; keep bot access off during this test.


## Chairman Consensus

Council confidence: medium  (2/5 advisors high, 3/5 medium, 0/5 low)
Dominant assumption: First revenue requires a specific buyer outcome that can be delivered through a permitted, dependable data path.
Breakers: Multiple target buyers pay and repeat for a defined workflow; written permission or an authorized data partner supports reliable operation.

## Where the council agrees

- The current project is a capable personal tool, but there is no evidence in the inspected materials of customers, revenue, retention, verified savings, or live reliability; 180 passing tests establish programmed behavior only. (Red Team, First Principles, Expansionist, Outsider, Executor)
- Broadly promoting the current Carousell scraper or building hosted SaaS now is premature: the Terms of Service prohibit automated monitoring, and hosting would add reliability, security, and support work. (Red Team, First Principles, Expansionist, Outsider, Executor)
- A deal-analysis or alerting offer needs differentiation and a buyer outcome beyond feature count: Carousell Plus offers saved searches and a free community monitor advertises alerts, while the bot’s valuation uses asking prices rather than proven sale prices or profit. (Red Team, First Principles, Expansionist, Outsider, Executor)
- Subscription sales and selling the source code are different propositions. A code transfer is conceivable, but there is no observed buyer or established value; the README documents no open-source license, and ownership, dependencies, and transfer terms still need review. (First Principles, Expansionist, Outsider, Executor; Red Team treats code sale as a fallback)
- Keep the project’s personal and portfolio value while running only a small, evidence-seeking commercial test. (Red Team, First Principles, Expansionist, Outsider, Executor)

## Where the council clashes

The real disagreement is about the first test. Red Team and First Principles lean toward identifying a niche and establishing a permitted data path before a paid pilot; Outsider recommends staged qualification gates. Expansionist argues for testing marketplace-neutral analysis first with mock or buyer-provided data, and the debate’s Defender concedes that this can test value without scraping. Expansionist is more persuasive for early learning: permission need not block interviews or a mock demonstration, but user-supplied data is only an assumption until its source and use are checked. Any live pilot must use inputs the buyer is permitted to provide; do not automate Carousell access.

## Blind spots

The peer reviews correctly identified that “small discovery” and “several buyers” are not stop/go rules. Expansionist’s import-first path also remains a hypothesis: buyers may lack enough usable listings or authority to share them. The valuation requires five compatible listings from three sellers, so test whether the workflow can produce useful decisions on actual permitted inputs. A source sale needs its own diligence on ownership, third-party dependencies, setup burden, and transfer rights; a public repository does not itself place owned code in the public domain. No market price can be inferred from this review.

## Recommendation

The current project is not evidenced as a sellable subscription product, and broad promotion is not worth doing now. Selling the code as an asset is possible in principle, but there is no buyer evidence and transferability has not been established. Spend at most six hours and S$0 on discovery preparation and, once outreach is authorized, five qualified buyer conversations; continue only if at least two commit to a paid pilot at a price they specify for a workflow using permitted inputs, otherwise pause commercialization and retain its personal or portfolio value.

## One thing to do first

Within 48 hours, prepare a short mock-data demonstration of the analysis workflow and five questions that test buyer pain, data provenance, and willingness to pay, without contacting prospects.


## Chairman Dissent

## Where the council agrees

The current scraper is the decisive commercialization constraint: Carousell’s terms prohibit automated access and monitoring, so self-hosting does not make that acquisition method suitable to promote. Any operating pilot needs permission or another permitted input path. Separately, there is no observed evidence in the reviewed materials of customers, repeat use, revenue, or verified savings. The 180 passing tests establish a useful engineering baseline, while the valuation still estimates from asking prices and rejects weak comparisons; neither proves buyers will trust it or profit from it.

Those are load-bearing because promoting the current workflow risks selling an unreliable and contractually fragile promise. Carousell Plus and a free alerting project also make “find listings and notify me” a weak standalone distinction. They do not establish that the analysis features have no value.

## Where the council clashes

The strongest dissent is the Prosecutor’s point: the council risks letting the scraper veto learning about the separate analysis workflow. Duplicate grouping, price history, and cost-adjusted comparisons can be demonstrated with mock or manually supplied listings. Requiring platform permission before even interviewing buyers or showing a mockup would waste time and could produce a false negative about the product’s core value. The defender concedes this; that is persuasive for discovery.

It does not justify broad promotion or an operating pilot yet. “Buyer-supplied” does not automatically mean the buyer may share or use the data this way, and sparse inputs may not satisfy the tool’s comparison threshold. So I favor the dissent’s sequence for learning—mock demonstration first—while keeping the consensus gate for live use: verify the input rights and usefulness before a paid pilot operates. One repeat buyer would be a meaningful signal, not proof of a scalable business.

The other interpretation of “sellable” is a source-code asset. A public repository has no documented open-source license, but ownership, third-party dependencies, and transfer rights remain unverified. A buyer could conceivably acquire owned code; there is no evidence here for a price or a ready-to-transfer package.

## Blind spots

The advisors converge on validation but leave it vague. None defines a first-revenue test with a time cap and a decision threshold, despite the user’s limited project time and S$100 monthly budget. The import-first concept is only a hypothesis: no prospect has validated that manual data is convenient, permitted, sufficiently complete, or worth paying for. Nor does this review establish live scraper reliability, the user’s operating history, or whether any niche values analysis more than alerts.

## Recommendation

Treat the project as technically substantial and potentially sellable as code, but not ready for broad promotion, subscription claims, or hosted SaaS. Preserve its personal and portfolio value. Test whether a narrow group of active buyers will pay for the analysis workflow without marketing scraper access. Do not estimate an asset-sale price until ownership and transferability are checked.

Cap the first discovery round at **8 project hours over two weeks and S$0 spend** after the exam. Use mock data for interviews and demonstrations; ask what outcome buyers would pay for and what they would actually pay, without anchoring them to an invented price. **Go** to a pilot only if at least one target buyer pays an agreed fee and books a repeat use, and the data path for that pilot is confirmed permitted. Otherwise stop commercialization work and retain the project as a portfolio asset. Do not run automated collection for this test.

## One thing to do first

Prepare a short mock-data demonstration of the analysis, clearly labeling its estimates as based on asking prices. Use it to test whether buyers value the decision support independently of listing alerts; no live listing collection or outreach is authorized by this assessment.


## Dissent Ledger

## Dissent Ledger

- DISSENT PRESERVED: One buyer who pays and books a repeat use can justify a bounded pilot; that is a learning signal, not proof of scalability — Dissent’s chairman sets this threshold because the advisors left first-revenue criteria undefined, while Consensus requires two buyers to commit.
- DISSENT PRESERVED: No evidence shows that any niche values analysis more than alerts — Dissent’s blind-spot synthesis makes the first test’s purpose explicit: establish that analysis has independent value, not just generic buyer interest. No individual advisor is credited with this observation in the verdict.

NOTE: Chairman-Dissent recommends going to a pilot only if one buyer pays an agreed fee and books a repeat use, after an 8-hour/two-week discovery round; Chairman-Consensus requires two buyers to commit to a paid pilot after up to six hours of preparation and five qualified conversations. The user should read both full verdicts.


## Full verdict

Council confidence: medium  (2/5 advisors high, 3/5 medium, 0/5 low)
Dominant assumption: First revenue requires a specific buyer outcome that can be delivered through a permitted, dependable data path.
Breakers: Multiple target buyers pay and repeat for a defined workflow; written permission or an authorized data partner supports reliable operation.

## Where the council agrees

- The current project is a capable personal tool, but there is no evidence in the inspected materials of customers, revenue, retention, verified savings, or live reliability; 180 passing tests establish programmed behavior only. (Red Team, First Principles, Expansionist, Outsider, Executor)
- Broadly promoting the current Carousell scraper or building hosted SaaS now is premature: the Terms of Service prohibit automated monitoring, and hosting would add reliability, security, and support work. (Red Team, First Principles, Expansionist, Outsider, Executor)
- A deal-analysis or alerting offer needs differentiation and a buyer outcome beyond feature count: Carousell Plus offers saved searches and a free community monitor advertises alerts, while the bot’s valuation uses asking prices rather than proven sale prices or profit. (Red Team, First Principles, Expansionist, Outsider, Executor)
- Subscription sales and selling the source code are different propositions. A code transfer is conceivable, but there is no observed buyer or established value; the README documents no open-source license, and ownership, dependencies, and transfer terms still need review. (First Principles, Expansionist, Outsider, Executor; Red Team treats code sale as a fallback)
- Keep the project’s personal and portfolio value while running only a small, evidence-seeking commercial test. (Red Team, First Principles, Expansionist, Outsider, Executor)

## Where the council clashes

The real disagreement is about the first test. Red Team and First Principles lean toward identifying a niche and establishing a permitted data path before a paid pilot; Outsider recommends staged qualification gates. Expansionist argues for testing marketplace-neutral analysis first with mock or buyer-provided data, and the debate’s Defender concedes that this can test value without scraping. Expansionist is more persuasive for early learning: permission need not block interviews or a mock demonstration, but user-supplied data is only an assumption until its source and use are checked. Any live pilot must use inputs the buyer is permitted to provide; do not automate Carousell access.

## Blind spots

The peer reviews correctly identified that “small discovery” and “several buyers” are not stop/go rules. Expansionist’s import-first path also remains a hypothesis: buyers may lack enough usable listings or authority to share them. The valuation requires five compatible listings from three sellers, so test whether the workflow can produce useful decisions on actual permitted inputs. A source sale needs its own diligence on ownership, third-party dependencies, setup burden, and transfer rights; a public repository does not itself place owned code in the public domain. No market price can be inferred from this review.

## Recommendation

The current project is not evidenced as a sellable subscription product, and broad promotion is not worth doing now. Selling the code as an asset is possible in principle, but there is no buyer evidence and transferability has not been established. Spend at most six hours and S$0 on discovery preparation and, once outreach is authorized, five qualified buyer conversations; continue only if at least two commit to a paid pilot at a price they specify for a workflow using permitted inputs, otherwise pause commercialization and retain its personal or portfolio value.

## One thing to do first

Within 48 hours, prepare a short mock-data demonstration of the analysis workflow and five questions that test buyer pain, data provenance, and willingness to pay, without contacting prospects.


## Dissent Ledger

- DISSENT PRESERVED: One buyer who pays and books a repeat use can justify a bounded pilot; that is a learning signal, not proof of scalability — Dissent’s chairman sets this threshold because the advisors left first-revenue criteria undefined, while Consensus requires two buyers to commit.
- DISSENT PRESERVED: No evidence shows that any niche values analysis more than alerts — Dissent’s blind-spot synthesis makes the first test’s purpose explicit: establish that analysis has independent value, not just generic buyer interest. No individual advisor is credited with this observation in the verdict.

NOTE: Chairman-Dissent recommends going to a pilot only if one buyer pays an agreed fee and books a repeat use, after an 8-hour/two-week discovery round; Chairman-Consensus requires two buyers to commit to a paid pilot after up to six hours of preparation and five qualified conversations. The user should read both full verdicts.


## Sources

- [Carousell Plus official pricing and benefits](https://college.carousell.com/carousell-plus/)

- [Current Carousell terms, section 2](https://support.carousell.com/hc/en-us/articles/115011881808-Terms-of-Service)

- [Free Carousell monitoring alternative (claims untested)](https://github.com/theboi/carousell-monitoring)

## Additional source evidence

README.md:773: no explicit open-source license is documented; public availability does not by itself grant reuse rights. Source ownership, dependency licenses and transferable rights were not audited. Both chairmen received this evidence. This adds no proof of buyer interest or an asset valuation.

## Validation

npm test: 180 passed, 0 failed, 0 skipped. Full temporary test log: /tmp/carousell-council-tests.log. Test success is not proof of market demand, live scraper reliability or realized profit.
