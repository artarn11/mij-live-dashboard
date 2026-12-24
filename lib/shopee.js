import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Shopee Open Platform v2 — Livestream module (user-level token).
// Comments come from v2.livestream.get_latest_comment_list, which returns
// the comments of the last ~10 seconds, so we poll every 3 seconds.

const TOKEN_FILE = path.resolve("data/shopee-token.json");

function env(name) {
	const v = (process.env[name] || "").trim();
	if (!v) throw new Error(`${name} belum diisi di file .env`);
	return v;
}

function loadTokens() {
	try {
		const saved = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8"));
		if (saved.access_token) return saved;
	} catch {}
	return {
		access_token: (process.env.SHOPEE_ACCESS_TOKEN || "").trim(),
		refresh_token: (process.env.SHOPEE_REFRESH_TOKEN || "").trim(),
		user_id: (process.env.SHOPEE_USER_ID || "").trim(),
		expired_at: 0
	};
}

function saveTokens(t) {
	fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
	fs.writeFileSync(TOKEN_FILE, JSON.stringify(t, null, 2));
}

const sign = (parts) => crypto.createHmac("sha256", env("SHOPEE_PARTNER_KEY")).update(parts.join("")).digest("hex");
const host = () => (process.env.SHOPEE_HOST || "https://partner.shopeemobile.com").replace(/\/$/, "");

let tokens = null;

// Which account the token belongs to (Livestream APIs need user_id).
function accountParams() {
	const t = tokens || loadTokens();
	if (t.user_id || process.env.SHOPEE_USER_ID) return { key: "user_id", value: String(t.user_id || process.env.SHOPEE_USER_ID).trim() };
	throw new Error("Akun Shopee belum dihubungkan sebagai user (live) — buka 🔌 Koneksi → Izin akun → Shopee");
}

export function isAuthorized() {
	const t = loadTokens();
	return !!(t.access_token && (t.user_id || process.env.SHOPEE_USER_ID));
}

// Step 1: link the live account opens to give this app access.
// Livestream APIs use USER-level authorization (not the shop authorization).
export function authUrl() {
	const partnerId = env("SHOPEE_PARTNER_ID");
	env("SHOPEE_PARTNER_KEY");
	const redirect = (process.env.SHOPEE_REDIRECT || "https://moncermar.com").trim();
	const base = (process.env.SHOPEE_AUTH_URL || "https://open.shopee.com/auth").trim();
	const q = new URLSearchParams({ partner_id: partnerId, auth_type: "user", redirect_uri: redirect, response_type: "code" });
	return `${base}?${q}`;
}

// Step 2: after approving, Shopee redirects to SHOPEE_REDIRECT?code=...&shop_id=...
// (or user_id / main_account_id). The user pastes that address; we trade the code for tokens.
export async function exchangeCode(redirectedUrl) {
	let q;
	try { q = new URL(String(redirectedUrl).trim()).searchParams; } catch { q = new URLSearchParams(String(redirectedUrl).replace(/^[^?]*\?/, "")); }
	const code = q.get("code");
	if (!code) throw new Error("Kode tidak ditemukan. Tempel alamat lengkap halaman setelah klik izinkan (yang ada ?code=...)");
	const partnerId = env("SHOPEE_PARTNER_ID");
	const apiPath = "/api/v2/auth/token/get";
	const ts = Math.floor(Date.now() / 1000);
	const body = { code, partner_id: Number(partnerId) };
	for (const k of ["shop_id", "main_account_id"]) if (q.get(k)) body[k] = Number(q.get(k));
	const res = await fetch(`${host()}${apiPath}?partner_id=${partnerId}&timestamp=${ts}&sign=${sign([partnerId, apiPath, ts])}`, {
		method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
	});
	const r = await res.json().catch(() => ({}));
	if (r.error || !r.access_token) throw new Error(`Shopee menolak: ${r.message || r.error || "HTTP " + res.status}`);
	const userId = r.user_id || body.user_id || (r.user_id_list || [])[0] || "";
	if (!userId) {
		throw new Error("Shopee memberi izin toko, bukan izin user live (tidak ada user_id). Klik lagi 'Buka halaman izin Shopee' — link-nya sudah diganti ke izin user — lalu ulangi.");
	}
	tokens = {
		access_token: r.access_token,
		refresh_token: r.refresh_token,
		expired_at: Date.now() + (r.expire_in || 14400) * 1000 - 120000,
		user_id: String(userId)
	};
	saveTokens(tokens);
	return { user_id: tokens.user_id };
}

