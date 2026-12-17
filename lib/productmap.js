// Pairs each Shopee cart SKU with the same product in the TikTok LIVE product list.
// Names differ between the two shops, so the dashboard suggests pairs and the team
// confirms or fixes them once; the TikTok pin extension then pins exactly that product.
import fs from "node:fs";
import path from "node:path";

const MAP_FILE = path.resolve("data/product-map.json");       // { [shopeeItemId]: { tiktok, at } }  tiktok "" = not on TikTok
const TT_FILE = path.resolve("data/tiktok-products.json");    // { titles: [...], at }

const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1)); };

// Per TikTok account (each LIVE room has its own cart): { accounts: { "@x": { titles, at } }, titles: union, at }
export const tiktokProducts = () => read(TT_FILE, { titles: [], at: 0, accounts: {} });
export function saveTiktokProducts(titles, account = "", full = false) {
	const clean = [...new Set((titles || []).map(t => String(t || "").trim().slice(0, 200)).filter(t => t.length > 12))].slice(0, 400);
	if (!clean.length) return 0;
	const d = tiktokProducts();
	d.accounts = d.accounts || {};
	const prev = d.accounts[account];
	// A full scan replaces the list; a partial one (only rows on screen) adds to a recent list.
	const merged = full || !prev || Date.now() - prev.at > 6 * 3600000 ? clean : [...new Set([...prev.titles, ...clean])].slice(0, 400);
	d.accounts[account] = { titles: merged, at: Date.now() };
	for (const [k, v] of Object.entries(d.accounts)) if (Date.now() - v.at > 24 * 3600000) delete d.accounts[k];
	d.titles = [...new Set(Object.values(d.accounts).flatMap(v => v.titles))];
	d.at = Date.now();
	write(TT_FILE, d);
	return merged.length;
}
// data/ is not in git, so a fresh server starts from the pairings kept in the repo.
const SEED_FILE = path.resolve("deploy/product-map.seed.json");
export const manualPairs = () => fs.existsSync(MAP_FILE) ? read(MAP_FILE, {}) : read(SEED_FILE, {});
export function setPair(itemId, tiktok, extra = {}) {
	const m = manualPairs();
	if (tiktok === null || tiktok === undefined) delete m[String(itemId)];
	else m[String(itemId)] = { tiktok: String(tiktok).slice(0, 200), ...extra, at: Date.now() };
	write(MAP_FILE, m);
}

// ---------- Import from the shops' product export files (pasted from Excel / Sheets) ----------
// Both shops use the same seller SKU codes, so a Shopee item and a TikTok product are the same
// product exactly when they share a SKU code. No name guessing.
function parseTable(text) {
	const rows = String(text || "").replace(/\r/g, "").split("\n").map(l => l.split("\t").map(c => c.trim().replace(/^"|"$/g, "")));
	return rows.filter(r => r.some(Boolean));
}
function findHeader(rows, want) {
	let best = null;
	rows.slice(0, 8).forEach((r, i) => {
		const cols = {};
		for (const [k, re] of Object.entries(want)) {
			const idx = r.map((h, j) => ({ h, j })).filter(x => re.test(x.h)).map(x => x.j);
			if (idx.length) cols[k] = idx;
		}
		const score = Object.keys(cols).length;
		if (score >= 2 && cols.sku && (!best || score > best.score)) best = { i, cols, score };
	});
	return best;
}
const cleanSku = s => String(s || "").trim().toUpperCase().replace(/\s+/g, "");
const ID_RE = /^(kode produk|id produk|product[ _]?id|item[ _]?id|et_title_product_id)$/i;
const NAME_RE = /^(nama produk|product[ _]?name|item[ _]?name|et_title_product_name)$/i;
const SKU_RE = /(^|[^a-z])sku/i;

function readExport(text, label) {
	const rows = parseTable(text);
	if (!rows.length) throw new Error(`Data ${label} kosong`);
	const h = findHeader(rows, { id: ID_RE, name: NAME_RE, sku: SKU_RE });
	if (!h || !h.cols.id) throw new Error(`Kolom ${label} tidak dikenali: perlu kolom ID produk (mis. "Kode Produk" / "Product ID") dan kolom SKU. Copy semua kolom termasuk baris judulnya.`);
	// "SKU ID" on TikTok is TikTok's own number, not the seller code.
	const skuCols = h.cols.sku.filter(j => !/sku[ _]?id/i.test(rows[h.i][j]));
	const out = new Map(); // productId -> { id, name, skus:Set }
	let last = null;
	for (const r of rows.slice(h.i + 1)) {
		let id = (r[h.cols.id[0]] || "").replace(/\D/g, "");
		const name = h.cols.name ? r[h.cols.name[0]] || "" : "";
		if (!id && last && !name) id = last.id;   // variant rows under a product
		if (!id) continue;
		const p = out.get(id) || { id, name: "", skus: new Set() };
		if (name && !p.name) p.name = name;
		skuCols.forEach(j => { const k = cleanSku(r[j]); if (k && k !== "-") p.skus.add(k); });
		out.set(id, p); last = p;
	}
	return [...out.values()];
}

