import test from "node:test";
import assert from "node:assert/strict";
import { applyScopedDuplicateInfo, buildScopedDuplicateGroups, duplicateImageIdentity, DUPLICATE_GROUP_LOOKBACK_DAYS } from "../src/duplicateGroups.js";

const baseDate = "2026-07-08T00:00:00.000Z";

function listing(overrides) {
  return {
    id: overrides.id,
    title: overrides.title || "RTX 3070 Gaming X Trio",
    category: overrides.category || "graphics card",
    seller_id: overrides.seller_id || "seller-a",
    current_price: overrides.current_price || 300,
    scraped_at: overrides.scraped_at || baseDate,
    image_urls: overrides.image_urls || [],
    ...overrides
  };
}

test("different image paths with identical query strings are not grouped", () => {
  const query = "?impolicy=resize&width=640&height=640&quality=80";
  const items = applyScopedDuplicateInfo([
    listing({ id: 1, seller_id: "seller-a", image_urls: [`https://media.karousell.com/media/photos/products/photo-a.jpg${query}`] }),
    listing({ id: 2, seller_id: "seller-b", image_urls: [`https://media.karousell.com/media/photos/products/photo-b.jpg${query}`] })
  ]);

  assert.notEqual(duplicateImageIdentity(items[0].image_urls[0]), duplicateImageIdentity(items[1].image_urls[0]));
  assert.equal(items[0].duplicate_count, 1);
  assert.equal(items[1].duplicate_count, 1);
  assert.notEqual(items[0].duplicate_group_id, items[1].duplicate_group_id);
});

test("same image path with different query strings is grouped", () => {
  const path = "https://media.karousell.com/media/photos/products/shared-photo.jpg";
  const items = applyScopedDuplicateInfo([
    listing({ id: 1, image_urls: [`${path}?impolicy=resize&width=320`] }),
    listing({ id: 2, image_urls: [`${path}?impolicy=resize&width=960`] })
  ]);

  assert.equal(duplicateImageIdentity(items[0].image_urls[0]), duplicateImageIdentity(items[1].image_urls[0]));
  assert.equal(items[0].duplicate_group_id, items[1].duplicate_group_id);
  assert.equal(items[0].duplicate_count, 2);
  assert.equal(items[1].duplicate_count, 2);
});

test("image match alone does not group unrelated categories", () => {
  const path = "https://media.karousell.com/media/photos/products/shared-photo.jpg";
  const items = applyScopedDuplicateInfo([
    listing({ id: 1, category: "graphics card", title: "RTX 3070", image_urls: [path] }),
    listing({ id: 2, category: "pc case", title: "Lian Li Dan A3", image_urls: [path] })
  ]);

  assert.equal(items[0].duplicate_count, 1);
  assert.equal(items[1].duplicate_count, 1);
});

test("old listings outside the lookback window are not grouped", () => {
  const path = "https://media.karousell.com/media/photos/products/shared-photo.jpg";
  const items = applyScopedDuplicateInfo([
    listing({ id: 1, scraped_at: "2026-07-08T00:00:00.000Z", image_urls: [path] }),
    listing({ id: 2, scraped_at: "2026-05-01T00:00:00.000Z", image_urls: [path] })
  ]);

  assert.equal(DUPLICATE_GROUP_LOOKBACK_DAYS, 30);
  assert.equal(items[0].duplicate_count, 1);
  assert.equal(items[1].duplicate_count, 1);
});

test("manual split override separates automatic duplicate group", () => {
  const path = "https://media.karousell.com/media/photos/products/shared-photo.jpg";
  const automatic = applyScopedDuplicateInfo([
    listing({ id: 1, image_urls: [path] }),
    listing({ id: 2, image_urls: [`${path}?width=960`] })
  ]);
  const split = applyScopedDuplicateInfo([
    listing({ id: 1, image_urls: [path] }),
    listing({ id: 2, image_urls: [`${path}?width=960`] })
  ], { overrides: [{ listing_id_a: 1, listing_id_b: 2, action: "split" }] });

  assert.equal(automatic[0].duplicate_count, 2);
  assert.equal(split[0].duplicate_count, 1);
  assert.equal(split[1].duplicate_count, 1);
});

test("manual merge override joins otherwise separate listings", () => {
  const merged = applyScopedDuplicateInfo([
    listing({ id: 1, seller_id: "seller-a", title: "RTX 3070 Ventus", image_urls: ["https://media.karousell.com/a.jpg"] }),
    listing({ id: 2, seller_id: "seller-b", title: "3070 GPU", image_urls: ["https://media.karousell.com/b.jpg"] })
  ], { overrides: [{ listing_id_a: 1, listing_id_b: 2, action: "merge" }] });

  assert.equal(merged[0].duplicate_group_id, merged[1].duplicate_group_id);
  assert.equal(merged[0].duplicate_count, 2);
});

test("duplicate matching skips unrelated sellers and photos without scanning every title pair", () => {
  let titleReads = 0;
  const listings = Array.from({ length: 400 }, (_, index) => ({
    id: index + 1, carousell_id: `listing-${index}`, seller_id: `seller-${index}`, category: "gpu",
    get title() { titleReads += 1; return "Nvidia RTX 3070 graphics card"; },
    listed_at: "2026-01-01T00:00:00Z", image_urls: [`https://example.com/photos/${index}.jpg`]
  }));
  const result = buildScopedDuplicateGroups(listings);
  assert.equal([...result.values()].filter(value => value.duplicate_count > 1).length, 0);
  assert.ok(titleReads <= listings.length * 2, `${titleReads} title reads for ${listings.length} listings`);
});

test("candidate indexes preserve cross-category IDs, repeated tokens, and image-only same-seller evidence", () => {
  const listings = [
    { id: 1, carousell_id: "same", category: "gpu", title: "A" },
    { id: 2, carousell_id: "same", category: "phone", title: "B" },
    { id: 3, seller_id: "repeated", category: "gpu", title: "rtx" },
    { id: 4, seller_id: "repeated", category: "gpu", title: "rtx rtx" },
    { id: 5, seller_id: "photo", category: "gpu", title: "alpha", image_urls: ["https://example.com/item.jpg?x=1"] },
    { id: 6, seller_id: "photo", category: "gpu", title: "beta", image_urls: ["https://example.com/item.jpg?x=2"] }
  ];
  const result = buildScopedDuplicateGroups(listings);
  for (const [a, b] of [[1, 2], [3, 4], [5, 6]]) {
    assert.equal(result.get(a).duplicate_group_id, result.get(b).duplicate_group_id);
    assert.equal(result.get(a).duplicate_count, 2);
  }
});

test("Carousell interface icons are not product-photo duplicate evidence", () => {
  const icon = "https://sl3-cdn.karousell.com/components/dm/help@3x.png";
  assert.equal(duplicateImageIdentity(icon), "");
  const grouped = applyScopedDuplicateInfo([
    listing({ id: 1, seller_id: "one", image_urls: [icon] }),
    listing({ id: 2, seller_id: "two", image_urls: [icon] })
  ]);
  assert.equal(grouped[0].duplicate_count, 1);
  assert.equal(grouped[1].duplicate_count, 1);
});
