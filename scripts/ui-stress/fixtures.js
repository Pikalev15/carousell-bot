/* Loaded exclusively by serve.mjs; production HTML never includes this file. */
(() => {
  const params = new URLSearchParams(location.search);
  const mode = params.get('data') || 'demo';
  const worst = !['demo', 'empty', 'error'].includes(mode);
  const now = new Date().toISOString();
  const longTitle = 'Apple MacBook Pro 16-inch M3 Max 48GB RAM 1TB SSD Space Black with AppleCare+ until November 2027, original box and accessories';
  const handle = 'northwind.refurbished.enterprise.computers.singapore';
  const longQuery = 'ASUS ROG Strix GeForce RTX 4090 OC Edition 24GB GDDR6X with transferable local warranty and original receipt';
  const description = ('Selling my workstation after upgrading. Includes original receipt, spare cables, and the original packaging. Collection at Woodlands North MRT, weekday evenings. Please message to arrange an inspection.\n').repeat(10);
  const image = (w, h) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#375f78"/><text x="10" y="25" fill="white">Product photo ${w} × ${h}</text></svg>`)}`;
  const titles = [longTitle, 'MSI-GeForce-RTX4090-SUPRIM-LIQUID-X-24G-GDDR6X-PCIExpress4.0', '🦊 Gaming PC — Ryzen 9, RTX 4080 Super', '王秀英的相机 — Sony α7 IV 全画幅微单相机', 'Đặng Thị Ngọc Hân — Nikon Z8', 'نور الهدى عبد الرحمن — Camera', '<b>RTX 3080</b> &amp; original box'];
  const count = mode === 'empty' ? 0 : mode === 'one' ? 1 : mode === 'huge' ? 1284 : worst ? 7 : 3;
  const listings = Array.from({ length: count }, (_, i) => ({
    id: i + 1, title: worst ? titles[i % titles.length] : ['RTX 3070 Founders Edition', 'Sony A7 III camera', 'MacBook Air M2'][i % 3],
    current_price: worst && i === 0 ? 12345678.9 : 250 + i * 10,
    seller_id: `seller-${i}`, seller_name: worst ? [handle, 'Aleksandra Wiśniewska-Kowalczyk', 'J', '王秀英'][i % 4] : 'Sam Lee',
    seller_url: 'https://example.com/seller', seller_rating: 4.9, like_count: i === 0 ? 1 : 1284,
    location: worst ? 'Woodlands North MRT, Exit 2 — Admiralty Road West' : 'Bishan', condition: i === 3 ? undefined : 'Like new',
    description: worst ? description + '\nhttps://example.com/products/graphics-cards/ASUS-ROG-STRIX-RTX4090-O24G-GAMING-warranty-registration' : 'Good working condition.',
    listed_age_minutes: i === 0 ? 1440 : 17280, days_listed: i === 0 ? 1 : 12, listed_at: now, details_scraped_at: now,
    image_urls: i === 3 ? [] : [i === 2 ? '/missing-product-photo.jpg' : image(i % 2 ? 200 : 4000, i % 2 ? 4000 : 200)],
    original_image_urls: [], carousell_url: 'https://example.com/listing',
    classification: { is_filtered: i === 4, post_type: i === 4 ? 'SELLER_BLOCKED' : 'WTS', reasons: i === 4 ? ['Seller blocked following repeated inaccurate pricing'] : [] },
    score: { deal_score: 90 - (i % 20), price_score: 80, training_preference: 50 },
    market_insight: { rating: 'unknown' }, seller_reputation: {},
    price_history: [{ price: 400, timestamp: now }, { price: 300, timestamp: now }]
  }));
  const query = worst ? longQuery : 'RTX 3070';
  const activity = mode === 'empty' ? [] : [{ type: 'scrape_error', title: query, detail: worst ? 'net::ERR_CONNECTION_RESET at https://example.com/search/ASUS-ROG-STRIX-GeForce-RTX4090-OC-Edition-24GB-GDDR6X-warranty' : 'Search completed', timestamp: now }];
  const watches = mode === 'empty' ? [] : [{ id: 'watch-1', query, active: true, price_ceiling: 300, category: 'Computers & Tech', last_run_at: now }];
  const responses = {
    '/api/listings': listings, '/api/deals': listings.filter(l => !l.classification.is_filtered).slice(0, 6),
    '/api/filters/blacklist': mode === 'empty' ? [] : [{ id: 'rule-1', phrase: worst ? 'customer-feedback-from-enterprise-onboarding' : 'WTB', type: 'bad_pricer', reason: query }],
    '/api/sellers/blacklist': mode === 'empty' ? [] : [{ seller_id: 'seller-99', seller_name: worst ? handle : 'Jo', reason: query }],
    '/api/filters/stats': { total_listings: count, filtered: count > 4 ? 1 : 0, bad_pricers: 0, spam_blocked: 0, phrase_rules: mode === 'empty' ? 0 : 1 },
    '/api/feedback/labels': [], '/api/search/history': mode === 'empty' ? [] : [{ query, mode: 'web', timestamp: now }],
    '/api/training/model': {}, '/api/training/benchmark': {},
    '/api/alerts': { unread: mode === 'huge' ? 1284 : activity.length, alerts: activity.map((a, i) => ({ ...a, id: i + 1, listing_id: 1, title: query, message: a.detail, created_at: now })) },
    '/api/watchlist': watches, '/api/activity': activity, '/api/scheduler': { enabled: true, intervalMinutes: 30, lastRunAt: now, nextRunAt: now },
    '/api/config': { categoryPresets: { 'Computers & Tech': [query] }, digestEmail: { gmailUser: worst ? 'bartholomew.fitzgerald@northwind-industries-holdings.example.com' : 'sam@example.com', emailTo: 'sam@example.com' } },
    '/api/system/health': { ok: true, uptime_seconds: 4622400, counts: {}, database: { mode: 'sqlite' }, scheduler: {}, telegram: {}, recent_issues: worst ? [{ title: query, detail: activity[0]?.detail }] : [] },
    '/api/search/diagnostics': { last_search: { query, timestamp: now }, watches, recent_errors: activity },
    '/api/price-targets': mode === 'empty' ? [] : [{ id: 'target-1', query, target_price: 300, active: true, updated_at: now }]
  };
  window.fetch = async (resource, options = {}) => {
    const url = new URL(typeof resource === 'string' ? resource : resource.url, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return new Response('Blocked by UI prototype', { status: 403 });
    if (mode === 'error' || (mode === 'partial-error' && url.pathname === '/api/training/benchmark')) return Response.json({ error: 'Training benchmark unavailable' }, { status: 503 });
    if (url.pathname === '/api/search' && options.method === 'POST') return Response.json({ results: listings, history: responses['/api/search/history'], source: 'mock', added: 0 });
    if (/^\/api\/listings\/\d+$/.test(url.pathname)) return Response.json(listings.find(l => l.id === Number(url.pathname.split('/').at(-1))));
    if (/^\/api\/listings\/\d+\/price-history$/.test(url.pathname)) return Response.json(listings[0]?.price_history || []);
    if (/^\/api\/sellers\/[^/]+\/reputation$/.test(url.pathname)) return Response.json({ total_listings: 12, relist_ratio: 0.25 });
    if (options.method && options.method !== 'GET') return Response.json({ error: 'Read-only prototype: writes disabled' }, { status: 405 });
    return Response.json(responses[url.pathname] ?? {});
  };
  document.addEventListener('DOMContentLoaded', () => {
    const control = document.createElement('div');
    control.id = 'ui-stress-control';
    control.setAttribute('aria-label', 'Development test data');
    control.style.cssText = 'position:fixed;bottom:84px;left:50%;transform:translateX(-50%);z-index:99999;background:#dedede;color:#111;padding:5px;border-radius:9px;font:12px system-ui;display:flex;max-width:95vw;overflow-x:auto;gap:3px;';
    for (const [value, label] of Object.entries({ demo: 'Demo data', worst: 'Worst case', empty: 'Empty', one: 'One', huge: '1,284 rows', error: 'Error', 'partial-error': 'Partial error' })) {
      const button = document.createElement('button');
      button.textContent = label;
      button.setAttribute('aria-pressed', String(mode === value));
      button.style.cssText = `font:inherit;white-space:nowrap;border:0;padding:7px;color:#111;background:${mode === value ? '#fff' : 'transparent'};border-radius:5px;`;
      button.onclick = () => { params.set('data', value); params.set('view', document.querySelector('.view.active')?.id || 'dashboard'); location.search = params; };
      control.append(button);
    }
    document.body.append(control);
    if (params.has('view')) document.querySelector(`.nav-button[data-view="${CSS.escape(params.get('view'))}"]`)?.click();
  });
})();