async function refreshToken() {
	if (!tokens.refresh_token) throw new Error("Access token Shopee expired dan SHOPEE_REFRESH_TOKEN kosong");
	const partnerId = env("SHOPEE_PARTNER_ID");
	const apiPath = "/api/v2/auth/access_token/get";
	const ts = Math.floor(Date.now() / 1000);
	const url = `${host()}${apiPath}?partner_id=${partnerId}&timestamp=${ts}&sign=${sign([partnerId, apiPath, ts])}`;
	const res = await fetch(url, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ partner_id: Number(partnerId), refresh_token: tokens.refresh_token, [accountParams().key]: Number(accountParams().value) })
	});
	const body = await res.json().catch(() => ({}));
	if (body.error || !body.access_token) throw new Error(`Refresh token gagal: ${body.message || body.error || res.status}`);
	tokens = {
		access_token: body.access_token,
		refresh_token: body.refresh_token || tokens.refresh_token,
		expired_at: Date.now() + (body.expire_in || 14400) * 1000 - 120000,
		user_id: tokens.user_id || ""
	};
	saveTokens(tokens);
}

async function call(apiName, params = {}, retried = false, postBody = null) {
	if (!tokens) tokens = loadTokens();
	if (!tokens.access_token) throw new Error("Akun Shopee belum dihubungkan — buka 🔌 Koneksi → Izin akun → Shopee");
	if (tokens.expired_at && Date.now() > tokens.expired_at) await refreshToken();

	const partnerId = env("SHOPEE_PARTNER_ID");
	const acct = accountParams();
	const apiPath = `/api/v2/livestream/${apiName}`;
	const ts = Math.floor(Date.now() / 1000);
	const q = new URLSearchParams({
		partner_id: partnerId,
		timestamp: String(ts),
		access_token: tokens.access_token,
		[acct.key]: acct.value,
		sign: sign([partnerId, apiPath, ts, tokens.access_token, acct.value]),
		...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)]))
	});
	const res = postBody
		? await fetch(`${host()}${apiPath}?${q}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(postBody) })
		: await fetch(`${host()}${apiPath}?${q}`);
	const body = await res.json().catch(() => ({}));
	if (body.error) {
		if (!retried && /token/i.test(body.error + " " + (body.message || "")) && tokens.refresh_token) {
			await refreshToken();
			return call(apiName, params, true, postBody);
		}
		throw new Error(`${body.error}: ${body.message || ""}`.trim());
	}
	return body.response || {};
}

// ---------- live cart (keranjang) ----------
const priceOf = it => it.price_info || it.price || {};
const toItem = it => ({
	no: it.item_no ?? null, id: it.item_id, shopId: it.shop_id, name: it.name || "",
	image: /^https:\/\//.test(it.image_url || "") ? it.image_url : "",
	price: priceOf(it).current_price ?? null, original: priceOf(it).original_price ?? null
});

export async function getLiveItems(sessionId) {
	const items = [];
	let offset = 0;
	for (let page = 0; page < 5; page++) {
		const r = await call("get_item_list", { session_id: sessionId, offset, page_size: 100 });
		(r.list || []).forEach(it => items.push(toItem(it)));
		if (!r.more) break;
		offset = r.next_offset;
	}
	return items.sort((a, b) => (a.no ?? 999) - (b.no ?? 999));
}

export async function getShownItem(sessionId) {
	const r = await call("get_show_item", { session_id: sessionId });
	return r.has_show_item && r.item ? toItem(r.item) : null;
}

export async function pinItem(sessionId, itemId, shopId) {
	await call("update_show_item", {}, false, { session_id: Number(sessionId), item_id: Number(itemId), shop_id: Number(shopId) });
}

export async function unpinItem(sessionId) {
	await call("delete_show_item", {}, false, { session_id: Number(sessionId) });
}

// target: session ID, or a Shopee Live share link containing session=123
/** Is this session one of ours and still running? { ok } | { ended } | { error } */
export async function sessionCheck(sessionId) {
	try {
		const d = await call("get_session_detail", { session_id: sessionId });
		const ended = d.status === 2 || /end|finish|close/i.test(String(d.status || "")) || (Number(d.end_time) > 0 && Number(d.end_time) * 1000 < Date.now());
		return ended ? { ended: true, title: d.title || "" } : { ok: true, title: d.title || "" };
	} catch (e) { return { error: String(e.message || e) }; }
}

export function parseSession(target) {
	const t = String(target || "").trim();
	const m = t.match(/session(?:_id)?[=/](\d+)/i) || t.match(/^(\d+)$/);
	return m ? m[1] : "";
}

// Short share links (id.shp.ee/xxxx, shope.ee/xxxx) hide the session ID:
// follow the redirect to the full live URL.
export async function resolveSessionTarget(target) {
	const t = String(target || "").trim();
	if (parseSession(t)) return t;
	const m = t.match(/https?:\/\/(?:[\w-]+\.)?(?:shp\.ee|shope\.ee|shopee\.co\.id)\/\S+/i);
	if (!m) return t;
	try {
		const res = await fetch(m[0], { redirect: "follow", signal: AbortSignal.timeout(8000), headers: { "User-Agent": "Mozilla/5.0" } });
		const found = parseSession(res.url) || parseSession(decodeURIComponent(res.url)) || parseSession((await res.text()).slice(0, 200000));
		return found || t;
	} catch { return t; }
}

export function startShopee(target, { emit, status }) {
	const sessionId = parseSession(target);
	if (!sessionId) throw new Error("Link / Session ID Shopee tidak dikenali. Tempel link live Shopee yang berisi session=…");
	let stopped = false;
	let timer = null;
	let lastCheck = 0;
	let ended = false;
	const seen = new Set();

	// Shopee gives no playable stream (only the RTMP push address) and its web
	// player stays black when embedded, so the preview is the live cover plus
	// the live numbers from get_session_metric (penonton, pesanan, GMV, ...).
	let detail = {};
	let metrics = null;
	let metricsAt = 0;
	let lastMetric = 0;
	function shopeePreview() {
		const d = detail;
		const img = d.cover_image_url || d.cover_image || d.cover || "";
		const link = d.share_url || d.share_link || `https://live.shopee.co.id/share?from=live&session=${sessionId}`;
		return {
			type: "stats", src: /^https:\/\//.test(img) ? img : "", link,
			title: d.title || "", startedAt: Number(d.start_time) > 0 ? Number(d.start_time) * 1000 : null,
			metrics, metricsAt
		};
	}
	async function refreshMetrics() {
		lastMetric = Date.now();
		try {
			const m = await call("get_session_metric", { session_id: sessionId });
			const n = k => m[k] == null ? null : Number(m[k]);
			metrics = {
				ccu: n("ccu"), peak: n("peak_ccu"), views: n("views"), likes: n("likes"), comments: n("comments"), shares: n("shares"),
				orders: n("orders"), gmv: n("gmv"), atc: n("atc"), ctr: n("ctr"), co: n("co"), avgWatch: n("avg_viewing_duration")
			};
			metricsAt = Date.now();
			const patch = { preview: shopeePreview() };
			if (metrics.ccu != null) patch.viewers = metrics.ccu;
			status(patch);
		} catch {}
	}
	// status: 0 = belum mulai, 1 = sedang live, 2 = selesai (also accept text values)
	const isEnded = d => d.status === 2 || /end|finish|close/i.test(String(d.status || "")) || (Number(d.end_time) > 0 && Number(d.end_time) * 1000 < Date.now());

	async function checkSession() {
		lastCheck = Date.now();
		try {
			const d = await call("get_session_detail", { session_id: sessionId });
			if (isEnded(d)) {
				if (!ended) { ended = true; status({ state: "ended", message: "Live Shopee sudah selesai — laporan komentar dibuat otomatis" }); }
			} else {
				detail = d;
				status({ preview: shopeePreview() });
			}
		} catch {}
	}

	async function init() {
		status({ state: "connecting", message: `Menyambung ke sesi ${sessionId}…` });
		try {
			const d = await call("get_session_detail", { session_id: sessionId });
			lastCheck = Date.now();
			if (isEnded(d)) {
				ended = true;
				status({ state: "waiting", message: `Sesi ${sessionId} sudah selesai. Menunggu sesi live Shopee berikutnya…` });
				return;
			}
			detail = d;
			status({ state: "live", message: `Terhubung: ${d.title || "Sesi " + sessionId}`, preview: shopeePreview() });
			await refreshMetrics();
		} catch (e) {
			// Detail is only for the label; comments may still work.
			status({ state: "connecting", message: "Detail sesi tidak terbaca (" + String(e.message).slice(0, 100) + "), lanjut ambil komentar…" });
		}
		poll();
	}

	let fails = 0;
	async function poll() {
		if (stopped || ended) return;
		if (Date.now() - lastCheck > 30000) {
			await checkSession();
			if (ended) return;
		}
		if (Date.now() - lastMetric > 15000) refreshMetrics();
		try {
			const r = await call("get_latest_comment_list", { session_id: sessionId, offset: 0 });
			const list = (r.list || []).slice().sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
			list.forEach(c => {
				const key = String(c.comment_id ?? `${c.user_id}|${c.timestamp}|${c.content}`);
				if (seen.has(key)) return;
				seen.add(key);
				emit({
					platform: "shopee", id: key,
					name: c.username || "Penonton Shopee",
					text: c.content || "",
					at: c.timestamp ? Number(c.timestamp) * 1000 : undefined
				});
			});
			if (seen.size > 5000) seen.clear();
			// Clear any earlier hiccup message once comments flow again.
			if (fails) status({ state: "live", message: `Terhubung: ${detail?.title || "Sesi " + sessionId}` });
			else status({ state: "live" });
			fails = 0;
			timer = setTimeout(poll, 3000);
		} catch (e) {
			// Shopee sometimes rejects a single request (error_data, too many calls): only show
			// an error after several failures in a row, and back off meanwhile.
			fails++;
			console.log(`  [shopee] ${sessionId}: ${String(e.message || e).slice(0, 200)} (gagal ${fails}x berturut)`);
			if (fails >= 3) status({ state: "error", message: "Shopee: " + String(e.message || e).slice(0, 180) });
			timer = setTimeout(poll, Math.min(30000, 5000 * fails));
		}
	}
	init();

	return () => { stopped = true; clearTimeout(timer); };
}
