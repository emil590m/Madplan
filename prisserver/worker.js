/*
 * Prisopslag for madplan-appen  (Cloudflare Worker, gratis plan er nok)
 *
 * POST /prices
 *   body: { items: [{ k: "laks", n: "Laksefilet" }, ...], lat: 55.67, lng: 12.56, radius: 15000 }
 *   svar: { fetchedAt, source: "tjek", offers: { <k>: [ { store, dealer, heading, price, prePrice,
 *           size, unit, unitPrice, from, till, image } ] }, missing: [k...] }
 *
 * Kilde: Tjeks offentlige tilbudssøgning (samme data som eTilbudsavis-appen):
 *   https://squid-api.tjek.com/v2/offers/search
 * Den svarer uden API-nøgle i dag, men er IKKE en officielt licenseret adgang
 * (Tjeks vilkår gælder betalende kunder). Brug den kun til privat, lav volumen,
 * og cache svarene. Se README.md.
 */

export const STORE_MATCH = [
  // [app-id, regex på Tjeks dealer-navn]
  ['lidl', /^lidl/i],
  ['netto', /^netto/i],
  ['rema', /^rema/i],
  ['coop365', /coop\s*365/i],
  ['bilka', /^bilka/i],
  ['fotex', /^f(ø|o)tex/i],
  ['kvickly', /^kvickly/i],
  ['meny', /^meny/i],
  ['spar', /^spar/i],
  ['brugsen', /brugsen/i],
  ['lovbjerg', /^l(ø|o)vbjerg/i],
];

const API = 'https://squid-api.tjek.com/v2/offers/search';
const CACHE_SECONDS = 6 * 3600;

export function storeId(dealerName) {
  for (const [id, re] of STORE_MATCH) if (re.test(dealerName || '')) return id;
  return null;
}

const norm = s => (s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/å/g, 'a');

/* Ikke-madvarer og drikkevarer, der ellers matcher (fx "dild" -> "dild snaps"). */
const NOT_FOOD = /\b(snaps|akvavit|likor|vin|ol|gin|vodka|rom|whisky|shampoo|saebe|creme|parfume|lys|duft)\b/;

/* Alle ord i varenavnet skal stå i tilbuddets overskrift, og overskriften må ikke ligne en ikke-madvare. */
export function relevant(itemName, heading) {
  const words = norm(itemName).split(/[^a-z0-9]+/).filter(w => w.length >= 2);
  const h = norm(heading);
  if (NOT_FOOD.test(h)) return false;
  if (!words.length) return true;
  return words.every(w => h.includes(w.length > 4 ? w.slice(0, w.length - 1) : w));
}

export function simplify(o) {
  const q = o.quantity || {};
  const size = q.size && (q.size.from || q.size.to);
  const unit = q.unit && (q.unit.symbol || q.unit.si?.symbol);
  const pr = o.pricing || {};
  return {
    store: storeId(o.branding?.name || o.dealer?.name),
    dealer: o.branding?.name || o.dealer?.name || '',
    heading: o.heading,
    price: pr.price,
    prePrice: pr.pre_price ?? null,
    size: size || null,
    unit: unit || null,
    pieces: q.pieces ? (q.pieces.from || q.pieces.to) : null,
    from: o.run_from,
    till: o.run_till,
    image: o.images?.thumb || null,
  };
}

