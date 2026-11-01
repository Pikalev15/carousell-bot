const state = {
  listings: [],
  listingOffset: 0,
  listingTotal: 0,
  deals: [],
  filters: [],
  sellers: [],
  labels: [],
  searches: [],
  activity: [],
  alerts: { unread: 0, alerts: [] },
  watchlist: [],
  scheduler: {},
  config: {},
  stats: {},
  trainingModel: {},
  benchmark: {},
  health: {},
  diagnostics: {},
  priceTargets: [],
  loadErrors: {},
  searchResults: [],
  lastQuery: "",
  searchIntent: "any",
  searchJob: null,
  searchPollToken: 0,
  hydrationRefreshStep: 0,
  alertsMarkReadPending: false,
  theme: localStorage.getItem("theme") || "dark",
  density: localStorage.getItem("density") || "comfortable"
};
state.viewLoads = new Map();

const API_TIMEOUT_MS = 30000;
const JOB_STATUS_TIMEOUT_MS = 30000;
const HYDRATION_REFRESH_STEP = 6;
const titleSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const inflightGets = new Map();
// Playwright-backed scraping endpoints launch a real browser, navigate, wait for
// network idle, and hydrate several listing detail pages before responding — this
// routinely takes well over 15s, so they get a much longer budget than everything else.
const SLOW_ENDPOINT_TIMEOUT_MS = 120000;
const SLOW_ENDPOINT_PATTERNS = [/^\/api\/search$/, /^\/api\/listings\/[^/]+\/refresh-details$/, /^\/api\/scheduler\/run$/, /^\/api\/digest\/test$/];

function timeoutForPath(path) {
  if (/^\/api\/search\/jobs\/[^/]+$/.test(path)) return JOB_STATUS_TIMEOUT_MS;
  return SLOW_ENDPOINT_PATTERNS.some((pattern) => pattern.test(path)) ? SLOW_ENDPOINT_TIMEOUT_MS : API_TIMEOUT_MS;
}

const api = {
  async get(path) {
    if (inflightGets.has(path)) return inflightGets.get(path);
    const pending = request(path).finally(() => inflightGets.delete(path));
    inflightGets.set(path, pending);
    return pending;
  },
  async post(path, body) {
    return request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
  },
  async delete(path) {
    return request(path, { method: "DELETE" });
  },
  async patch(path, body) {
    return request(path, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
  }
};

document.querySelectorAll(".nav-button").forEach((button) => {
  button.addEventListener("click", () => showView(button.dataset.view));
});

document.getElementById("browse-listings").addEventListener("click", () => {
  document.querySelector('.nav-button[data-view="listings"]').click();
  document.querySelector("#listings h2").focus({ preventScroll: true });
});

document.getElementById("refresh").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  setButtonBusy(button);
  try {
    await load();
    const partial = Object.keys(state.loadErrors).length > 0;
    showToast(partial ? "Some dashboard data could not be updated" : "Dashboard updated", partial ? "warn" : "info");
  } catch (error) {
    showToast(`Refresh failed: ${error.message}`, "error");
  } finally {
    resetButtonBusy(button);
  }
});
document.querySelectorAll("[data-theme-toggle]").forEach((button) => button.addEventListener("click", () => {
  state.theme = state.theme === "dark" ? "light" : "dark";
  localStorage.setItem("theme", state.theme);
  applyTheme();
}));

document.querySelectorAll("[data-density-toggle]").forEach((button) => button.addEventListener("click", () => {
  state.density = state.density === "compact" ? "comfortable" : "compact";
  localStorage.setItem("density", state.density);
  applyDensity();
  renderAll();
}));
document.getElementById("dashboard-search-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const query = document.getElementById("dashboard-query").value.trim();
    if (!query) return;
    document.getElementById("search-input").value = query;
    showView("search");
    await runSearch("web");
  } catch (error) {
    showToast(`Search failed: ${error.message}`, "error");
  }
});
document.getElementById("load-more-listings").addEventListener("click", async () => {
  const button = document.getElementById("load-more-listings");
  button.disabled = true;
  try {
    const page = await api.get(listingPageUrl(false));
    state.listings = mergeListingCollections(state.listings, page.items);
    state.listingOffset = page.next_offset ?? state.listingTotal;
    renderListings();
  } catch (error) { showToast(`Could not load more listings: ${error.message}`, "error"); }
  finally { button.disabled = false; button.hidden = state.listings.length >= state.listingTotal; }
});
document.addEventListener("click", async (event) => {
  const item = event.target.closest?.("#alerts-list .alert-item");
  if (!item || document.body.dataset.notificationDetailLoaded === "true") return;
  if (!state.notificationDetailLoad) {
    state.notificationDetailLoad = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/notification-detail.js";
      script.onload = () => { document.body.dataset.notificationDetailLoaded = "true"; resolve(); };
      script.onerror = () => reject(new Error("Could not load notification details"));
      document.head.append(script);
    });
  }
  try { await state.notificationDetailLoad; item.click(); }
  catch (error) { state.notificationDetailLoad = null; showToast(error.message, "error"); }
});
document.getElementById("clear-price-filters").addEventListener("click", () => {
  document.getElementById("listing-min-price").value = "1";
  document.getElementById("listing-max-price").value = "";
  document.getElementById("listing-location").value = "";
  document.getElementById("listing-recent-filter").value = "";
  renderListings();
});
document.getElementById("details-close").addEventListener("click", () => document.getElementById("details-modal").close());

document.getElementById("filter-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formElement = event.currentTarget;
  try {
    const form = new FormData(formElement);
    await api.post("/api/filters/blacklist", Object.fromEntries(form.entries()));
    formElement.reset();
    await load();
  } catch (error) {
    showToast(`Filter update failed: ${error.message}`, "error");
  }
});

document.getElementById("search-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  await runSearch("web");
});
document.getElementById("search-min-price").addEventListener("input", renderSearch);
document.getElementById("search-max-price").addEventListener("input", renderSearch);
document.getElementById("search-location").addEventListener("input", renderSearch);
document.getElementById("search-recent-filter").addEventListener("change", renderSearch);
document.getElementById("search-sort").addEventListener("change", renderSearch);

document.getElementById("search-more").addEventListener("click", async () => {
  await runSearch("more");
});
document.getElementById("retrain-model").addEventListener("click", async () => {
  try {
    state.trainingModel = await api.post("/api/training/retrain", {});
    await load();
    showToast("Training model updated");
  } catch (error) {
    showToast(`Retrain failed: ${error.message}`, "error");
  }
});
document.getElementById("alerts-toggle").addEventListener("click", () => toggleAlerts(true));
document.getElementById("alerts-close").addEventListener("click", () => toggleAlerts(false));
document.getElementById("alerts-scrim").addEventListener("click", () => toggleAlerts(false));
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  toggleAlerts(false);
  document.querySelectorAll(".more-actions[open]").forEach((menu) => menu.removeAttribute("open"));
});
document.addEventListener("click", (event) => {
  const activeMenu = event.target.closest(".more-actions");
  document.querySelectorAll(".more-actions[open]").forEach((menu) => {
    if (menu !== activeMenu || event.target.closest(".more-actions-menu button")) menu.removeAttribute("open");
  });
});
document.addEventListener(
  "error",
  (event) => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.closest(".listing-visual")) return;
    const fallback = image.dataset.fallbackSrc;
    if (fallback && image.src !== fallback) {
      image.dataset.fallbackSrc = "";
      image.src = fallback;
      return;
    }
    const visual = image.closest(".listing-visual");
    const initial = visual.dataset.imageInitial || "?";
    visual.classList.add("empty");
    visual.innerHTML = `<span>${escapeHtml(initial)}</span>`;
  },
  true
);
document.getElementById("alerts-mark-read").addEventListener("click", async (event) => {
  if (state.alertsMarkReadPending) return;
  const button = event.currentTarget;
  const previousAlerts = state.alerts;
  state.alertsMarkReadPending = true;
  setButtonBusy(button);
  state.alerts = {
    ...state.alerts,
    unread: 0,
    alerts: (state.alerts.alerts || []).map((alert) => ({ ...alert, read_at: alert.read_at || new Date().toISOString() }))
  };
  renderAlerts();
  try {
    await api.post("/api/alerts/mark-read", {});
    state.alerts = await api.get("/api/alerts");
    renderAlerts();
    toggleAlerts(false);
  } catch (error) {
    state.alerts = previousAlerts;
    renderAlerts();
    showToast(`Could not mark alerts read: ${error.message}`, "error");
  } finally {
    state.alertsMarkReadPending = false;
    resetButtonBusy(button);
  }
});
document.getElementById("watchlist-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formElement = event.currentTarget;
  try {
    const form = new FormData(formElement);
    await api.post("/api/watchlist", {
      query: form.get("query"),
      price_ceiling: form.get("price_ceiling"),
      category: form.get("category"),
      active: true
    });
    formElement.reset();
    await load();
    showToast("Watched search added");
  } catch (error) {
    showToast(`Watchlist update failed: ${error.message}`, "error");
  }
});

