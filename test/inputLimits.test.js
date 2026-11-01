import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

test("local text budgets reject oversized writes without partial imports", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "carousell-input-limits-"));
  process.env.CAROUSELL_DB_PATH = path.join(dir, "test.db");
  const { server } = await import("../src/server.js");
  const { getDatabase, closeDatabase, readJson, getWatchedSearches, upsertWatchedSearch } = await import("../src/store.js");
  assert(getDatabase(), "Integration test must use isolated SQLite, never JSON fallback");
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (route, body, method = "POST") => fetch(base + route, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    for (const [route, body, field] of [
      ["/api/watchlist", { query: "q".repeat(201) }, "query"],
      ["/api/watchlist", { query: "GPU", category: "c".repeat(121) }, "category"],
      ["/api/filters/blacklist", { phrase: "p".repeat(201) }, "phrase"],
      ["/api/filters/blacklist", { phrase: "WTB", reason: "r".repeat(501) }, "reason"],
      ["/api/price-targets", { query: "q".repeat(201), target_price: 250 }, "query"],
      ["/api/price-targets", { query: "GPU", target_price: 250, notes: "n".repeat(1001) }, "notes"],
      ["/api/search", { query: "q".repeat(201), mode: "local" }, "query"]
    ]) await t.test(`${route} rejects oversized ${field}`, async () => {
      const response = await send(route, body);
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, new RegExp(field));
    });
    await t.test("web search rejects oversized input before invoking the scraper", async () => {
      const response = await send("/api/search", { query: "q".repeat(201), mode: "web" });
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /query/);
    });
    await t.test("accepted boundaries and legacy watch toggles preserve values", async () => {
      const response = await send("/api/watchlist", { query: "q".repeat(200), category: "c".repeat(120) });
      assert.equal(response.status, 201);
      const watch = await response.json();
      const legacy = { ...watch, query: "legacy".repeat(50) };
      getDatabase().prepare("UPDATE watched_searches SET query = ?, payload = ? WHERE id = ?").run(legacy.query, JSON.stringify(legacy), watch.id);
      const patched = await send(`/api/watchlist/${watch.id}`, { active: false }, "PATCH");
      assert.equal(patched.status, 200);
      assert.equal((await patched.json()).query, legacy.query);
      assert.throws(() => upsertWatchedSearch({ query: "q".repeat(201) }), /query/);
      const invalidPatch = await send(`/api/watchlist/${watch.id}`, { query: "q".repeat(201) }, "PATCH");
      assert.equal(invalidPatch.status, 400);
    });
    await t.test("filter and target boundaries are accepted, and target toggles preserve text", async () => {
      const filter = await send("/api/filters/blacklist", { phrase: "p".repeat(200), reason: "r".repeat(500) });
      assert.equal(filter.status, 201);
      const response = await send("/api/price-targets", { query: "q".repeat(200), target_price: 250, notes: "n".repeat(1000), watch: false });
      assert.equal(response.status, 201);
      const target = await response.json();
      const patched = await send(`/api/price-targets/${target.id}`, { active: false }, "PATCH");
      assert.equal(patched.status, 200);
      assert.equal((await patched.json()).notes, target.notes);
      assert.equal((await send(`/api/price-targets/${target.id}`, { query: "q".repeat(201) }, "PATCH")).status, 400);
    });
    await t.test("invalid import validates every entry before changing any collection", async () => {
      const filters = await readJson("filters");
      const watches = getWatchedSearches();
      const config = await readJson("config");
      for (const invalid of [
        { watchedSearches: [{ query: "q".repeat(201) }], filters: [{ phrase: "valid" }], config: {} },
        { watchedSearches: [], filters: [{ phrase: "valid", reason: "r".repeat(501) }], config: {} },
        { watchedSearches: [], filters: [], config: { priceTargets: [{ query: "q".repeat(201), target_price: 1 }] } }
      ]) {
        const response = await send("/api/import", invalid);
        assert.equal(response.status, 400);
        assert.deepEqual(await readJson("filters"), filters);
        assert.deepEqual(getWatchedSearches(), watches);
        assert.deepEqual(await readJson("config"), config);
      }
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
    closeDatabase();
    await rm(dir, { recursive: true, force: true });
  }
});
