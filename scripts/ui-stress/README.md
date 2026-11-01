# Development UI stress prototype

Run from the project root:

```sh
node scripts/ui-stress/serve.mjs
```

Open http://127.0.0.1:43719/?data=worst on the NAS. The bottom control switches Demo data, Worst case, Empty, One, 1,284 rows, Error, and Partial error; the selection and current view survive reloads. Horizontal scrolling in this test control exposes additional states on small screens.

This separate static server reads the real public HTML/CSS/scripts and injects fixtures before the application's fetch wrapper. Production files never load the fixtures. API requests are mocked, writes are rejected, and the bot, scheduler, databases, credentials, real searches, and notifications are never started. Sample product images are generated SVGs with extreme aspect ratios; failed media uses a local 404.

Repeat the Chromium audit while this server runs:

```sh
node scripts/ui-stress/check.mjs
node scripts/ui-stress/regressions.mjs
```

Screenshots and measurements default to `/home/pehNAS/AI/Runtime/carousell-bot/ui-stress`, outside source sync. Override with `UI_STRESS_OUTPUT`. The check uses the installed Playwright dependency, inspects six views at 320/1280/2560px, exercises all seven fixture states, light mode and 200% root text size, and checks compact demo/worst layouts. It opens listing details and asserts no horizontal overflow, literal user-text rendering, and 48-to-96 listing batching. It records browser exceptions. The targeted regressions cover all 11 findings, including successful recovery and retaining data after failed refreshes. Root text scaling is not a native browser-zoom test. RTL is not advertised by this app and was not tested. Mock failures test rendering behavior, not backend reliability.

API length validation and import checks run with the Node test suite in a temporary SQLite database. Local budgets are query/phrase 200, category 120, reason 500, and target notes 1,000 characters. New oversized text is rejected rather than truncated. Unchanged legacy watch/target text can still be toggled; scraped listing text is not capped.

See REPORT.md for the original field map, fixes, validation results, and remaining scope. Fixes are in source; this prototype does not deploy or restart the NAS container.
