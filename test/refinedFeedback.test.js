import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const directory = await mkdtemp(path.join(os.tmpdir(), "carousell-feedback-snapshot-"));
process.env.CAROUSELL_DB_PATH = path.join(directory, "test.db");
const { closeDatabase, writeJson } = await import("../src/store.js");
const { saveRefinedListingLabel } = await import("../src/refinedFeedback.js");
after(async () => { closeDatabase(); await rm(directory, { recursive: true, force: true }); });

test("feedback preserves point-in-time price, product and comparable evidence", async () => {
  const at = new Date().toISOString();
  await writeJson("listings", [50, 51].map((id) => ({ id, title: `Nvidia RTX 3070 8GB item ${id}`, category: "graphics card", condition: "good", current_price: 500, seller_id: `seller-${id}`, description: "Working graphics card with tested condition and product details", scraped_at: at })));
  const label = await saveRefinedListingLabel(50, "overpriced");
  assert.equal(label.feedback_type, "price");
  assert.equal(label.price_snapshot, 500);
  assert.deepEqual(label.product_snapshot.product_keys, ["rtx:3070-base-8gb"]);
  assert.equal(label.valuation_snapshot.comparable_count, 1);
  assert.equal(label.model_summary.example_count, 0);
  const paired = await Promise.all([saveRefinedListingLabel(50, "good_deal"), saveRefinedListingLabel(51, "spam")]);
  assert.equal(paired[0].model_summary.trained_at, paired[1].model_summary.trained_at);
  assert.equal(paired[0].model_summary.example_count, 2);
});
