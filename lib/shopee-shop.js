import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Second Shopee app (Seller In House System) with SHOP-level authorization, used only to
// read the shop's product catalogue (names, SKUs, item ids). The live features keep using
// the livestream app in lib/shopee.js.
//   .env: SHOPEE_SHOP_PARTNER_ID, SHOPEE_SHOP_PARTNER_KEY

const TOKEN_FILE = path.resolve("data/shopee-shop-token.json");
const host = () => (process.env.SHOPEE_HOST || "https://partner.shopeemobile.com").replace(/\/$/, "");
const pid = () => (process.env.SHOPEE_SHOP_PARTNER_ID || "").trim();
const pkey = () => (process.env.SHOPEE_SHOP_PARTNER_KEY || "").trim();
const sign = parts => crypto.createHmac("sha256", pkey()).update(parts.join("")).digest("hex");
const read = () => { try { return JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8")); } catch { return null; } };
const save = t => { fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true }); fs.writeFileSync(TOKEN_FILE, JSON.stringify(t, null, 2)); };

export const isConfigured = () => !!(pid() && pkey());
export const isAuthorized = () => !!read()?.access_token;
export const shopId = () => read()?.shop_id || null;

// Link the shop owner opens to grant this app access to the shop.
export function authUrl(redirect) {
	if (!isConfigured()) throw new Error("SHOPEE_SHOP_PARTNER_ID / SHOPEE_SHOP_PARTNER_KEY belum diisi di .env");
	const p = "/api/v2/shop/auth_partner", ts = Math.floor(Date.now() / 1000);
	return `${host()}${p}?` + new URLSearchParams({ partner_id: pid(), timestamp: String(ts), sign: sign([pid(), p, ts]), redirect });
}

async function post(p, body) {
	const ts = Math.floor(Date.now() / 1000);
	const res = await fetch(`${host()}${p}?partner_id=${pid()}&timestamp=${ts}&sign=${sign([pid(), p, ts])}`, {
		method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, partner_id: Number(pid()) })
	});
	const r = await res.json().catch(() => ({}));
	if (r.error || !r.access_token) throw new Error(`Shopee menolak: ${r.message || r.error || "HTTP " + res.status}`);
	return r;
}

export async function exchangeCode(code, shop) {
	if (!code || !shop) throw new Error("code / shop_id tidak ada di alamat balik Shopee");
	const r = await post("/api/v2/auth/token/get", { code, shop_id: Number(shop) });
	const t = { shop_id: Number(shop), access_token: r.access_token, refresh_token: r.refresh_token, expired_at: Date.now() + (r.expire_in || 14400) * 1000 - 120000 };
	save(t);
	return { shop_id: t.shop_id };
}

async function token() {
	let t = read();
	if (!t?.access_token) throw new Error("Toko belum diotorisasi ke app produk — buka /api/shopee/shop-auth");
	if (Date.now() > t.expired_at) {
		const r = await post("/api/v2/auth/access_token/get", { refresh_token: t.refresh_token, shop_id: t.shop_id });
		t = { ...t, access_token: r.access_token, refresh_token: r.refresh_token || t.refresh_token, expired_at: Date.now() + (r.expire_in || 14400) * 1000 - 120000 };
		save(t);
	}
	return t;
}

async function get(p, params = {}) {
	const t = await token(), ts = Math.floor(Date.now() / 1000);
	const q = new URLSearchParams({ partner_id: pid(), timestamp: String(ts), access_token: t.access_token, shop_id: String(t.shop_id), sign: sign([pid(), p, ts, t.access_token, t.shop_id]), ...params });
	const r = await fetch(`${host()}${p}?${q}`).then(x => x.json()).catch(e => ({ error: "network", message: e.message }));
	if (r.error) throw new Error(`${p}: ${r.message || r.error}`);
	return r.response || {};
}

// Whole catalogue (NORMAL + UNLIST), with parent SKU and every variation SKU. Cached 6 hours.
let cache = { at: 0, items: [] };
export async function catalog(refresh = false) {
	if (!refresh && Date.now() - cache.at < 6 * 3600000 && cache.items.length) return cache.items;
	const ids = [];
	for (const status of ["NORMAL", "UNLIST"]) {
		for (let offset = 0, more = true; more && offset < 5000;) {
			const r = await get("/api/v2/product/get_item_list", { offset: String(offset), page_size: "100", item_status: status });
			(r.item || []).forEach(x => ids.push(x.item_id));
			more = !!r.has_next_page; offset = r.next_offset || offset + 100;
		}
	}
	const items = [];
	for (let i = 0; i < ids.length; i += 50) {
		const r = await get("/api/v2/product/get_item_base_info", { item_id_list: ids.slice(i, i + 50).join(",") });
		(r.item_list || []).forEach(x => items.push({ id: x.item_id, name: x.item_name || "", sku: x.item_sku || "", status: x.item_status || "", hasModel: !!x.has_model, models: [] }));
	}
	for (let i = 0; i < items.length; i += 5) {
		await Promise.all(items.slice(i, i + 5).filter(x => x.hasModel).map(async x => {
			try { const r = await get("/api/v2/product/get_model_list", { item_id: String(x.id) }); x.models = (r.model || []).map(m => m.model_sku).filter(Boolean); } catch {}
		}));
	}
	cache = { at: Date.now(), items };
	return items;
}

// Sold count / views per item (get_item_extra_info, max 50 ids per call).
export async function extraInfo(ids) {
	const out = {};
	for (let i = 0; i < ids.length; i += 50) {
		const r = await get("/api/v2/product/get_item_extra_info", { item_id_list: ids.slice(i, i + 50).join(",") });
		(r.item_list || []).forEach(x => { out[x.item_id] = { sale: x.sale ?? null, views: x.views ?? null, likes: x.likes ?? null, rating: x.rating_star ?? null }; });
	}
	return out;
}

// Stock per variant for one item.
export async function modelStock(itemId) {
	const r = await get("/api/v2/product/get_model_list", { item_id: itemId });
	return (r.model || []).map(m => ({ sku: m.model_sku, name: (r.tier_variation ? m.tier_index.map((t, i) => r.tier_variation[i]?.option_list?.[t]?.option).join(" / ") : ""), stock: m.stock_info_v2?.summary_info?.total_available_stock ?? m.stock_info?.[0]?.current_stock ?? null }));
}
