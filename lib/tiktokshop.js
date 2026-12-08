import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// TikTok Shop Open API (Partner Center app, e.g. "Livestreambot").
// Used for live sales numbers of a TikTok live room:
//   GET /analytics/202502/live_rooms/{live_room_id}/core_stats
//   GET /analytics/202502/live_rooms/{live_room_id}/product_stats
// live_room_id is the same room id tiktok-live-connector connects to.

const TOKEN_FILE = path.resolve("data/tiktokshop-token.json");
const API = "https://open-api.tiktokglobalshop.com";
const AUTH = "https://auth.tiktok-shops.com";

const env = name => (process.env[name] || "").trim();
const appKey = () => env("TTS_APP_KEY");
const appSecret = () => env("TTS_APP_SECRET");

let tokens = null;
function load() {
	if (tokens) return tokens;
	try { tokens = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8")); } catch { tokens = {}; }
	return tokens;
}
function save(t) {
	tokens = t;
	fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
	fs.writeFileSync(TOKEN_FILE, JSON.stringify(t, null, 2));
}

export const isConfigured = () => !!(appKey() && appSecret());
export const isAuthorized = () => isConfigured() && !!load().access_token;
export const authUrl = () => env("TTS_AUTH_URL");
export const sellerName = () => load().seller_name || "";

async function tokenRequest(params) {
	const q = new URLSearchParams({ app_key: appKey(), app_secret: appSecret(), ...params });
	const r = await fetch(`${AUTH}/api/v2/token/get?${q}`, { signal: AbortSignal.timeout(15000) }).then(x => x.json()).catch(() => ({}));
	const d = r.data || {};
	if (r.code !== 0 || !d.access_token) throw new Error(`TikTok Shop menolak: ${r.message || "tidak ada respons"}`);
	save({
		access_token: d.access_token,
		refresh_token: d.refresh_token,
		access_expire: Number(d.access_token_expire_in) * 1000 || Date.now() + 6 * 86400000,
		refresh_expire: Number(d.refresh_token_expire_in) * 1000 || 0,
		seller_name: d.seller_name || "",
		open_id: d.open_id || ""
	});
	return tokens;
}

// The seller opens the authorization link, approves, and lands on the app's
// redirect URL with ?code=...; the user pastes that address here.
export async function exchangeCode(redirectedUrl) {
	if (!isConfigured()) throw new Error("TTS_APP_KEY / TTS_APP_SECRET belum diisi di file .env");
	const raw = String(redirectedUrl || "").trim();
	let code = "";
	try { const u = new URL(raw); code = u.searchParams.get("code") || u.searchParams.get("auth_code") || ""; } catch {}
	if (!code) code = raw.match(/(?:auth_)?code=([^&\s#]+)/)?.[1] || (/^[\w-]{20,}$/.test(raw) ? raw : "");
	if (!code) throw new Error("Kode tidak ditemukan. Tempel alamat lengkap halaman setelah klik izinkan (yang ada ?code=...)");
	const t = await tokenRequest({ auth_code: decodeURIComponent(code), grant_type: "authorized_code" });
	return { seller: t.seller_name };
}

async function refresh() {
	const t = load();
	if (!t.refresh_token) throw new Error("Akses TikTok Shop habis, hubungkan ulang");
	await tokenRequest({ refresh_token: t.refresh_token, grant_type: "refresh_token" });
}

function sign(pathname, query, body = "") {
	const keys = Object.keys(query).filter(k => k !== "sign" && k !== "access_token").sort();
	const input = appSecret() + pathname + keys.map(k => k + query[k]).join("") + body + appSecret();
	return crypto.createHmac("sha256", appSecret()).update(input).digest("hex");
}

async function call(pathname, params = {}, retried = false) {
	if (!isAuthorized()) throw new Error("TikTok Shop belum dihubungkan");
	if (load().access_expire && Date.now() > load().access_expire - 600000) await refresh();
	const query = { app_key: appKey(), timestamp: String(Math.floor(Date.now() / 1000)), ...params };
	query.sign = sign(pathname, query);
	const res = await fetch(`${API}${pathname}?${new URLSearchParams(query)}`, {
		headers: { "content-type": "application/json", "x-tts-access-token": load().access_token },
		signal: AbortSignal.timeout(15000)
	});
	const r = await res.json().catch(() => ({ code: res.status, message: "HTTP " + res.status }));
	if (r.code !== 0) {
		if (!retried && /token|expire|auth/i.test(r.message || "") && String(r.code).startsWith("1050")) { await refresh(); return call(pathname, params, true); }
		const e = new Error(`${r.message || "gagal"} (${r.code})`);
		e.code = r.code;
		throw e;
	}
	return r.data || {};
}

const num = v => v == null || v === "" ? null : Number(v);
const money = m => m && m.amount != null ? Number(m.amount) : null;

export async function liveCoreStats(roomId) {
	const s = (await call(`/analytics/202502/live_rooms/${roomId}/core_stats`)).stats || {};
	return {
		gmv: money(s.local_gmv), currency: s.local_gmv?.currency || "IDR",
		sold: num(s.sales), orders: num(s.paid_order_count), ordersCreated: num(s.created_order_count), buyers: num(s.buyer_count),
		viewers: num(s.current_visitor_count), peak: num(s.peak_concurrent_user_count), views: num(s.watch_pv),
		productClicks: num(s.product_reach_count), productViews: num(s.product_view_count),
		ctr: num(s.click_through_rate), co: num(s.click_order_rate), avgWatch: num(s.avg_watching_duration),
		comments: num(s.accumulated_comment_count), shares: num(s.accumulated_sharing_count), follows: num(s.accumulated_new_follower_count)
	};
}

export async function liveProductStats(roomId) {
	const list = (await call(`/analytics/202502/live_rooms/${roomId}/product_stats`)).product_stats || [];
	return list.map(p => ({
		id: p.product_id, name: p.product_name || "", image: /^https:\/\//.test(p.main_image_url || "") ? p.main_image_url : "",
		live: !!p.is_live, gmv: money(p.local_gmv), sold: num(p.inventory_consumption_count), orders: num(p.paid_order_count),
		clicks: num(p.total_click_count), views: num(p.exposure_count), ctr: num(p.click_through_rate), co: num(p.click_order_rate),
		stock: num(p.inventory_left_count)
	})).sort((a, b) => (b.gmv || 0) - (a.gmv || 0));
}