/* Henter tilbud for ét varenavn. fetchFn kan udskiftes i test. */
export async function searchItem(name, { lat, lng, radius = 15000, now = Date.now(), fetchFn = fetch } = {}) {
  const u = new URL(API);
  u.searchParams.set('query', name);
  u.searchParams.set('r_lat', String(lat));
  u.searchParams.set('r_lng', String(lng));
  u.searchParams.set('r_radius', String(radius));
  u.searchParams.set('limit', '24');
  const res = await fetchFn(u.toString(), { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error('tjek ' + res.status);
  const list = await res.json();
  const best = {};
  for (const raw of Array.isArray(list) ? list : []) {
    const o = simplify(raw);
    if (!o.store || typeof o.price !== 'number') continue;
    if (Date.parse(o.from) > now || Date.parse(o.till) < now) continue; // kun tilbud der gælder nu
    if (!relevant(name, o.heading)) continue;
    if (!best[o.store] || o.price < best[o.store].price) best[o.store] = o; // billigste pr. kæde
  }
  return Object.values(best).sort((a, b) => a.price - b.price);
}

export async function lookup(items, opts) {
  const offers = {}, missing = [];
  // små bidder, så vi ikke hamrer API'et
  for (let i = 0; i < items.length; i += 4) {
    const chunk = items.slice(i, i + 4);
    const res = await Promise.all(chunk.map(it => searchItem(it.n, opts).catch(() => null)));
    chunk.forEach((it, j) => {
      if (res[j] && res[j].length) offers[it.k] = res[j]; else missing.push(it.k);
    });
  }
  return { fetchedAt: new Date().toISOString(), source: 'tjek', offers, missing };
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', ...CORS } });

/* ---------- Husstand: deling af madplan mellem telefoner ----------
 * Kræver en D1-database bundet som DB (Settings > Bindings > D1 database, navn DB).
 * Tabellerne oprettes automatisk.
 *
 * POST /hh                 -> { code }            opretter en ny husstand
 * POST /hh/<code>/sync     body { rows: [{ g, ts, v }] }
 *                          -> { rows: [{ g, ts, v }], now }   alle rækker efter fletning
 * Hver række (g) er en del af appens data: "plan" (hele madplanen), "c:<vare>" (afkrydset
 * i indkøbslisten), "f:<ret>" (favorit). Den nyeste ts vinder pr. række.
 */
const CODE_ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // uden 0/O/1/I
export function newCode() {
  const b = new Uint8Array(8); crypto.getRandomValues(b);
  return Array.from(b, x => CODE_ABC[x % CODE_ABC.length]).join('');
}
export const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const G_RE = /^(plan|[cf]:[\p{L}0-9_-]{1,60})$/u;

let schemaReady = false;
async function schema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS hh (code TEXT PRIMARY KEY, created INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS hrow (code TEXT NOT NULL, g TEXT NOT NULL, ts INTEGER NOT NULL, v TEXT NOT NULL, PRIMARY KEY (code, g))'),
  ]);
  schemaReady = true;
}

export async function household(req, env, path) {
  const db = env.DB;
  if (!db) return json({ error: 'deling er ikke sat op (mangler DB)' }, 503);
  await schema(db);
  if (path === '/hh' && req.method === 'POST') {
    for (let i = 0; i < 5; i++) {
      const code = newCode();
      const r = await db.prepare('INSERT OR IGNORE INTO hh (code, created) VALUES (?, ?)').bind(code, Date.now()).run();
      if (r.meta && r.meta.changes) return json({ code });
    }
    return json({ error: 'prøv igen' }, 500);
  }
  const m = path.match(/^\/hh\/([A-Za-z0-9-]+)\/sync$/);
  if (!m || req.method !== 'POST') return json({ error: 'ukendt' }, 404);
  const code = normCode(m[1]);
  if (code.length !== 8) return json({ error: 'ugyldig kode' }, 404);
  const ok = await db.prepare('SELECT 1 FROM hh WHERE code = ?').bind(code).first();
  if (!ok) return json({ error: 'koden findes ikke' }, 404);
  let body;
  try { body = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
  const now = Date.now();
  const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 800).filter(r =>
    r && G_RE.test(r.g) && Number.isFinite(r.ts) && r.ts > 0 && typeof r.v === 'string' &&
    r.v.length <= (r.g === 'plan' ? 200000 : 10));
  if (rows.length) {
    const st = db.prepare('INSERT INTO hrow (code, g, ts, v) VALUES (?, ?, ?, ?) ON CONFLICT (code, g) DO UPDATE SET ts = excluded.ts, v = excluded.v WHERE excluded.ts > hrow.ts');
    // ts må højst ligge et døgn ude i fremtiden, så et forkert ur ikke låser en række
    await db.batch(rows.map(r => st.bind(code, r.g, Math.min(Math.round(r.ts), now + 864e5), r.v)));
  }
  const all = await db.prepare('SELECT g, ts, v FROM hrow WHERE code = ?').bind(code).all();
  return json({ rows: all.results || [], now });
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(req.url);
    if (url.pathname === '/hh' || url.pathname.startsWith('/hh/')) {
      try { return await household(req, env, url.pathname); }
      catch (e) { return json({ error: 'serverfejl', detail: String(e && e.message || e) }, 500); }
    }
    if (url.pathname !== '/prices' || req.method !== 'POST') return json({ error: 'POST /prices' }, 404);
    let body;
    try { body = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
    const items = (body.items || []).filter(x => x && x.k && x.n).slice(0, 60);
    const lat = Number(body.lat), lng = Number(body.lng);
    if (!items.length || !isFinite(lat) || !isFinite(lng)) return json({ error: 'items, lat, lng kræves' }, 400);
    // Grovere position i cachenøglen (ca. 5 km), så brugeres præcise position ikke gemmes
    const key = new Request('https://cache.local/' + encodeURIComponent(JSON.stringify({
      i: items.map(x => x.n.toLowerCase()).sort(), la: lat.toFixed(1), ln: lng.toFixed(1), r: body.radius || 15000,
    })));
    const cache = typeof caches !== 'undefined' ? caches.default : null;
    if (cache) { const hit = await cache.match(key); if (hit) return hit; }
    const out = json(await lookup(items, { lat: +lat.toFixed(2), lng: +lng.toFixed(2), radius: Math.min(+body.radius || 15000, 50000) }));
    out.headers.set('cache-control', 'public, max-age=' + CACHE_SECONDS);
    if (cache) ctx.waitUntil(cache.put(key, out.clone()));
    return out;
  },
};
