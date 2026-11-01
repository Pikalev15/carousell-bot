import test from "node:test";
import assert from "node:assert/strict";
import { buildValuationIndex, valueListing, productKeys } from "../src/valuation.js";

const now = new Date("2026-10-31T00:00:00Z");
function fixture() {
  const listing = { id: 99, title: "Nvidia RTX 3070 8GB", category: "graphics card", condition: "good", current_price: 200, description: "Fully working card with test photos and details", seller_id: "target", scraped_at: now.toISOString() };
  const comps = Array.from({ length: 5 }, (_, index) => ({ id: index + 1, title: "Nvidia RTX 3070 8GB", category: "graphics card", condition: "good", current_price: 300 + index * 10, description: "Working card", seller_id: `seller-${index}`, scraped_at: now.toISOString() }));
  return { listing, comps };
}

test("valuation excludes itself and supports recommendations only with independent comparable evidence", () => {
  const { listing, comps } = fixture();
  const value = valueListing(listing, [listing, ...comps], { now });
  assert.equal(value.comparable_count, 5);
  assert.equal(value.independent_seller_count, 5);
  assert.equal(value.asking_price_estimate, 320);
  assert.equal(value.buying_eligible, true);
  assert.equal(value.resale.estimated_asking_price, 288);
});

test("valuation excludes duplicates, stale posts, placeholders and incompatible variants", () => {
  const { listing, comps } = fixture();
  const invalid = [
    { ...comps[0], id: 10, duplicate_group_id: "rep" },
    { ...comps[1], id: 11, duplicate_group_id: "rep" },
    ...comps.slice(2, 4).map((item) => ({ ...item, scraped_at: "2026-01-01T00:00:00Z" })),
    { ...comps[4], id: 12, title: "Nvidia RTX 3080 10GB" },
    { ...comps[4], id: 13, current_price: 1 }
  ];
  const value = valueListing(listing, [listing, ...invalid], { now });
  assert.equal(value.comparable_count, 1);
  assert.equal(value.buying_eligible, false);
});

test("sparse and underpriced-risk candidates are never automatic recommendations", () => {
  const { listing, comps } = fixture();
  const sparse = valueListing(listing, comps.slice(0, 4), { now });
  assert.equal(sparse.supported, false);
  assert.equal(sparse.buying_eligible, false);
  const thin = valueListing({ ...listing, description: "", condition: "unknown" }, comps, { now });
  assert.equal(thin.buying_eligible, false);
  assert.equal(thin.resale.eligible, false);
});

test("candidate seller reposts never count as outside evidence", () => {
  const { listing, comps } = fixture();
  const ownRepost = { ...comps[0], id: 40, seller_id: listing.seller_id, title: "RTX 3070 8GB" };
  const value = valueListing(listing, [listing, ownRepost, ...comps.slice(0, 4)], { now });
  assert.equal(value.comparable_count, 4);
  assert.equal(value.independent_seller_count, 4);
  assert.equal(value.supported, false);
});

test("candidate duplicate groups are excluded from value and comparable age evidence", () => {
  const { listing, comps } = fixture();
  const olderGroupDate = new Date(now.getTime() - 20 * 86400000).toISOString();
  const grouped = [
    { ...comps[0], duplicate_group_id: "candidate-repost", scraped_at: olderGroupDate },
    ...comps.slice(1),
    { ...comps[4], id: 60, seller_id: "seller-5", current_price: 400 }
  ];
  const value = valueListing({ ...listing, duplicate_group_id: "candidate-repost" }, grouped, { now });
  assert.equal(value.comparable_count, 5);
  assert.equal(value.independent_seller_count, 5);
  assert.equal(value.oldest_comparable_days, 0);
});

test("valuation prepares shared price buckets without sorting once per candidate", () => {
  const listings = Array.from({ length: 600 }, (_, index) => ({
    id: index + 1, title: "Nvidia RTX 3070 8GB", category: "graphics card", condition: "good",
    current_price: 250 + index % 50, seller_id: `seller-${index}`, description: "Tested working card with useful condition details",
    scraped_at: now.toISOString()
  }));
  const originalSort = Array.prototype.sort;
  let sortedElements = 0;
  try {
    Array.prototype.sort = function (...args) { sortedElements += this.length; return originalSort.apply(this, args); };
    buildValuationIndex(listings, { now }).forListing({ title: "Nvidia RTX 3070 8GB", condition: "good", current_price: 200, seller_id: "candidate", description: "Working card with test details and condition" });
  } finally { Array.prototype.sort = originalSort; }
  assert.ok(sortedElements <= listings.length * 4, `${sortedElements} elements sorted for ${listings.length} comparable listings`);
});

