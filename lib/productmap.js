// Pairs each Shopee cart SKU with the same product in the TikTok LIVE product list.
// Names differ between the two shops, so the dashboard suggests pairs and the team
// confirms or fixes them once; the TikTok pin extension then pins exactly that product.
import fs from "node:fs";
import path from "node:path";

const MAP_FILE = path.resolve("data/product-map.json");       // { [shopeeItemId]: { tiktok, at } }  tiktok "" = not on TikTok
const TT_FILE = path.resolve("data/tiktok-products.json");    // { titles: [...], at }

const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1)); };

export const tiktokProducts = () => read(TT_FILE, { titles: [], at: 0 });
export function saveTiktokProducts(titles) {
	const clean = [...new Set((titles || []).map(t => String(t || "").trim().slice(0, 200)).filter(Boolean))].slice(0, 300);
	if (clean.length) write(TT_FILE, { titles: clean, at: Date.now() });
	return clean.length;
}
export const manualPairs = () => read(MAP_FILE, {});
export function setPair(itemId, tiktok) {
	const m = manualPairs();
	if (tiktok === null || tiktok === undefined) delete m[String(itemId)];
	else m[String(itemId)] = { tiktok: String(tiktok).slice(0, 200), at: Date.now() };
	write(MAP_FILE, m);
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
	shopee.forEach(it => { const m = manual[String(it.id)]; if (m) out.set(String(it.id), { id: it.id, tiktok: m.tiktok, source: "manual", score: 1 }); });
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
	if (p.source === "manual") return p.tiktok ? { target: p.tiktok } : { skip: true };
	return { unpaired: true };
}
