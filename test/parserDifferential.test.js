import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { extractListingsFromHtml } from "../src/carousellSearch.js";
import { buildPageSnapshot } from "../src/scrapePageDiagnostics.js";

test("Next data keeps traversal order, duplicate replacement and nested entities", () => {
  const first = { url: "/p/item-123456", title: "First title", price: "S$20" };
  const second = { ...first, url: "/p/item-234567", title: "Next item" };
  const payload = JSON.stringify([first, { nested: [second, { ...first, title: "New &amp;lt; title" }] }]);
  const html = `<SCRIPT id="__NEXT_DATA__">${payload}</SCRIPT><script>ignored</script>`;
  const rows = extractListingsFromHtml(html, "q");
  assert.deepEqual(rows.map(row => row.title), ["New < title", "Next item"]);
  assert.equal(rows[0].current_price, 20);
});

test("deep Next data uses an iterative walk", () => {
  const item = '{"url":"/p/item-123456","title":"Deep item","price":"S$20"}';
  const html = `<script id="__NEXT_DATA__">${"[".repeat(12000)}${item}${"]".repeat(12000)}</script>`;
  assert.equal(extractListingsFromHtml(html, "q")[0].title, "Deep item");
});

test("structure detection excludes mixed-case script and style blocks and respects the prefix", () => {
  const detect = html => buildPageSnapshot({ html }).expected_search_structure;
  const hidden = "<STYLE media='all'>filter</STYLE><script>recent</SCRIPT>";
  assert.equal(detect(hidden + "<script>filter</script>"), false);
  assert.equal(detect(hidden + "sort by<script></script>"), true);
  assert.equal(detect("x".repeat(5000) + "filter"), false);
});

test("listing snapshots isolate mutable reads and refresh after local and external writes", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "listing-cache-"));
  process.env.CAROUSELL_DB_PATH = path.join(dir, "fixture.db");
  const store = await import("../src/store.js");
  const other = new DatabaseSync(process.env.CAROUSELL_DB_PATH);
  try {
    const item = { id: 1, title: "Original", image_urls: ["a"], current_price: 10 };
    await store.writeJson("listings", [item]);
    const rows = store.readListingSnapshot();
    assert.throws(() => rows[0].image_urls.push("b"), TypeError);
    rows.pop();
    const mutable = await store.readJson("listings");
    mutable[0].title = "Unsaved";
    mutable[0].image_urls.push("b");
    assert.equal(store.readListingSnapshot()[0].title, "Original");
    assert.deepEqual((await store.getState()).listings[0].image_urls, ["a"]);
    const saved = store.bulkUpsertListings([{ id: 1, title: "Local" }, { id: 3, title: "Third" }, { id: 2, title: "Second" }]);
    saved[0].title = "Unsaved";
    assert.deepEqual(store.readListingSnapshot().map(row => row.id), [1, 2, 3]);
    assert.throws(() => store.bulkUpsertListings([{ id: 1, title: "Rollback" }, { id: 4, carousell_id: "manual-2" }]));

    assert.equal(store.readListingSnapshot()[0].title, "Local");
    other.prepare("UPDATE listings SET payload = ? WHERE id = 1").run(JSON.stringify({ ...item, title: "External" }));
    assert.equal((await store.getState({ readonlyListings: true })).listings[0].title, "External");
    const db = store.getDatabase();
    db.exec("BEGIN; DELETE FROM listings");
    assert.equal(store.readListingSnapshot().length, 0);
    db.exec("ROLLBACK");
    assert.equal(store.readListingSnapshot().length, 3);
    await store.writeJson("listings", []);
    assert.deepEqual(store.readListingSnapshot(), []);
  } finally {
    other.close();
    store.closeDatabase();
    rmSync(dir, { recursive: true, force: true });
  }
});