document.getElementById("price-target-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const button = formElement.querySelector("button");
  setButtonBusy(button);
  try {
    const form = new FormData(formElement);
    await api.post("/api/price-targets", {
      query: form.get("query"),
      target_price: form.get("target_price"),
      active: true,
      watch: true
    });
    formElement.reset();
    await load();
    showToast("Price target saved");
  } catch (error) {
    showToast(`Price target failed: ${error.message}`, "error");
  } finally {
    resetButtonBusy(button);
  }
});

document.getElementById("preset-name")?.addEventListener("change", (event) => {
  const terms = state.config.categoryPresets?.[event.currentTarget.value] || [];
  const presetForm = document.getElementById("preset-form");
  if (presetForm) presetForm.elements.terms.value = terms.join(", ");
});

document.getElementById("preset-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button");
  setButtonBusy(button);
  try {
    const form = new FormData(event.currentTarget);
    await api.patch("/api/config/category-presets", {
      name: form.get("name") || "Computers & Tech",
      terms: form.get("terms")
    });
    await load();
    showToast("Preset updated");
  } catch (error) {
    showToast(`Preset update failed: ${error.message}`, "error");
  } finally {
    resetButtonBusy(button);
  }
});
document.getElementById("telegram-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formElement = event.currentTarget;
  try {
    const form = new FormData(formElement);
    await api.post("/api/config/telegram", {
      botToken: form.get("botToken"),
      chatId: form.get("chatId"),
      enabled: form.get("enabled") === "true"
    });
    formElement.reset();
    await load();
    showToast("Telegram settings saved");
  } catch (error) {
    showToast(`Telegram settings failed: ${error.message}`, "error");
  }
});
document.getElementById("telegram-test").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  setButtonBusy(button);
  try {
    const result = await api.post("/api/telegram/test", {});
    await load();
    showToast(result.ok ? "Telegram test sent" : result.error || result.reason || "Telegram not configured", result.ok ? "success" : "error");
  } catch (error) {
    showToast(`Telegram test failed: ${error.message}`, "error");
  } finally {
    resetButtonBusy(button);
  }
});
document.getElementById("digest-email-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formElement = event.currentTarget;
  try {
    const form = new FormData(formElement);
    await api.post("/api/config/digest-email", {
      gmailUser: form.get("gmailUser"),
      gmailAppPassword: form.get("gmailAppPassword"),
      emailTo: form.get("emailTo"),
      sendTime: form.get("sendTime"),
      enabled: form.get("enabled") === "true"
    });
    formElement.elements.gmailAppPassword.value = "";
    await load();
    showToast("Email digest settings saved");
  } catch (error) {
    showToast(`Email digest settings failed: ${digestEndpointError(error)}`, "error");
  }
});
document.getElementById("digest-email-test").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  setButtonBusy(button);
  try {
    const result = await api.post("/api/digest/test", {});
    await load();
    showToast(result.ok ? "Digest test email sent" : result.error || result.reason || "Digest email not configured", result.ok ? "success" : "error");
  } catch (error) {
    showToast(`Digest test failed: ${digestEndpointError(error)}`, "error");
  } finally {
    resetButtonBusy(button);
  }
});