test("material phone, GPU and capacity variants keep separate conservative keys", () => {
  assert.notDeepEqual(productKeys({ title: "Apple iPhone 15 Pro 128GB" }), productKeys({ title: "Apple iPhone 15 Pro 512 GB" }));
  assert.notDeepEqual(productKeys({ title: "RTX 4070 12GB" }), productKeys({ title: "RTX 4070 Ti 12GB" }));
  assert.notDeepEqual(productKeys({ title: "RTX 3070 8GB" }), productKeys({ title: "RTX 3070 16GB" }));
  assert.notDeepEqual(productKeys({ title: "RX 6800 16GB" }), productKeys({ title: "RX 6800 XT 20GB" }));
  assert.notDeepEqual(productKeys({ title: "RTX 4070 Ti Super 12GB" }), productKeys({ title: "RTX 4070 Ti 12GB" }));
  assert.notDeepEqual(productKeys({ title: "Pixel 9 Pro 128GB" }), productKeys({ title: "Pixel 9 Pro XL 128GB" }));
  assert.notDeepEqual(productKeys({ title: "Ryzen 7 7800X3D" }), productKeys({ title: "Ryzen 7 7800X" }));
  assert.deepEqual(productKeys({ title: "iPhone15Pro128GB" }), productKeys({ title: "Apple iPhone 15 Pro 128 GB" }));
  assert.notDeepEqual(productKeys({ title: "DDR5 16GB 6000MHz" }), productKeys({ title: "DDR5 32GB 6000MHz" }));
  assert.deepEqual(productKeys({ title: "iPhone 15 Pro 1TB" }), productKeys({ title: "iPhone 15 Pro 1000GB" }));
  assert.deepEqual(productKeys({ title: "iPhone 15 Pro", variations: [{ name: "phone_storage", value: "128 GB" }] }), productKeys({ title: "Apple iPhone 15 Pro 128GB" }));
  assert.deepEqual(productKeys({ title: "MSI RTX 3070", variations: [{ name: "gpu_vram", value: "8 GB" }] }), productKeys({ title: "Nvidia RTX3070 8GB VRAM" }));
  assert.deepEqual(productKeys({ title: "RTX 3070 Ti Super 12GB" }), productKeys({ title: "RTX3070TiSuper12GB" }));
  assert.deepEqual(productKeys({ title: "RTX 4070" }), []);
  assert.deepEqual(productKeys({ title: "iPhone 15 Pro" }), []);
  assert.deepEqual(productKeys({ title: "RX 6800 XT" }), []);
  assert.deepEqual(productKeys({ title: "iPhone 15 Pro 128GB", variations: [{ name: "storage", value: "512GB" }] }), []);
  assert.deepEqual(productKeys({ title: "RTX 3070 8GB", variations: [{ name: "gpu_vram", value: "16GB" }] }), []);
  assert.deepEqual(productKeys({ title: "Unknown appliance 512GB" }), []);
});

test("new, like-new, and unknown conditions use explicit comparable groups", () => {
  const { listing, comps } = fixture();
  const likeNew = valueListing({ ...listing, condition: "like_new" }, comps.map((item) => ({ ...item, condition: "good" })), { now });
  const newAgainstUsed = valueListing({ ...listing, condition: "new" }, comps.map((item) => ({ ...item, condition: "good" })), { now });
  const newAgainstNew = valueListing({ ...listing, condition: "sealed" }, comps.map((item) => ({ ...item, condition: "new" })), { now });
  const unknown = valueListing({ ...listing, condition: "unknown" }, comps, { now });
  assert.equal(likeNew.comparable_count, 5);
  assert.equal(newAgainstUsed.comparable_count, 0);
  assert.equal(newAgainstNew.comparable_count, 5);
  assert.equal(unknown.comparable_count, 0);
  assert.equal(unknown.resale.eligible, false);
});

test("only compatible sale offers contribute comparable prices or candidate eligibility", () => {
  const { listing, comps } = fixture();
  const invalidSale = { ...comps[0], id: 15, seller_id: "wtb-seller", post_type: "WTB", title: "RTX 3070 8GB graphics card" };
  const result = valueListing({ ...listing, post_type: "WTB", title: "RTX 3070 8GB graphics card" }, [...comps, invalidSale], { now });
  assert.equal(result.comparable_count, 5);
  assert.equal(result.buying_eligible, false);
  assert.equal(result.resale.eligible, false);
  const noWtbComparable = valueListing(listing, [invalidSale, ...comps.slice(0, 4)], { now });
  assert.equal(noWtbComparable.comparable_count, 4);
  assert.equal(noWtbComparable.supported, false);
});

test("placeholder prices and sale service listings cannot qualify for resale", () => {
  const { listing, comps } = fixture();
  for (const candidate of [{ ...listing, current_price: 1 }, { ...listing, title: "RTX 3070 repair service" }]) {
    const result = valueListing(candidate, comps, { now });
    assert.equal(result.buying_eligible, false);
    assert.equal(result.resale.eligible, false);
  }
});

test("price feedback tightens only the comparable product buying threshold", () => {
  const { listing, comps } = fixture();
  const near = { ...listing, current_price: 260 };
  const key = "rtx:3070-base-8gb";
  const before = valueListing(near, comps, { now });
  const after = valueListing(near, comps, { now, priceFeedback: { [key]: { count: 3, mean_price_ratio: 1.25 } } });
  assert.equal(before.buying_eligible, true);
  assert.equal(after.required_savings_ratio, 0.2);
  assert.equal(after.buying_eligible, false);
  const nearMedian = valueListing(near, comps, { now, priceFeedback: { [key]: { count: 3, mean_price_ratio: 0.9 } } });
  assert.equal(nearMedian.required_savings_ratio, 0.25);
});