/** Pair Shopee items with TikTok products by shared seller SKU; saves confirmed pairs. */
export function importBySku(shopeeText, tiktokText) {
	const sh = readExport(shopeeText, "Shopee"), tt = readExport(tiktokText, "TikTok");
	const bySku = new Map();
	tt.forEach(p => p.skus.forEach(k => { if (!bySku.has(k)) bySku.set(k, new Set()); bySku.get(k).add(p); }));
	const res = { paired: 0, noSku: [], noMatch: [], conflict: [], tiktokNoName: 0 };
	const m = manualPairs();
	for (const s of sh) {
		if (!s.skus.size) { res.noSku.push(s.name || s.id); continue; }
		const hits = new Set();
		s.skus.forEach(k => (bySku.get(k) || []).forEach(p => hits.add(p)));
		if (!hits.size) { res.noMatch.push(s.name || s.id); continue; }
		if (hits.size > 1) { res.conflict.push(`${s.name || s.id} → ${[...hits].map(p => p.name || p.id).join(" / ")}`); continue; }
		const t = [...hits][0];
		if (!t.name) res.tiktokNoName++;
		const shared = [...s.skus].filter(k => t.skus.has(k));
		m[s.id] = { tiktok: t.name, tiktokId: t.id, sku: shared.slice(0, 5).join(", "), source: "sku", at: Date.now() };
		res.paired++;
	}
	write(MAP_FILE, m);
	res.shopeeCount = sh.length; res.tiktokCount = tt.length;
	return res;
}

const norm = s => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const STOP = new Set(["dan", "untuk", "dengan", "yang", "di", "ke", "the", "and", "for", "with", "of", "pcs", "original", "ori", "murah", "kuat", "bagus", "garansi", "tahun", "promo", "termurah"]);
const tokens = s => new Set(norm(s).split(" ").filter(w => w.length > 1 && !STOP.has(w)));

// Word overlap, plus model numbers: "X8" vs "X12" are different products even if every other word matches.
export function matchScore(a, b) {
	const A = tokens(a), B = tokens(b);
	if (!A.size || !B.size) return 0;
	let n = 0;
	A.forEach(w => { if (B.has(w)) n++; });
	let sc = (2 * n) / (A.size + B.size);
	const mA = [...A].filter(w => /\d/.test(w)), mB = new Set([...B].filter(w => /\d/.test(w)));
	const xA = mA.filter(w => /^x\d+$/.test(w)), xB = [...mB].filter(w => /^x\d+$/.test(w));
	if (xA.length && xB.length && !xA.some(w => mB.has(w))) sc -= 0.5;
	sc += 0.08 * mA.filter(w => mB.has(w)).length;
	return sc;
}

/** shopee: [{ id, no, name }] → [{ id, tiktok, source: "manual"|"auto"|"none", score }] */
export function pairAll(shopee, titles = tiktokProducts().titles) {
	const manual = manualPairs();
	const taken = new Set(Object.values(manual).map(p => p.tiktok).filter(Boolean));
	const out = new Map();
	shopee.forEach(it => { const m = manual[String(it.id)]; if (m) out.set(String(it.id), { id: it.id, tiktok: m.tiktok, tiktokId: m.tiktokId || "", tiktokNames: m.tiktokNames || [], sku: m.sku || "", via: m.source || "", source: "manual", score: 1 }); });
	// Best remaining pairs first, each TikTok product used once.
	const cands = [];
	shopee.filter(it => !out.has(String(it.id))).forEach(it => titles.forEach(t => { if (!taken.has(t)) cands.push({ it, t, s: matchScore(it.name, t) }); }));
	cands.sort((a, b) => b.s - a.s);
	for (const c of cands) {
		if (c.s < 0.4) break;
		if (out.has(String(c.it.id)) || taken.has(c.t)) continue;
		out.set(String(c.it.id), { id: c.it.id, tiktok: c.t, source: "auto", score: Math.round(c.s * 100) / 100 });
		taken.add(c.t);
	}
	return shopee.map(it => out.get(String(it.id)) || { id: it.id, tiktok: "", source: "none", score: 0 });
}

/** What to pin on TikTok for one Shopee item: { target } (confirmed pair), { skip } (marked "not on TikTok"), or { unpaired }. */
export function tiktokTargetFor(item, shopee) {
	const p = pairAll(shopee).find(x => String(x.id) === String(item.id));
	if (!p) return {};
	// Only pairs a person confirmed: no guessing when pinning.
	if (p.source === "manual") {
		const names = [...new Set([p.tiktok, ...(p.tiktokNames || [])].filter(Boolean))];
		return names.length || p.tiktokId ? { target: p.tiktok || names[0] || "", targets: names, targetId: p.tiktokId || "" } : { skip: true };
	}
	return { unpaired: true };
}
