import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const directory = await mkdtemp(path.join(os.tmpdir(), "carousell-deal-scorer-"));
process.env.CAROUSELL_DB_PATH = path.join(directory, "test.db");
const { closeDatabase } = await import("../src/store.js");
const { buildTopDealsBySearch } = await import("../src/services/dealScorer.js");
after(async () => { closeDatabase(); await rm(directory, { recursive: true, force: true }); });

test("email search valuation uses the shared derived duplicate identity for its candidate", () => {
  const now = new Date();
  const stamp = (offsetMs = 0) => new Date(now.getTime() - offsetMs).toISOString();
  const sharedPhoto = "https://example.invalid/photos/reposted-gpu.jpg";
  const candidate = {
    id: 700, title: "Nvidia RTX 3070 8GB graphics card", category: "graphics card", condition: "good", current_price: 250,
    seller_id: "candidate-seller", seller_rating: 5, seller_review_count: 100, image_urls: [sharedPhoto],
    description: "Fully tested working graphics card with detailed condition and usage information", scraped_at: stamp(60 * 60 * 1000)
  };
  const repost = {
    id: 701, title: "RTX 3070 8GB gaming graphics card repost", category: "graphics card", condition: "good", current_price: 500,
    seller_id: "repost-seller", seller_rating: 5, seller_review_count: 100, image_urls: [sharedPhoto],
    description: "Another listing for a tested working graphics card with full details", scraped_at: stamp()
  };
  const comps = Array.from({ length: 5 }, (_, index) => ({
    id: 710 + index, title: "Nvidia RTX 3070 8GB graphics card", category: "graphics card", condition: "good",
    current_price: 300 + index * 10, seller_id: `outside-${index}`, seller_rating: 5, seller_review_count: 100,
    image_urls: [`https://example.invalid/photos/outside-${index}.jpg`],
    description: "Fully tested working graphics card with detailed condition and usage information", scraped_at: stamp()
  }));
  const [section] = buildTopDealsBySearch({
    listings: [candidate, repost, ...comps], searches: [{ query: "RTX 3070", active: true }], filters: [], labels: [],
    config: { sellers: [], trainingModel: {}, valuation: { mode: "enabled" } }, now
  });
  const deal = section?.deals.find((item) => Number(item.listing.id) === candidate.id);
  assert.ok(deal, "the supported candidate should remain eligible after the repost group is excluded");
  assert.equal(deal.valuation.comparable_count, 5);
  assert.equal(deal.valuation.independent_seller_count, 5);
  assert.equal(deal.valuation.asking_price_estimate, 320);
});