document.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) return;

  if (button.dataset.blockSeller) {
    return runAction(async () => {
      await api.post(`/api/sellers/blacklist/${encodeURIComponent(button.dataset.blockSeller)}`, {
        seller_name: button.dataset.sellerName,
        reason: "Blocked from listing card"
      });
      await load();
      showToast("Seller blocked");
    }, "Block seller failed");
  }

  if (button.dataset.deleteFilter) {
    return runAction(async () => {
      await api.delete(`/api/filters/blacklist/${button.dataset.deleteFilter}`);
      await load();
      showToast("Filter deleted");
    }, "Delete filter failed");
  }

  if (button.dataset.deleteSeller) {
    return runAction(async () => {
      await api.delete(`/api/sellers/blacklist/${encodeURIComponent(button.dataset.deleteSeller)}`);
      await load();
      showToast("Seller unblocked");
    }, "Delete seller failed");
  }

  if (button.dataset.label) {
    return runBusyAction(button, async () => {
      await api.post("/api/feedback/label", {
        listing_id: Number(button.dataset.listingId),
        rating: button.dataset.label,
        asked_price: Number(button.dataset.price),
        search_query: state.lastQuery,
        search_intent: state.searchIntent
      });
      await load();
      showToast(`Marked as ${button.dataset.label.replace("_", " ")}`);
    }, "Label failed");
  }

  if (button.dataset.msrp) {
    return runBusyAction(button, async () => {
      const result = await api.post("/api/msrp/lookup", {
        title: button.dataset.title,
        price: Number(button.dataset.price)
      });
      document.querySelectorAll(`[data-msrp-result="${button.dataset.msrp}"]`).forEach((target) => {
        const evidence = result.evidence ? ` | ${result.evidence.slice(0, 120)}` : "";
        target.textContent = `MSRP ${formatMoney(result.msrp)} (${result.currency || "SGD"}) | ${result.discount_percent}% off | ${result.source}${evidence}`;
      });
    }, "MSRP lookup failed");
  }

  if (button.dataset.viewListing) {
    return runAction(async () => {
      const listing = await api.get(`/api/listings/${button.dataset.viewListing}`);
      openDetails(listing);
    }, "Listing details failed");
  }

  if (button.dataset.refreshDetails) {
    return runBusyAction(button, async () => {
      const listing = await api.post(`/api/listings/${button.dataset.refreshDetails}/refresh-details`, {});
      await load();
      openDetails(listing);
      showToast("Listing details refreshed");
    }, "Refresh details failed");
  }

  if (button.dataset.openUrl) {
    window.open(button.dataset.openUrl, "_blank", "noopener");
    return undefined;
  }

  if (button.dataset.repeatSearch) {
    return runAction(async () => {
      document.getElementById("search-input").value = button.dataset.repeatSearch;
      await runSearch("web");
    }, "Repeat search failed");
  }

  if (button.dataset.toggleWatch) {
    return runAction(async () => {
      await api.patch(`/api/watchlist/${button.dataset.toggleWatch}`, { active: button.dataset.active !== "true" });
      await load();
      showToast("Watchlist updated");
    }, "Watchlist update failed");
  }

  if (button.dataset.deleteWatch) {
    return runAction(async () => {
      await api.delete(`/api/watchlist/${button.dataset.deleteWatch}`);
      await load();
      showToast("Watched search deleted");
    }, "Delete watch failed");
  }

  if (button.dataset.runWatch) {
    return runAction(async () => {
      const watch = state.watchlist.find((item) => String(item.id) === String(button.dataset.runWatch));
      if (watch) {
        document.getElementById("search-input").value = watch.query;
        showView("search");
        await runSearch("web");
      }
    }, "Watched search failed");
  }

  if (button.dataset.addPresetWatch) {
    return runBusyAction(button, async () => {
      await api.post("/api/watchlist", { query: button.dataset.addPresetWatch, active: true });
      await load();
      showToast(`Monitoring ${button.dataset.addPresetWatch}`);
    }, "Preset monitor failed");
  }

  if (button.dataset.toggleTarget) {
    return runAction(async () => {
      const target = state.priceTargets.find((item) => String(item.id) === String(button.dataset.toggleTarget));
      await api.patch(`/api/price-targets/${encodeURIComponent(button.dataset.toggleTarget)}`, { active: !target?.active });
      await load();
      showToast("Price target updated");
    }, "Price target update failed");
  }

  if (button.dataset.deleteTarget) {
    return runAction(async () => {
      await api.delete(`/api/price-targets/${encodeURIComponent(button.dataset.deleteTarget)}`);
      await load();
      showToast("Price target deleted");
    }, "Delete target failed");
  }

  if (button.dataset.exportConfig) {
    return runBusyAction(button, async () => {
      const bundle = await api.get("/api/export");
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `carousell-bot-backup-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(link.href);
      showToast("Backup exported");
    }, "Backup export failed");
  }

  if (button.dataset.importConfig) {
    return runBusyAction(button, async () => {
      const input = document.getElementById("backup-import-file");
      const file = input?.files?.[0];
      if (!file) throw new Error("Choose a backup JSON file first");
      const bundle = JSON.parse(await file.text());
      await api.post("/api/import", bundle);
      await load();
      showToast("Backup imported");
    }, "Backup import failed");
  }

  if (button.dataset.schedulerToggle) {
    return runAction(async () => {
      const enabled = button.dataset.schedulerToggle !== "true";
      await api.post("/api/scheduler", { enabled, intervalMinutes: state.scheduler.intervalMinutes || 30, jitterSeconds: state.scheduler.jitterSeconds || 45 });
      await load();
      showToast(enabled ? "Scheduler activated" : "Scheduler paused");
    }, "Scheduler update failed");
  }

  if (button.dataset.schedulerRun) {
    return runBusyAction(button, async () => {
      await api.post("/api/scheduler/run", {});
      await load();
      showToast("Scheduler run complete");
    }, "Scheduler run failed");
  }
});

async function load() {
  document.body.classList.add("is-loading");
  const status = document.getElementById("load-status");
  status.hidden = false;
  status.textContent = "Loading market data…";
  try {
    state.loadErrors = {};
    await loadViewData("dashboard");
    const failures = Object.keys(state.loadErrors);
    status.hidden = !failures.length;
    status.textContent = failures.length ? `Could not update: ${failures.join(", ")}. Showing available data; refresh to retry.` : "";
    renderAll();
    document.getElementById("load-more-listings").hidden = state.listings.length >= state.listingTotal;
  } catch (error) {
    state.loadErrors.dashboard = error.message;
    status.hidden = false;
    status.textContent = `Could not update the dashboard: ${error.message}. Refresh to retry.`;
  } finally {
    document.body.classList.remove("is-loading");
  }
}

function renderAll() {
  renderStats();
  renderDashboardOverview();
  renderDeals();
  renderListings();
  renderSearch();
  renderFilters();
  renderTraining();
  renderSellers();
  renderAlerts();
  renderWatchlist();
  renderActivity();
  renderScheduler();
  renderTelegram();
  renderDigestEmail();
  renderSystemHealth();
  renderSearchDiagnostics();
  renderPriceTargets();
  renderBackupPanel();
}

async function runSearch(mode) {
  const input = document.getElementById("search-input");
  const query = input.value.trim() || state.lastQuery;
  if (!query) return;
  const submit = mode === "more" ? document.getElementById("search-more") : document.querySelector("#search-form button[type='submit']");
  setButtonBusy(submit, mode === "more" ? "Searching more" : "Searching");
  state.searchPollToken += 1;
  const pollToken = state.searchPollToken;
  state.hydrationRefreshStep = 0;
  document.getElementById("search-summary").textContent = mode === "more" ? "Searching Carousell for more results..." : "Searching Carousell...";
  try {
    const payload = await api.post("/api/search", {
      query,
      mode,
      min_price: getNumberValue("search-min-price", 1),
      max_price: getNumberValue("search-max-price", null),
      location: document.getElementById("search-location").value.trim(),
      intent: document.getElementById("search-intent").value,
      max_age_hours: getNumberValue("search-recent-filter", null),
      include_filtered: true
    });
    state.lastQuery = query;
    state.searchIntent = payload.parsed_query?.intent || document.getElementById("search-intent").value || "any";
    state.searchResults = payload.results;
    state.listings = mergeListingCollections(state.listings, payload.results);
    state.searches = payload.history;
    showView("search");
    document.getElementById("search-input").value = query;
    document.getElementById("search-intent").value = state.searchIntent;
    renderSearch();
    const source = payload.source === "carousell-web" ? "Carousell web" : payload.source;
    const added = payload.added ? ` Added ${payload.added} new listings.` : "";
    const updated = payload.updated ? ` Updated ${payload.updated} existing listings.` : "";
    const warning = payload.warning ? ` ${payload.warning}` : "";
    document.getElementById("search-summary").textContent = `Found ${state.searchResults.length} visible results for "${query}" via ${source}.${added}${updated}${warning}`;
    if (payload.hydration_job?.id) {
      state.searchJob = payload.hydration_job;
      pollSearchJob(payload.hydration_job.id, query, pollToken);
    }
    showToast(payload.added || payload.updated ? `Added ${payload.added || 0}, updated ${payload.updated || 0}` : "Search complete");
  } catch (error) {
    document.getElementById("search-summary").textContent = `Search failed: ${error.message}`;
    showToast(`Search failed: ${error.message}`, "error");
  } finally {
    resetButtonBusy(submit);
  }
}

async function pollSearchJob(id, query, pollToken = state.searchPollToken, retryCount = 0) {
  if (pollToken !== state.searchPollToken) return;
  try {
    const job = await api.get(`/api/search/jobs/${id}`);
    if (pollToken !== state.searchPollToken) return;
    state.searchJob = job;
    const done = Number(job.completed || 0);
    const total = Number(job.total || 0);
    const refreshStep = Math.floor(done / HYDRATION_REFRESH_STEP);
    if (refreshStep > state.hydrationRefreshStep) {
      state.hydrationRefreshStep = refreshStep;
      await refreshHydratedSearchResults(query);
    }
    if (job.status === "running" || job.status === "queued") {
      document.getElementById("search-summary").textContent = `Found ${state.searchResults.length} visible results for "${query}". Enriching details ${done}/${total}...`;
      setTimeout(() => pollSearchJob(id, query, pollToken), 1800);
      return;
    }
    if (job.status === "complete") {
      await refreshHydratedSearchResults(query);
      const failed = Number(job.failed || 0);
      document.getElementById("search-summary").textContent = `Found ${state.searchResults.length} visible results for "${query}". Details enriched ${Number(job.enriched ?? done)}/${total}${failed ? `; ${failed} unavailable` : ""}.`;
      showToast(failed ? `Details enriched with ${failed} unavailable listing${failed === 1 ? "" : "s"}` : "Listing details enriched", failed ? "warn" : "success");
      return;
    }
    document.getElementById("search-summary").textContent = `Found ${state.searchResults.length} visible results for "${query}". Detail enrichment failed: ${job.error || "unknown error"}`;
  } catch (error) {
    if (pollToken !== state.searchPollToken) return;
    const nextRetry = retryCount + 1;
    document.getElementById("search-summary").textContent = `Hydration is still running. Reconnecting to progress (${nextRetry})...`;
    if (nextRetry === 3) {
      showToast(`Hydration progress delayed: ${error.message}. Retrying automatically.`, "warn", { dedupeKey: `hydration-${id}` });
    }
    setTimeout(() => pollSearchJob(id, query, pollToken, nextRetry), Math.min(10000, 1800 + nextRetry * 1200));
  }
}

async function refreshHydratedSearchResults(query) {
  const params = new URLSearchParams({ q: query, intent: state.searchIntent, include_filtered: "true" });
  const results = await api.get(`/api/listings?${params}`);
  state.searchResults = results;
  state.listings = mergeListingCollections(state.listings, results);
  renderSearch();
}

function mergeListingCollections(existing = [], incoming = []) {
  const merged = new Map((existing || []).map((listing) => [Number(listing.id), listing]));
  for (const listing of incoming || []) merged.set(Number(listing.id), listing);
  return [...merged.values()];
}

function showView(view) {
  document.querySelectorAll(".nav-button").forEach((item) => {
    const active = item.dataset.view === view;
    item.classList.toggle("active", active);
    if (active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
  document.querySelectorAll(".view").forEach((item) => item.classList.toggle("active", item.id === view));
  window.scrollTo({ top: 0, behavior: "auto" });
  loadViewData(view).catch((error) => showToast(`Could not load ${view}: ${error.message}`, "error"));
}

const VIEW_REQUESTS = {
  dashboard: [["deals", "/api/deals"], ["stats", "/api/filters/stats"], ["activity", "/api/activity"],
    ["scheduler", "/api/scheduler"], ["config", "/api/config"], ["health", "/api/system/health"],
    ["filters", "/api/filters/blacklist"], ["sellers", "/api/sellers/blacklist"], ["labels", "/api/feedback/labels"], ["alerts", "/api/alerts"]],
  listings: [["listings", "page"]], watchlist: [["watchlist", "/api/watchlist"]],
  search: [["searches", "/api/search/history"]], filters: [["filters", "/api/filters/blacklist"]],
  sellers: [["sellers", "/api/sellers/blacklist"]], training: [["labels", "/api/feedback/labels"], ["trainingModel", "/api/training/model"], ["benchmark", "/api/training/benchmark"]],
  alerts: [["alerts", "/api/alerts"]], telegram: [["alerts", "/api/alerts"], ["config", "/api/config"]],
  activity: [["activity", "/api/activity"]], scheduler: [["scheduler", "/api/scheduler"], ["config", "/api/config"]],
  settings: [["filters", "/api/filters/blacklist"], ["sellers", "/api/sellers/blacklist"], ["labels", "/api/feedback/labels"],
    ["searches", "/api/search/history"], ["trainingModel", "/api/training/model"], ["benchmark", "/api/training/benchmark"],
    ["alerts", "/api/alerts"], ["watchlist", "/api/watchlist"], ["scheduler", "/api/scheduler"], ["config", "/api/config"],
    ["health", "/api/system/health"], ["diagnostics", "/api/search/diagnostics"], ["priceTargets", "/api/price-targets"]],
  digestEmail: [["config", "/api/config"]], system: [["health", "/api/system/health"]],
  searchDiagnostics: [["diagnostics", "/api/search/diagnostics"]], priceTargets: [["priceTargets", "/api/price-targets"]]
};

async function loadViewData(view) {
  if (state.viewLoads.has(view)) return state.viewLoads.get(view);
  const requests = VIEW_REQUESTS[view] || [];
  if (!requests.length) return;
  const promise = Promise.allSettled(requests.map(([key, path]) => api.get(path === "page" ? listingPageUrl(true) : path)))
    .then((results) => {
      results.forEach((result, index) => {
        const [key] = requests[index];
        if (result.status !== "fulfilled") { state.loadErrors[key] = result.reason.message; return; }
        delete state.loadErrors[key];
        if (key === "listings") {
          state.listings = result.value.items || [];
          state.listingOffset = result.value.next_offset ?? result.value.total;
          state.listingTotal = result.value.total || 0;
          document.getElementById("load-more-listings").hidden = result.value.next_offset === null;
        } else state[key] = result.value;
      });
      renderAll();
    }).finally(() => state.viewLoads.delete(view));
  state.viewLoads.set(view, promise);
  return promise;
}

function listingPageUrl(reset) {
  const params = new URLSearchParams({
    paginated: "true", lightweight: "true", limit: "100", include_filtered: "true", collapse_duplicates: "true",
    sort: document.getElementById("listing-sort").value,
    min_price: document.getElementById("listing-min-price").value,
    max_price: document.getElementById("listing-max-price").value,
    location: document.getElementById("listing-location").value.trim(),
    max_age_hours: document.getElementById("listing-recent-filter").value,
    listing_filter: document.getElementById("listing-filter").value
  });
  if (params.get("min_price") === "1") params.delete("min_price");
  params.set("offset", reset ? "0" : String(state.listingOffset || 0));
  return `/api/listings?${params}`;
}

async function loadListings(reset) {
  if (reset) { state.listings = []; state.listingOffset = 0; }
  const page = await api.get(listingPageUrl(reset));
  state.listings = reset ? page.items : mergeListingCollections(state.listings, page.items);
  state.listingOffset = page.next_offset ?? page.total;
  state.listingTotal = page.total || 0;
  document.getElementById("load-more-listings").hidden = page.next_offset === null;
  renderListings();
}

function renderStats() {
  const stats = [
    ["Listings", state.stats.total_listings],
    ["Filtered", state.stats.filtered],
    ["Pricing flags", state.stats.bad_pricers],
    ["Spam blocked", state.stats.spam_blocked],
    ["Filter rules", state.stats.phrase_rules]
  ];
  document.getElementById("stats").innerHTML = stats
    .map(([label, value]) => `<div class="stat"><span class="meta">${label}</span><strong>${Number(value ?? 0).toLocaleString()}</strong></div>`)
    .join("");
}

function renderDeals() {
  const topDeals = sortListings(state.deals, "score").slice(0, state.density === "compact" ? 6 : 4);
  document.getElementById("deals").innerHTML = topDeals.length
    ? topDeals.map(card).join("")
    : `<p class="empty-state">No deal candidates yet. Run a search or tune filters to build a focused shortlist.</p>`;
}

function renderDashboardOverview() {
  const priced = state.listings.filter((listing) => Number(listing.current_price || 0) >= 1);
  const clean = priced.filter((listing) => !listing.classification.is_filtered);
  const filtered = state.listings.filter((listing) => listing.classification.is_filtered);
  const topDeals = sortListings(state.deals, "score").slice(0, 5);
  const dealIds = new Set(topDeals.map((listing) => String(listing.id)));
  const newestClean = sortListings(clean.filter((listing) => !dealIds.has(String(listing.id))), "recent").slice(0, 3);
  const filterRate = state.listings.length ? Math.round((filtered.length / state.listings.length) * 100) : 0;
  const averageScore = clean.length
    ? Math.round(clean.reduce((total, listing) => total + Number(listing.score?.deal_score || 0), 0) / clean.length)
    : 0;

  document.getElementById("dashboard-pipeline").innerHTML = [
    ...topDeals.map((listing) => pipelineRow(listing, "Deal candidate", "good")),
    ...newestClean.map((listing) => pipelineRow(listing, "Fresh clean post", "info"))
  ].slice(0, 6).join("") || `<p class="empty-state compact-empty">No pipeline activity yet. Search Carousell to populate the dashboard.</p>`;

  document.getElementById("dashboard-health").innerHTML = `
    <div><span class="meta">Clean listings</span><strong>${clean.length}</strong><small>${filterRate}% filtered out</small></div>
    <div><span class="meta">Avg deal score</span><strong>${averageScore}</strong><small>Across visible posts</small></div>
    <div><span class="meta">Watch rules</span><strong>${state.filters.length}</strong><small>${state.sellers.length} sellers blocked</small></div>
    <div><span class="meta">Training labels</span><strong>${state.labels.length}</strong><small>Model feedback examples</small></div>
  `;

  document.getElementById("dashboard-activity").innerHTML = state.activity.length
    ? state.activity.slice(0, 6).map(activityRow).join("")
    : `<p class="meta">No activity yet.</p>`;
}

function renderSystemHealth() {
  const target = document.getElementById("nas-health");
  if (!target) return;
  const health = state.health || {};
  const counts = health.counts || {};
  const scheduler = health.scheduler || {};
  const telegram = health.telegram || {};
  const issues = health.recent_issues || [];
  target.innerHTML = `
    <div class="health-card ${health.ok ? "ok" : "bad"}">
      <span class="meta">NAS service</span>
      <strong>${health.ok ? "Healthy" : "Needs attention"}</strong>
      <small>${health.database?.mode || "store"} store / uptime ${formatDuration(health.uptime_seconds || 0)}</small>
    </div>
    <div class="health-card">
      <span class="meta">Scheduler</span>
      <strong>${scheduler.enabled ? "Active" : "Paused"}</strong>
      <small>Next ${scheduler.nextRunAt ? formatDateTime(scheduler.nextRunAt) : "not scheduled"}</small>
    </div>
    <div class="health-card">
      <span class="meta">Telegram</span>
      <strong>${telegram.verified_at ? "Verified" : telegram.configured ? "Configured" : "Missing"}</strong>
      <small>${telegram.last_error ? escapeHtml(telegram.last_error) : `${counts.queued_alerts || 0} queued / ${counts.unread_alerts || 0} unread`}</small>
    </div>
    <div class="health-card">
      <span class="meta">Targets</span>
      <strong>${counts.price_targets || 0}</strong>
      <small>${counts.deals || 0} deals / ${counts.active_watches || 0} active watches</small>
    </div>
    ${issues.length ? `<div class="health-card wide"><span class="meta">Recent issues</span><strong>${escapeHtml(issues[0].title || issues[0].type || "Issue")}</strong><small>${escapeHtml(issues[0].detail || "")}</small></div>` : ""}
  `;
}

function pipelineRow(listing, label, tone) {
  return `
    <article class="pipeline-row">
      <div>
        <span class="badge ${tone}">${label}</span>
        <strong>${escapeHtml(listing.title)}</strong>
        <p class="meta">${formatMoney(listing.current_price)} · ${formatAge(listing)} · ${displayLocation(listing)}</p>
      </div>
      <button class="primary-action" data-view-listing="${listing.id}">Review</button>
    </article>
  `;
}

function renderListings() {
  const filter = document.getElementById("listing-filter").value;
  const listings = applyPriceFilters(state.listings, "listing").filter((listing) => {
    if (filter === "clean") return !listing.classification.is_filtered;
    if (filter === "filtered") return listing.classification.is_filtered;
    return true;
  });
  document.getElementById("listing-list").innerHTML = collapseDuplicateGroups(sortListings(listings, document.getElementById("listing-sort").value)).map(card).join("");
}

function renderSearch() {
  const results = collapseDuplicateGroups(sortListings(applyPriceFilters(state.searchResults, "search"), document.getElementById("search-sort").value));
  document.getElementById("search-results").innerHTML = results.length
    ? results.map(card).join("")
    : `<p class="empty-state">No visible listings in this price range. Try raising the max, lowering the min, or searching a more specific phrase.</p>`;
  document.getElementById("search-history").innerHTML = state.searches.length
    ? state.searches
        .slice(0, 8)
        .map(
          (search) => `
            <div class="row compact">
              <strong>${escapeHtml(search.query)}</strong>
              <span class="badge ${search.mode === "more" ? "warn" : "info"}">${search.mode}</span>
              <span class="meta">${new Date(search.timestamp).toLocaleString()}</span>
              <button data-repeat-search="${escapeHtml(search.query)}">Run</button>
            </div>
          `
        )
        .join("")
    : `<p class="meta">No searches yet.</p>`;
}

function renderSearchDiagnostics() {
  const target = document.getElementById("search-diagnostics");
  if (!target) return;
  const diagnostics = state.diagnostics || {};
  const jobs = diagnostics.hydration_jobs || [];
  const errors = diagnostics.recent_errors || [];
  const watches = diagnostics.watches || [];
  const activeJob = jobs.find((job) => job.status === "running" || job.status === "queued");
  target.innerHTML = `
    <article>
      <span class="meta">Last search</span>
      <strong>${escapeHtml(diagnostics.last_search?.query || "None yet")}</strong>
      <small>${diagnostics.last_search?.timestamp ? formatDateTime(diagnostics.last_search.timestamp) : "Run a search to collect scrape telemetry"}</small>
    </article>
    <article>
      <span class="meta">Hydration</span>
      <strong>${activeJob ? `${activeJob.completed || 0}/${activeJob.total || 0}` : "Idle"}</strong>
      <small>${activeJob ? escapeHtml(activeJob.query || activeJob.id) : `${jobs.length} recent job records`}</small>
    </article>
    <article>
      <span class="meta">Active monitors</span>
      <strong>${watches.filter((watch) => watch.active).length}</strong>
      <small>${watches.slice(0, 3).map((watch) => escapeHtml(watch.query)).join(", ") || "No monitors yet"}</small>
    </article>
    <article class="${errors.length ? "warn" : ""}">
      <span class="meta">Recent errors</span>
      <strong>${errors.length}</strong>
      <small>${errors[0] ? escapeHtml(errors[0].detail || errors[0].title || errors[0].type) : "No scrape errors recorded"}</small>
    </article>
  `;
}

function renderFilters() {
  document.getElementById("filters").innerHTML = state.filters
    .map((filter) => `
      <div class="row">
        <strong>${escapeHtml(filter.phrase)}</strong>
        <span class="badge ${filter.type === "bad_pricer" ? "warn" : "info"}">${filter.type}</span>
        <span class="meta">${escapeHtml(filter.reason || "")}</span>
        <button data-delete-filter="${filter.id}">Remove</button>
      </div>
    `)
    .join("");
}

function renderSellers() {
  document.getElementById("sellers").innerHTML = state.sellers.length
    ? state.sellers
        .map((seller) => `
          <div class="row">
            <strong>${escapeHtml(seller.seller_name || seller.seller_id)}</strong>
            <span class="badge bad">blocked</span>
            <span class="meta">${escapeHtml(seller.reason || "")}</span>
            <button data-delete-seller="${seller.seller_id}">Unblock</button>
          </div>
        `)
        .join("")
    : `<p class="meta">No blocked sellers.</p>`;
}

function renderTraining() {
  const model = state.trainingModel || {};
  const feedbackCount = Object.values(model.label_counts || {}).reduce((sum, count) => sum + Number(count || 0), 0);
  document.getElementById("training-stats").innerHTML = `
    <div><span class="meta">Examples</span><strong>${model.example_count || 0}</strong></div>
    <div><span class="meta">Feedback labels</span><strong>${feedbackCount}</strong></div>
    <div><span class="meta">Good</span><strong>${model.positive_count || 0}</strong></div>
    <div><span class="meta">Bad deal</span><strong>${model.bad_deal_count || 0}</strong></div>
    <div><span class="meta">Latest feedback</span><strong>${model.latest_feedback_at ? formatDateTime(model.latest_feedback_at) : "None"}</strong></div>
    <div><span class="meta">Preference holdout</span><strong>${escapeHtml(model.held_out_quality?.status || "insufficient_evidence")}</strong><small>${Number(model.held_out_quality?.sample_count || 0)} examples · user preference only</small></div>
    <div><span class="meta">Preference accuracy</span><strong>${model.held_out_quality?.accuracy == null ? "—" : `${Math.round(model.held_out_quality.accuracy * 100)}%`}</strong><small>Not deal-quality evidence</small></div>
  `;
}

function renderAlerts() {
  document.getElementById("alerts-count").textContent = state.alerts.unread || 0;
  document.getElementById("alerts-count").classList.toggle("is-empty", !state.alerts.unread);
  document.getElementById("alerts-list").innerHTML = state.alerts.alerts?.length
    ? state.alerts.alerts.map((alert) => `
      <article class="alert-item ${alert.read_at ? "" : "unread"}">
        <span class="badge ${alert.type === "price_drop" ? "warn" : "good"}">${escapeHtml(String(alert.type || "deal").replaceAll("_", " "))}</span>
        <strong>${escapeHtml(alert.title)}</strong>
        <p class="meta">${escapeHtml(alert.message || "")}</p>
        <small>${formatDateTime(alert.created_at)}</small>
      </article>
    `).join("")
    : `<p class="empty-state compact-empty">No alerts yet.</p>`;
}

function renderWatchlist() {
  const presets = state.config.categoryPresets || {};
  const selectedPreset = document.getElementById("preset-name")?.value || "Computers & Tech";
  const terms = presets[selectedPreset] || presets["Computers & Tech"] || [];
  const presetForm = document.getElementById("preset-form");
  if (presetForm) {
    const select = presetForm.elements.name;
    if (select) {
      const current = select.value || selectedPreset;
      select.innerHTML = Object.keys(presets).sort().map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join("");
      select.value = presets[current] ? current : "Computers & Tech";
    }
    presetForm.elements.terms.value = termArray(presets[select?.value || selectedPreset] || terms).join(", ");
  }
  const quickList = document.getElementById("preset-quick-list");
  if (quickList) {
    quickList.innerHTML = Object.entries(presets).sort(([a], [b]) => a.localeCompare(b)).map(([name, presetTerms]) => `
      <article class="preset-card">
        <div>
          <strong>${escapeHtml(name)}</strong>
          <p class="meta">${termArray(presetTerms).slice(0, 6).map(escapeHtml).join(", ")}${termArray(presetTerms).length > 6 ? "..." : ""}</p>
        </div>
        <button data-add-preset-watch="${escapeHtml(name)}">Monitor</button>
      </article>
    `).join("");
  }
  document.getElementById("watchlist-list").innerHTML = state.watchlist.length
    ? state.watchlist.map((watch) => `
      <article class="watch-card">
        <div>
          <span class="badge ${watch.active ? "good" : "info"}">${watch.active ? "Active" : "Paused"}</span>
          <h3>${escapeHtml(watch.query)}</h3>
          <p class="meta">${watch.price_ceiling ? `Ceiling ${formatMoney(watch.price_ceiling)}` : "No price ceiling"}${watch.category ? ` / ${escapeHtml(watch.category)}` : ""}</p>
          <p class="meta">Last run ${watch.last_run_at ? formatDateTime(watch.last_run_at) : "never"}</p>
        </div>
        <div class="actions">
          <button class="primary-action" data-run-watch="${watch.id}">Run</button>
          <button data-toggle-watch="${watch.id}" data-active="${watch.active}">${watch.active ? "Pause" : "Activate"}</button>
          <button data-delete-watch="${watch.id}">Delete</button>
        </div>
      </article>
    `).join("")
    : `<p class="empty-state">No watched searches yet. Add one to let the scheduler look for restocks and deals.</p>`;
}

function renderPriceTargets() {
  const target = document.getElementById("price-target-list");
  if (!target) return;
  target.innerHTML = state.priceTargets.length
    ? state.priceTargets.map((item) => `
      <article class="target-card">
        <div>
          <span class="badge ${item.active ? "good" : "info"}">${item.active ? "Active" : "Paused"}</span>
          <h3>${escapeHtml(item.query)}</h3>
          <p class="meta">Alert at or below ${formatMoney(item.target_price)}${item.updated_at ? ` / updated ${formatDateTime(item.updated_at)}` : ""}</p>
        </div>
        <div class="actions">
          <button data-toggle-target="${escapeHtml(item.id)}">${item.active ? "Pause" : "Activate"}</button>
          <button data-delete-target="${escapeHtml(item.id)}">Delete</button>
        </div>
      </article>
    `).join("")
    : `<p class="empty-state compact-empty">No price targets yet. Add one for things like "rtx 3070 under S$300".</p>`;
}

function renderActivity() {
  document.getElementById("activity-timeline").innerHTML = state.activity.length
    ? state.activity.map(activityRow).join("")
    : `<p class="empty-state">No timeline entries yet.</p>`;
}

function renderScheduler() {
  const scheduler = state.scheduler || {};
  document.getElementById("scheduler-widget").innerHTML = `
    <div>
      <span class="badge ${scheduler.enabled ? "good" : "info"}">${scheduler.enabled ? "Scheduler active" : "Scheduler paused"}</span>
      <strong>${scheduler.running ? "Running now" : scheduler.enabled ? "Watching saved searches" : "Paused"}</strong>
      <p class="meta">Last ${scheduler.lastRunAt ? formatDateTime(scheduler.lastRunAt) : "never"} / next ${scheduler.nextRunAt ? formatDateTime(scheduler.nextRunAt) : "not scheduled"}</p>
    </div>
    <div class="actions">
      <button class="primary-action" data-scheduler-run="true">Run now</button>
      <button data-scheduler-toggle="${scheduler.enabled}">${scheduler.enabled ? "Pause" : "Activate"}</button>
    </div>
  `;
}

function renderTelegram() {
  const telegram = state.config.telegram || {};
  const hasCredentials = Boolean(telegram.botTokenConfigured && telegram.chatId);
  const status = telegram.status === "error" ? "error" : telegram.verifiedAt ? "verified" : hasCredentials ? "saved" : "missing";
  const statusLabel =
    status === "verified"
      ? "Verified working"
      : status === "error"
        ? "Connection error"
        : status === "saved"
          ? "Configured, not verified"
          : "Not configured";
  const error = telegram.lastError ? `<div class="telegram-error"><span class="meta">Last error</span><strong>${escapeHtml(telegram.lastError)}</strong></div>` : "";
  document.getElementById("telegram-status").innerHTML = `
    <div class="telegram-credentials ${escapeHtml(status)}">
      <div class="credential-header">
        <span class="meta">Credentials</span>
        <span class="badge ${status === "error" ? "bad" : status === "verified" ? "good" : "info"}">${escapeHtml(statusLabel)}</span>
      </div>
      <div class="credential-grid">
        <div class="credential-line">
          <span class="credential-icon" aria-hidden="true">KEY</span>
          <div><span class="meta">Bot token</span><strong>${escapeHtml(telegram.botTokenPreview || "Missing")}</strong></div>
        </div>
        <div class="credential-line">
          <span class="credential-icon" aria-hidden="true">ID</span>
          <div><span class="meta">Chat ID</span><strong>${escapeHtml(telegram.chatId || "Missing")}</strong></div>
        </div>
      </div>
    </div>
    <div><span class="meta">Notifications</span><strong>${telegram.enabled ? "Enabled" : "Paused"}</strong></div>
    <div><span class="meta">Verified</span><strong>${telegram.verifiedAt ? formatDateTime(telegram.verifiedAt) : "Not yet"}</strong></div>
    ${error}
  `;
}

function renderDigestEmail() {
  const digest = state.config.digestEmail || {};
  const form = document.getElementById("digest-email-form");
  if (form) {
    form.elements.gmailUser.value = digest.gmailUser || "";
    form.elements.emailTo.value = digest.emailTo || "";
    form.elements.sendTime.value = digest.sendTime || "08:00";
    form.elements.enabled.value = digest.enabled === false ? "false" : "true";
  }
  const status = digest.configured ? (digest.enabled === false ? "paused" : "ready") : "missing";
  const statusLabel = status === "ready" ? "Ready" : status === "paused" ? "Paused" : "Not configured";
  const missing = Array.isArray(digest.missing) && digest.missing.length ? `<div class="telegram-error"><span class="meta">Missing</span><strong>${escapeHtml(digest.missing.join(", "))}</strong></div>` : "";
  document.getElementById("digest-email-status").innerHTML = `
    <div class="telegram-credentials ${escapeHtml(status === "ready" ? "verified" : status === "paused" ? "saved" : "error")}">
      <div class="credential-header">
        <span class="meta">Gmail SMTP</span>
        <span class="badge ${status === "ready" ? "good" : status === "paused" ? "info" : "bad"}">${escapeHtml(statusLabel)}</span>
      </div>
      <div class="credential-grid">
        <div class="credential-line">
          <span class="credential-icon" aria-hidden="true">GM</span>
          <div><span class="meta">Gmail user</span><strong>${escapeHtml(digest.gmailUser || "Missing")}</strong></div>
        </div>
        <div class="credential-line">
          <span class="credential-icon" aria-hidden="true">KEY</span>
          <div><span class="meta">App password</span><strong>${escapeHtml(digest.gmailAppPasswordPreview || "Missing")}</strong></div>
        </div>
        <div class="credential-line">
          <span class="credential-icon" aria-hidden="true">TO</span>
          <div><span class="meta">Recipient</span><strong>${escapeHtml(digest.emailTo || "Missing")}</strong></div>
        </div>
        <div class="credential-line">
          <span class="credential-icon" aria-hidden="true">AT</span>
          <div><span class="meta">Daily send time</span><strong>${escapeHtml(digest.sendTime || "08:00")}</strong></div>
        </div>
      </div>
    </div>
    <div><span class="meta">Source</span><strong>${escapeHtml(digest.source || "local config")}</strong></div>
    <div><span class="meta">Sends when</span><strong>Enabled searches have qualifying 24h deals</strong></div>
    ${missing}
  `;
  const benchmark = state.benchmark || {};
  const metric = (value) => value === null || value === undefined ? "n/a" : `${value}%`;
  document.getElementById("training-benchmark").innerHTML = state.loadErrors.benchmark
    ? `<p class="meta">Training benchmark unavailable. Refresh to retry.</p>`
    : `
    <div><span class="meta">Precision</span><strong>${metric(benchmark.precision)}</strong></div>
    <div><span class="meta">Recall</span><strong>${metric(benchmark.recall)}</strong></div>
    <div><span class="meta">Accuracy</span><strong>${metric(benchmark.accuracy)}</strong></div>
    <div><span class="meta">Query labels</span><strong>${Number(benchmark.query_sample_size || 0)}</strong><small>${benchmark.needs_more_query_labels ? `${benchmark.needs_more_query_labels} more recommended` : "benchmark ready"}</small></div>
  `;
}

function renderBackupPanel() {
  const target = document.getElementById("backup-status");
  if (!target) return;
  target.innerHTML = `
    <div><span class="meta">Included</span><strong>Watchlist, filters, presets</strong></div>
    <div><span class="meta">Protected</span><strong>Telegram and email secrets stay local</strong></div>
    <div><span class="meta">Last loaded</span><strong>${formatDateTime(new Date().toISOString())}</strong></div>
  `;
}

function activityRow(item) {
  return `
    <article class="timeline-item activity-row">
      <span class="badge ${item.type === "price_drop" ? "warn" : item.type === "scrape_error" ? "bad" : "info"}">${escapeHtml(String(item.type || "event").replaceAll("_", " "))}</span>
      <span>${escapeHtml(item.title || "Activity")}</span>
      <p class="meta">${escapeHtml(item.detail || "")}</p>
      <small>${formatDateTime(item.timestamp)}</small>
    </article>
  `;
}

function listingInitial(title) {
  const [initial] = titleSegmenter.segment(String(title || "").trim());
  return initial?.segment.toUpperCase() || "?";
}

function card(listing) {
  const classification = listing.classification;
  const label = state.labels.find((item) => item.listing_id === listing.id);
  const dealScore = Number(listing.score?.deal_score || 0);
  const visualUrl = listingImage(listing);
  const fallbackUrl = originalListingImage(listing);
  const initial = escapeHtml(listingInitial(listing.title));
  const visual = visualUrl
    ? `<div class="listing-visual" data-image-initial="${initial}"><img src="${escapeHtml(visualUrl)}" data-fallback-src="${escapeHtml(fallbackUrl)}" alt="" loading="lazy"></div>`
    : `<div class="listing-visual empty"><span>${initial}</span></div>`;
  const badge = classification.is_filtered
    ? `<span class="badge bad">${classification.post_type}</span>`
    : `<span class="badge good">Score ${dealScore}</span>`;
  const score = listing.score
    ? `
      <div class="score-strip">
        <span>Deal <strong>${listing.score.deal_score}</strong></span>
        <span>Price <strong>${listing.score.price_score}</strong></span>
        <span>Preference <strong>${listing.score.training_preference}</strong></span>
      </div>
      <div class="score-meter" aria-hidden="true"><span></span></div>
    `
    : "";
  const reasons = classification.reasons.length
    ? `<ul class="reasons">${classification.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>`
    : `<p class="meta">Clean WTS listing.</p>`;
  const labelBadge = label ? `<span class="badge info">${label.user_rating}</span>` : "";
  const priceNote = "";
  const reputation = sellerBadge(listing.seller_reputation);
  const sparkline = priceSparkline(listing.price_history);
  const market = marketBadge(listing.market_insight);
  const evidence = marketEvidenceMarkup(listing.market_insight);
  const duplicate = Number(listing.duplicate_count || 1) > 1 ? `<span class="badge info">${Number(listing.duplicate_count) - 1} similar</span>` : "";
  const matchBadge = listing.search_relevance ? `<span class="badge match">Match ${Number(listing.search_relevance.score || 0)}</span>` : "";
  const explanation = scoreExplanation(listing);
  const matchExplanation = queryMatchExplanation(listing);

  return `
    <article class="card" style="--entry-index: ${Number(listing.id || 0) % 12}; --score: ${dealScore}">
      ${visual}
      <div class="card-content">
        <div class="card-header">
          <div class="listing-main">
            <p class="title">${escapeHtml(listing.title)}</p>
            <p class="listing-meta">
              <span>${sellerMarkup(listing)}</span>
              <span>${reputation}</span>
              <span>${listing.seller_rating} stars</span>
              <span>${formatAge(listing)}</span>
              <span>${displayLocation(listing)}</span>
            </p>
          </div>
          <div class="badge-stack">${matchBadge}${badge}${market}${duplicate}${labelBadge}</div>
        </div>
        <div class="listing-intelligence">
          <div class="price-row">
            <div class="price">${formatMoney(listing.current_price)}</div>
            ${sparkline}
          </div>
          ${score}
        </div>
        ${evidence}
        ${priceNote}
        ${matchExplanation}
        ${explanation}
        ${reasons}
        <p class="meta" data-msrp-result="${listing.id}"></p>
        <div class="actions card-actions">
          <button class="primary-action" data-view-listing="${listing.id}">View</button>
          <button data-open-url="${escapeHtml(listing.carousell_url)}">Open</button>
          <button data-label="good" data-listing-id="${listing.id}" data-price="${listing.current_price}">Good</button>
          <details class="more-actions">
            <summary>More</summary>
            <div class="more-actions-menu">
              <button data-refresh-details="${listing.id}">Refresh details</button>
              <button data-label="skip" data-listing-id="${listing.id}" data-price="${listing.current_price}">Not relevant</button>
              <button data-label="bad_deal" data-listing-id="${listing.id}" data-price="${listing.current_price}">Bad deal</button>
              <button data-label="bought" data-listing-id="${listing.id}" data-price="${listing.current_price}">Bought</button>
              <button data-label="spam" data-listing-id="${listing.id}" data-price="${listing.current_price}">Spam</button>
              <button data-label="not_spam" data-listing-id="${listing.id}" data-price="${listing.current_price}">Not spam</button>
              <button data-msrp="${listing.id}" data-title="${escapeHtml(listing.title)}" data-price="${listing.current_price}">Find MSRP</button>
              <button data-block-seller="${listing.seller_id}" data-seller-name="${escapeHtml(listing.seller_name)}">Block seller</button>
            </div>
          </details>
        </div>
      </div>
    </article>
  `;
}

function openDetails(listing) {
  const variants = state.listings
    .filter((item) => listing.duplicate_group_id && item.duplicate_group_id === listing.duplicate_group_id && item.id !== listing.id)
    .slice(0, 6);
  document.getElementById("details-title").textContent = listing.title;
  document.getElementById("details-body").innerHTML = `
    <div class="detail-grid">
      <p><strong>Price</strong><span>${formatMoney(listing.current_price)}</span></p>
      <p><strong>Seller</strong><span>${sellerMarkup(listing)} (${listing.seller_rating} stars)</span></p>
      <p><strong>Location</strong><span>${displayLocation(listing)}</span></p>
      <p><strong>Condition</strong><span>${escapeHtml(listing.condition || "Not listed")}</span></p>
      <p><strong>Classification</strong><span>${escapeHtml(listing.classification.post_type)}</span></p>
      <p><strong>Market</strong><span>${marketInsightText(listing.market_insight)}</span></p>
      <p><strong>Valuation evidence</strong><span>${marketEvidenceText(listing.market_insight)}</span></p>
      <p><strong>Why this score?</strong><span>${escapeHtml(listing.score?.explanation?.summary || "No score explanation available.")}</span></p>
      <p class="description-row"><strong>Description</strong><span>${escapeHtml(listing.description || "No description captured yet. Search this listing again to refresh details.")}</span></p>
    </div>
    ${variants.length ? `
      <div class="variant-list">
        <h3>${variants.length} similar listing${variants.length === 1 ? "" : "s"}</h3>
        ${variants.map((variant) => `
          <div class="row compact">
            <strong>${escapeHtml(variant.title)}</strong>
            <span class="meta">${formatMoney(variant.current_price)} / ${displayLocation(variant)}</span>
            <button data-open-url="${escapeHtml(variant.carousell_url)}">Open</button>
          </div>
        `).join("")}
      </div>
    ` : ""}
  `;
  document.getElementById("details-modal").showModal();
}

function matchesQuery(listing, query) {
  const tokens = searchTokens(query);
  if (!tokens.length) return true;
  const title = searchableClientText(listing.title);
  const details = searchableClientText(`${listing.description || ""} ${listing.category || ""}`);
  let score = 0;
  let possible = 0;
  for (const token of tokens) {
    const weight = /\d/.test(token) ? 1.7 : token.length >= 5 ? 1.25 : 1;
    possible += weight;
    if (` ${title} `.includes(` ${token} `) || title.replaceAll(" ", "").includes(token)) score += weight;
    else if (` ${details} `.includes(` ${token} `) || details.replaceAll(" ", "").includes(token)) score += weight * 0.45;
  }
  return possible > 0 && score / possible >= 0.28;
}

function searchTokens(value) {
  const stopWords = new Set(["a", "an", "and", "for", "in", "of", "on", "the", "to", "with", "used", "new", "sale"]);
  return [...new Set((searchableClientText(value).match(/[a-z]+|\d+[a-z]*|[a-z]+\d+[a-z0-9]*/g) || [])
    .filter((token) => token.length >= 2 && !stopWords.has(token)))];
}

function searchableClientText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/([a-z])(?=\d)|([0-9])(?=[a-z])/g, "$1$2 ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function collapseDuplicateGroups(listings) {
  const seen = new Set();
  return listings.filter((listing) => {
    const groupId = listing.duplicate_group_id;
    if (!groupId || listing.duplicate_count <= 1) return true;
    if (listing.duplicate_role === "primary" && !seen.has(groupId)) {
      seen.add(groupId);
      return true;
    }
    if (seen.has(groupId)) return false;
    seen.add(groupId);
    return true;
  });
}

function applyPriceFilters(listings, scope) {
  const minId = scope === "search" ? "search-min-price" : "listing-min-price";
  const maxId = scope === "search" ? "search-max-price" : "listing-max-price";
  const locationId = scope === "search" ? "search-location" : "listing-location";
  const recentId = scope === "search" ? "search-recent-filter" : "listing-recent-filter";
  const min = getNumberValue(minId, 1);
  const max = getNumberValue(maxId, null);
  const location = document.getElementById(locationId).value.trim().toLowerCase();
  const maxAgeHours = getNumberValue(recentId, null);
  return listings.filter((listing) => {
    const price = Number(listing.current_price || 0);
    if (min !== null && price < min) return false;
    if (max !== null && price > max) return false;
    if (location && !String(listing.location || "").toLowerCase().includes(location)) return false;
    if (maxAgeHours !== null && getListingAgeHours(listing) > maxAgeHours) return false;
    return true;
  });
}

function getNumberValue(id, fallback) {
  const raw = document.getElementById(id).value;
  if (raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function formatMoney(value) {
  return `S$${Number(value || 0).toLocaleString()}`;
}

function sellerMarkup(listing) {
  const name = escapeHtml(listing.seller_name || "Carousell seller");
  return listing.seller_url ? `<a href="${escapeHtml(listing.seller_url)}" target="_blank" rel="noopener">${name}</a>` : name;
}

function displayLocation(listing) {
  const location = String(listing.location || "").trim();
  return escapeHtml(location && !/^carousell sg$/i.test(location) ? location : "Location not listed");
}

function listingImage(listing) {
  const urls = Array.isArray(listing.image_urls) ? listing.image_urls : [];
  return urls.find((url) => url && !/\/profiles?\//i.test(url)) || "";
}

function originalListingImage(listing) {
  const urls = Array.isArray(listing.original_image_urls) ? listing.original_image_urls : [];
  return urls.find((url) => url && !/\/profiles?\//i.test(url)) || "";
}

function marketBadge(insight = {}) {
  const rating = insight.rating || "unknown";
  if (rating === "unknown") return "";
  const tone = rating === "great" ? "good" : rating === "overpriced" || rating === "suspicious_low" ? "warn" : "info";
  return `<span class="badge market ${escapeHtml(tone)}">${escapeHtml(rating.replaceAll("_", " "))}</span>`;
}

function marketInsightText(insight = {}) {
  if (!insight || insight.rating === "unknown") return "Not enough local comps yet";
  const delta = insight.price_delta_percent === null || insight.price_delta_percent === undefined ? "" : ` / ${insight.price_delta_percent}% vs median`;
  return `${insight.rating.replaceAll("_", " ")} / median ${formatMoney(insight.median_price)} / ${insight.sample_size} comps${delta}`;
}

function marketEvidenceText(insight = {}) {
  if (!insight || !insight.comparable_range) {
    const risks = (insight?.risk_flags || []).length ? ` Risks: ${insight.risk_flags.join(", ")}.` : "";
    return `No compatible local asking-price evidence.${risks}`;
  }
  const age = insight.oldest_comparable_days == null ? "age unknown" : `oldest ${insight.oldest_comparable_days} days`;
  const risks = (insight.risk_flags || []).length ? ` Risks: ${insight.risk_flags.join(", ")}.` : " No valuation risk flags.";
  const resale = insight.resale || {};
  const economics = resale.estimated_profit == null ? "Resale estimate unavailable." :
    `Estimated resale asking price ${formatMoney(resale.estimated_asking_price)}; estimated profit ${formatMoney(resale.estimated_profit)}; return ${Math.round(Number(resale.return_on_total_cost || 0) * 100)}%.`;
  return `Asking-price estimate ${formatMoney(insight.asking_price_estimate)}; range ${formatMoney(insight.comparable_range.low)}–${formatMoney(insight.comparable_range.high)}; ${insight.comparable_count} listings, ${insight.independent_seller_count} independent sellers; ${insight.confidence} confidence, ${age}.${risks} ${economics}`;
}

function marketEvidenceMarkup(insight = {}) {
  if (!insight?.comparable_range && !(insight?.risk_flags || []).length) return "";
  return `<p class="meta valuation-evidence">${escapeHtml(marketEvidenceText(insight))} Estimates use asking prices, not confirmed sale prices.</p>`;
}

function scoreExplanation(listing) {
  const explanation = listing.score?.explanation;
  if (!explanation) return "";
  const components = explanation.components || {};
  const insight = listing.market_insight || {};
  const reasons = (explanation.reasons || []).slice(0, 3);
  const negotiation = explanation.estimated_negotiation_price ? `<span>Negotiate ${formatMoney(explanation.estimated_negotiation_price)}</span>` : "";
  const median = insight.median_price ? `<span>Median ${formatMoney(insight.median_price)}</span>` : "";
  const delta = insight.price_delta_percent !== null && insight.price_delta_percent !== undefined ? `<span>${Number(insight.price_delta_percent)}% vs market</span>` : "";
  return `
    <details class="score-explanation">
      <summary>Why this score?</summary>
      <p>${escapeHtml(explanation.summary || "")}</p>
      <div class="explanation-chips">
        <span>Price ${Number(components.price || 0)}</span>
        <span>Seller ${Number(components.seller || 0)}</span>
        <span>Age ${Number(components.age || 0)}</span>
        <span>Market ${Number(components.market || 0)}</span>
        ${median}
        ${delta}
        ${negotiation}
      </div>
      ${reasons.length ? `<ul class="explanation-reasons">${reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>` : ""}
    </details>
  `;
}

function queryMatchExplanation(listing) {
  const match = listing.search_relevance;
  if (!match) return "";
  const matched = (match.matched_tokens || []).join(", ") || "none";
  const missing = (match.missing_tokens || []).join(", ");
  const exclusions = (match.excluded_matches || []).join(", ");
  return `
    <details class="score-explanation match-explanation">
      <summary>Why this result?</summary>
      <p>${escapeHtml(match.summary || `${match.score}/100 relevance`)}</p>
      <div class="explanation-chips">
        <span>Matched ${escapeHtml(matched)}</span>
        ${missing ? `<span>Missing ${escapeHtml(missing)}</span>` : ""}
        ${exclusions ? `<span>Excluded ${escapeHtml(exclusions)}</span>` : ""}
        ${match.intent && match.intent !== "any" ? `<span>${escapeHtml(match.intent.replaceAll("_", " "))}</span>` : ""}
      </div>
    </details>
  `;
}

function sellerBadge(reputation = {}) {
  const total = Number(reputation.total || 0);
  const tone = total ? reputation.tone : "neutral";
  const label = total ? `${Math.round(Number(reputation.ratio || 0) * 100)}% good` : "new seller";
  return `<span class="seller-badge ${escapeHtml(tone)}">${escapeHtml(label)}</span>`;
}

function priceSparkline(history = []) {
  const points = Array.isArray(history) ? history.slice(-12) : [];
  if (points.length < 2) return `<svg class="sparkline empty" viewBox="0 0 92 28" aria-hidden="true"><path d="M4 22H88"/></svg>`;
  const prices = points.map((point) => Number(point.price || 0));
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const spread = Math.max(1, max - min);
  const coords = prices.map((price, index) => {
    const x = 4 + (index / Math.max(1, prices.length - 1)) * 84;
    const y = 24 - ((price - min) / spread) * 20;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const tone = prices[prices.length - 1] <= prices[0] ? "drop" : "rise";
  return `
    <svg class="sparkline ${tone}" viewBox="0 0 92 28" role="img" aria-label="Price history">
      <polyline points="${coords.join(" ")}"></polyline>
      <circle cx="${coords.at(-1).split(",")[0]}" cy="${coords.at(-1).split(",")[1]}" r="2.4"></circle>
    </svg>
  `;
}

function toggleAlerts(open) {
  const panel = document.getElementById("alerts-panel");
  const scrim = document.getElementById("alerts-scrim");
  document.getElementById("alerts-toggle").setAttribute("aria-expanded", String(open));
  panel.classList.toggle("open", open);
  panel.setAttribute("aria-hidden", String(!open));
  clearTimeout(toggleAlerts.scrimTimer);
  if (open) {
    scrim.hidden = false;
    requestAnimationFrame(() => scrim.classList.add("open"));
    return;
  }
  scrim.classList.remove("open");
  toggleAlerts.scrimTimer = setTimeout(() => {
    scrim.hidden = true;
  }, 190);
}

async function runAction(action, failurePrefix = "Action failed") {
  try {
    await action();
  } catch (error) {
    showToast(`${failurePrefix}: ${error.message}`, "error");
  }
}

async function runBusyAction(button, action, failurePrefix = "Action failed") {
  setButtonBusy(button);
  try {
    await action();
  } catch (error) {
    showToast(`${failurePrefix}: ${error.message}`, "error");
  } finally {
    resetButtonBusy(button);
  }
}

function sortListings(listings, mode) {
  return [...listings].sort((a, b) => {
    if (mode === "price_low") return Number(a.current_price || 0) - Number(b.current_price || 0);
    if (mode === "price_high") return Number(b.current_price || 0) - Number(a.current_price || 0);
    if (mode === "recent") return getListingAgeHours(a) - getListingAgeHours(b);
    const aRelevance = Number(a.search_relevance?.score || 0);
    const bRelevance = Number(b.search_relevance?.score || 0);
    if (aRelevance || bRelevance) {
      const aRank = aRelevance + Number(a.score?.deal_score || 0) * 0.25;
      const bRank = bRelevance + Number(b.score?.deal_score || 0) * 0.25;
      return bRank - aRank;
    }
    return Number(b.score?.deal_score || 0) - Number(a.score?.deal_score || 0);
  });
}

function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  const light = state.theme === "light";
  document.querySelectorAll("[data-theme-toggle]").forEach((toggle) => {
    toggle.textContent = light ? "Dark mode" : "Light mode";
    toggle.setAttribute("aria-pressed", String(light));
  });
}

function applyDensity() {
  const compact = state.density === "compact";
  document.body.classList.toggle("compact-density", compact);
  document.querySelectorAll("[data-density-toggle]").forEach((toggle) => {
    toggle.textContent = compact ? "Comfortable" : "Compact";
    toggle.setAttribute("aria-pressed", String(compact));
  });
}

function setButtonBusy(button) {
  if (!button) return;
  button.dataset.idleText = button.dataset.idleText || button.textContent;
  button.setAttribute("aria-busy", "true");
  button.disabled = true;
}

function resetButtonBusy(button) {
  if (!button) return;
  button.removeAttribute("aria-busy");
  button.disabled = false;
  if (button.dataset.idleText) {
    button.textContent = button.dataset.idleText;
  }
}

function showToast(message, type = "info", options = {}) {
  const root = document.getElementById("toast-root");
  if (!root) return;
  const dedupeKey = String(options.dedupeKey || `${type}:${message}`);
  const existing = [...root.children].find((item) => item.dataset.dedupeKey === dedupeKey && item.dataset.state !== "closing");
  if (existing) {
    clearTimeout(existing.timer);
    root.prepend(existing);
    existing.timer = setTimeout(() => dismissToast(existing), options.duration || (type === "error" ? 5200 : 3200));
    return existing;
  }
  const toast = document.createElement("div");
  const safeType = ["success", "error", "info", "warn"].includes(type) ? type : "info";
  toast.className = `toast toast-${safeType}`;
  toast.dataset.state = "entering";
  toast.dataset.dedupeKey = dedupeKey;
  toast.setAttribute("role", safeType === "error" ? "alert" : "status");
  toast.innerHTML = `
    <span class="toast-mark" aria-hidden="true"></span>
    <p>${escapeHtml(message)}</p>
    <button type="button" aria-label="Dismiss notification">x</button>
  `;
  root.prepend(toast);
  toast.querySelector("button").addEventListener("click", () => dismissToast(toast));
  requestAnimationFrame(() => {
    toast.dataset.state = "open";
  });
  toast.timer = setTimeout(() => dismissToast(toast), options.duration || (safeType === "error" ? 5200 : 3200));
  [...root.children].slice(4).forEach((item) => dismissToast(item));
  return toast;
}

function dismissToast(toast) {
  if (!toast || toast.dataset.state === "closing") return;
  clearTimeout(toast.timer);
  toast.dataset.state = "closing";
  setTimeout(() => toast.remove(), 190);
}

function formatAge(listing) {
  const hours = getListingAgeHours(listing);
  if (hours < 1) return `${Math.max(0, Math.round(hours * 60))} min`;
  if (hours < 24) return `${Math.round(hours)} hr`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

function getListingAgeHours(listing) {
  if (listing.listed_age_minutes !== null && listing.listed_age_minutes !== undefined) {
    return Number(listing.listed_age_minutes) / 60;
  }
  if (listing.listed_at) {
    return Math.max(0, (Date.now() - new Date(listing.listed_at).getTime()) / 3600000);
  }
  return Number(listing.days_listed || 0) * 24;
}

function formatDateTime(value) {
  return value ? new Date(value).toLocaleString() : "Never";
}

function formatDuration(seconds) {
  const value = Number(seconds || 0);
  if (value < 60) return `${Math.round(value)}s`;
  if (value < 3600) return `${Math.round(value / 60)}m`;
  if (value < 86400) return `${Math.round(value / 3600)}h`;
  return `${Math.round(value / 86400)}d`;
}

function termArray(value) {
  if (Array.isArray(value)) return value;
  return String(value || "").split(/[\n,]/).map((item) => item.trim()).filter(Boolean);
}

async function checkedJson(response) {
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Request failed");
  return payload;
}

function digestEndpointError(error) {
  return error.message === "Not found" ? "server needs a restart to load the new email digest routes" : error.message;
}

async function request(path, options = {}) {
  const timeoutMs = timeoutForPath(path);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, { ...options, signal: controller.signal });
    return await checkedJson(response);
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

applyTheme();
applyDensity();
load();
