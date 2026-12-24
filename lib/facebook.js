import fs from "node:fs";
import path from "node:path";

const GRAPH = "https://graph.facebook.com/v21.0";
const TOKEN_FILE = path.resolve("data/facebook-token.json");

// One Page per dashboard card: { pages: { facebook: {token, page, page_id}, facebook2: {...} } }
// (old files held a single Page at the top level: that one belongs to the first card, "facebook").
function loadAll() {
	let d = {};
	try { d = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8")); } catch {}
	if (d.token && !d.pages) d = { pages: { facebook: { token: d.token, page: d.page, page_id: d.page_id, saved_at: d.saved_at } } };
	return { pages: d.pages || {} };
}
function saveAll(d) {
	fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
	fs.writeFileSync(TOKEN_FILE, JSON.stringify(d, null, 2));
}
function savedToken(conn = "facebook") { return loadAll().pages[conn] || {}; }
function pageToken(conn = "facebook") {
	return savedToken(conn).token || (conn === "facebook" ? (process.env.FB_PAGE_ACCESS_TOKEN || "").trim() : "");
}
export const facebookPageName = conn => savedToken(conn).page || "";
export function forgetFacebook(conn) {
	const d = loadAll();
	if (d.pages[conn]) { delete d.pages[conn]; saveAll(d); }
}

export function facebookStatus(conn = "facebook") {
	const t = savedToken(conn);
	return { authorized: !!pageToken(conn), page: t.page || "", appReady: !!((process.env.FB_APP_ID || "").trim() && (process.env.FB_APP_SECRET || "").trim()) };
}

async function rawGraph(p, token, params = {}) {
	const url = new URL(GRAPH + p);
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	url.searchParams.set("access_token", token);
	const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
	noteUsage(res.headers);
	const body = await res.json().catch(() => ({}));
	if (!res.ok || body.error) {
		const e = new Error(body.error?.message || `HTTP ${res.status}`);
		e.code = body.error?.code;
		throw e;
	}
	return body;
}

// Facebook limits calls per app per hour (error #4 / #17 / #32 / #613). The
// response headers say how full the quota is (0-100%), so polling slows down
// before the limit is hit, and pauses completely once it is.
const RATE_CODES = new Set([4, 17, 32, 613, 80001]);
export const isRateLimit = e => RATE_CODES.has(Number(e?.code)) || /request limit|rate limit|too many calls/i.test(String(e?.message || ""));
let usagePct = 0;
function noteUsage(h) {
	let pct = 0;
	try {
		const app = JSON.parse(h.get("x-app-usage") || "{}");
		pct = Math.max(app.call_count || 0, app.total_time || 0, app.total_cputime || 0);
		const buc = JSON.parse(h.get("x-business-use-case-usage") || "{}");
		Object.values(buc).flat().forEach(u => { pct = Math.max(pct, u.call_count || 0, u.total_time || 0, u.total_cputime || 0); });
	} catch {}
	usagePct = pct;
}
// Multiplier for every poll delay: 1x normally, slower as the quota fills up.
const slow = () => usagePct >= 90 ? 6 : usagePct >= 75 ? 3 : usagePct >= 50 ? 1.5 : 1;
let pausedUntil = 0;

// One-click login: Facebook sends the browser back to
// http://localhost:3939/api/facebook/callback?code=... (localhost redirects are
// allowed while the Facebook app is in development mode).
const FB_SCOPES = "pages_show_list,pages_read_engagement,pages_read_user_content,pages_manage_engagement";
let pendingUserToken = "";
// conn = which dashboard card the Page is for; it travels through Facebook as "state".
export function fbLoginUrl(redirectUri, conn = "facebook") {
	const appId = (process.env.FB_APP_ID || "").trim();
	if (!appId) throw new Error("FB_APP_ID belum diisi di file .env");
	// Business apps use "Facebook Login for Business": a Configuration ID replaces the scope list.
	const configId = (process.env.FB_CONFIG_ID || "").trim();
	const q = new URLSearchParams({ client_id: appId, redirect_uri: redirectUri, response_type: "code", state: conn, ...(configId ? { config_id: configId } : { scope: FB_SCOPES }) });
	return `https://www.facebook.com/v21.0/dialog/oauth?${q}`;
}
export async function exchangeFbCode(code, redirectUri, conn = "facebook") {
	const appId = (process.env.FB_APP_ID || "").trim(), secret = (process.env.FB_APP_SECRET || "").trim();
	if (!appId || !secret) throw new Error("FB_APP_ID / FB_APP_SECRET belum diisi di file .env");
	const url = new URL(GRAPH + "/oauth/access_token");
	url.search = new URLSearchParams({ client_id: appId, client_secret: secret, redirect_uri: redirectUri, code }).toString();
	const body = await fetch(url).then(r => r.json()).catch(() => ({}));
	if (!body.access_token) throw new Error(body.error?.message || "Facebook tidak memberi token");
	pendingUserToken = body.access_token;
	return saveFacebookToken(body.access_token, "", conn);
}
export function pickFbPage(pageId, conn = "facebook") {
	if (!pendingUserToken) throw new Error("Login Facebook dulu");
	return saveFacebookToken(pendingUserToken, pageId, conn);
}

// Accepts a Page token, or a User token (e.g. from Graph API Explorer) and
// picks the Page token from it. With FB_APP_ID + FB_APP_SECRET in .env the
// user token is first upgraded to a long-lived one, so the Page token does
// not expire.
export async function saveFacebookToken(input, pageId, conn = "facebook") {
	let token = String(input || "").trim();
	if (!token) throw new Error("Token kosong");
	const appId = (process.env.FB_APP_ID || "").trim(), secret = (process.env.FB_APP_SECRET || "").trim();
	if (appId && secret) {
		try {
			const r = await rawGraph("/oauth/access_token", token, { grant_type: "fb_exchange_token", client_id: appId, client_secret: secret, fb_exchange_token: token });
			if (r.access_token) token = r.access_token;
		} catch {}
	}
	let pages = [];
	// Follow every page of results: accounts that manage many Pages get them 100 at a time.
	try {
		let after = "";
		for (let i = 0; i < 20; i++) {
			const r = await rawGraph("/me/accounts", token, { fields: "id,name,access_token", limit: "100", ...(after ? { after } : {}) });
			pages.push(...(r.data || []));
			after = r.paging?.next ? r.paging?.cursors?.after || "" : "";
			if (!after) break;
		}
	} catch {}
	pages.sort((a, b) => a.name.localeCompare(b.name, "id"));
	let chosen;
	if (pages.length) {
		chosen = pageId ? pages.find(p => p.id === String(pageId)) : pages.length === 1 ? pages[0] : null;
		if (!chosen) return { choose: pages.map(p => ({ id: p.id, name: p.name })) };
		token = chosen.access_token;
	}
	const me = await rawGraph("/me", token, { fields: "id,name" });
	const d = loadAll();
	const other = Object.entries(d.pages).find(([k, v]) => k !== conn && v.page_id === me.id);
	if (other) throw new Error(`Page ${me.name} sudah tersambung di akun Facebook lain di dashboard. Pilih Page lain.`);
	d.pages[conn] = { token, page: me.name, page_id: me.id, saved_at: Date.now() };
	saveAll(d);
	return { ok: true, page: me.name, conn };
}

async function graph(conn, path, params = {}) {
	const token = pageToken(conn);
	if (!token) throw new Error("Token Facebook belum diisi — buka 🔌 Koneksi → Izin akun → Login dengan Facebook");
	const url = new URL(GRAPH + path);
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	url.searchParams.set("access_token", token);
	const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
	noteUsage(res.headers);
	const body = await res.json().catch(() => ({}));
	if (!res.ok || body.error) {
		const e = new Error(body.error?.message || `HTTP ${res.status}`);
		e.code = body.error?.code;
		throw e;
	}
	return body;
}


// Lives running right now per card (set by startFacebook), for posting the pinned product.
const currentLive = {};
export const facebookLiveId = () => Object.values(currentLive).find(Boolean) || "";

// Facebook has no product pin since Live Shopping ended (2022): every live Page comments the product instead.
export async function commentOnLive(message) {
	const live = Object.entries(currentLive).filter(([, v]) => v);
	if (!live.length) throw new Error("Facebook tidak sedang live");
	const results = await Promise.allSettled(live.map(([conn, vid]) => commentOne(conn, vid, message)));
	const failed = results.find(r => r.status === "rejected");
	if (failed && results.every(r => r.status === "rejected")) throw failed.reason;
	return results.filter(r => r.status === "fulfilled").length;
}
async function commentOne(conn, videoId, message) {
	const token = pageToken(conn);
	if (!token) throw new Error("Facebook belum dihubungkan");
	const res = await fetch(`${GRAPH}/${videoId}/comments`, {
		method: "POST",
		body: new URLSearchParams({ message, access_token: token }),
		signal: AbortSignal.timeout(15000)
	});
	const body = await res.json().catch(() => ({}));
	if (!res.ok || body.error) {
		const m = body.error?.message || `HTTP ${res.status}`;
		if (/permission|pages_manage_engagement|\(#200\)|\(#10\)/i.test(m)) throw new Error("Izin komentar belum ada: tambah pages_manage_engagement di app Facebook, lalu Login dengan Facebook ulang");
		throw new Error(m);
	}
	return body.id;
}

// target: kosong (auto-deteksi live Page), ID live video, atau link video Facebook
function parseTarget(target) {
	const t = String(target || "").trim();
	if (!t) return "";
	const m = t.match(/(?:videos\/|v=|live_videos\/)(\d{6,})/) || t.match(/^(\d{6,})$/);
	return m ? m[1] : t;
}

export function startFacebook(target, { emit, status, conn = "facebook" }) {
	let stopped = false;
	let timer = null;
	const auto = !parseTarget(target);
	let videoId = parseTarget(target);
	let lastCheck = 0;
	let ended = false;
	const seen = new Set();

	function fbPreview(permalink) {
		if (!permalink) return null;
		const href = permalink.startsWith("http") ? permalink : "https://www.facebook.com" + permalink;
		return { type: "iframe", src: `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(href)}&show_text=false&autoplay=true&mute=true`, link: href };
	}

	// Every 30s: is the live still running? (also gives the preview link)
	async function checkLive() {
		lastCheck = Date.now();
		let info;
		try { info = await graph(conn, `/${videoId}`, { fields: "status,permalink_url,title" }); } catch { return; }
		if (info.status && info.status !== "LIVE") {
			if (!ended) {
				ended = true;
				status({ state: "ended", message: "Live Facebook sudah selesai — laporan komentar dibuat otomatis" });
			}
			currentLive[conn] = "";
			if (auto) { videoId = ""; ended = false; seen.clear(); }
			return;
		}
		ended = false;
		currentLive[conn] = videoId;
		status({ state: "live", preview: fbPreview(info.permalink_url) });
	}

	async function findLive() {
		const r = await graph(conn, "/me/live_videos", { broadcast_status: '["LIVE"]', fields: "id,title,video{id}", limit: "5" });
		return r.data?.[0] || null;
	}

	const later = ms => { timer = setTimeout(poll, Math.round(ms * slow())); };
	async function poll() {
		if (stopped) return;
		const wait = pausedUntil - Date.now();
		if (wait > 0) { timer = setTimeout(poll, wait + 1000); return; }
		try {
			if (!videoId) {
				const live = await findLive();
				if (!live) {
					status({ state: "waiting", message: "Menunggu Page live — otomatis tersambung saat live mulai", preview: null });
					later(60000);
					return;
				}
				videoId = live.id;
				currentLive[conn] = videoId;
				status({ state: "live", message: `Terhubung: ${live.title || "Live Facebook"}` });
			}
			if (Date.now() - lastCheck > 60000) {
				await checkLive();
				if (!videoId || ended) { later(60000); return; }
			}
			const r = await graph(conn, `/${videoId}/comments`, {
				fields: "id,message,created_time,from{id,name,picture}",
				order: "reverse_chronological",
				live_filter: "no_filter",
				limit: "50"
			});
			const fresh = (r.data || []).filter(c => !seen.has(c.id)).reverse();
			fresh.forEach(c => {
				seen.add(c.id);
				emit({
					platform: "facebook", id: c.id,
					name: c.from?.name || "Penonton Facebook",
					avatar: c.from?.picture?.data?.url || "",
					text: c.message || "",
					at: c.created_time ? Date.parse(c.created_time) : undefined
				});
			});
			if (seen.size > 5000) seen.clear();
			status({ state: "live" });
			later(5000);
		} catch (e) {
			if (isRateLimit(e)) {
				// Wait it out instead of hammering: Facebook lifts the limit within the hour.
				pausedUntil = Math.max(pausedUntil, Date.now() + 10 * 60000);
				const at = new Date(pausedUntil).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" });
				status({ state: "connecting", message: `Facebook lagi membatasi panggilan — dashboard istirahat, coba lagi otomatis jam ${at}` });
				timer = setTimeout(poll, pausedUntil - Date.now() + 1000);
				return;
			}
			status({ state: "error", message: "Facebook: " + String(e.message || e).slice(0, 180) });
			later(30000);
		}
	}
	poll();

	return () => { stopped = true; clearTimeout(timer); if (currentLive[conn] === videoId) currentLive[conn] = ""; };
}
