import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { startTikTok } from "./lib/tiktok.js";
import { startFacebook, facebookStatus, saveFacebookToken, fbLoginUrl, exchangeFbCode, pickFbPage, facebookLiveId, commentOnLive, facebookPageName, forgetFacebook } from "./lib/facebook.js";
import { getLiveItems, getShownItem, pinItem, unpinItem, parseSession, resolveSessionTarget, sessionCheck } from "./lib/shopee.js";
import * as tts from "./lib/tiktokshop.js";
import * as shopeeShop from "./lib/shopee-shop.js";
import { startShopee, authUrl as shopeeAuthUrl, exchangeCode as shopeeExchange, isAuthorized as shopeeAuthorized } from "./lib/shopee.js";
import { buildReport, productMentions } from "./lib/report.js";
import { notify, escTg, telegramReady, createHealthWatch } from "./lib/notify.js";
import { pairAll, setPair, saveTiktokProducts, tiktokProducts, tiktokTargetFor, importBySku } from "./lib/productmap.js";
import * as auth from "./lib/auth.js";
import { startWatch as watchShopee } from "./lib/shopee-watch.js";
import { Readable } from "node:stream";

try { process.loadEnvFile(".env"); } catch {}

const PORT = Number(process.env.PORT) || 3939;
const HOST = (process.env.HOST || "127.0.0.1").trim();
const LOOPBACK_HOST = ["127.0.0.1", "localhost", "::1"].includes(HOST);
// Address people open the dashboard at (used for login callbacks), e.g. https://live.moncerindonesiajaya.com
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).trim().replace(/\/$/, "");
const PUBLIC = path.resolve("public");
const CONFIG_FILE = path.resolve("data/targets.json");
const SESSION_DIR = path.resolve("data/sessions");
const REPORT_DIR = path.resolve("reports");
const STARTERS = { tiktok: startTikTok, facebook: startFacebook, shopee: startShopee };

// ---------- state ----------
// A "connection" is one account on one platform. TikTok can have several
// (e.g. two shop accounts live at the same time).
const clients = new Set();
const history = [];
const conns = {}; // id -> { id, platform, target, label, state, message, viewers }
const stops = {};
// Shopee: one seller account per app permission, so one card. TikTok & Facebook: several accounts/Pages.
const MAX_PER_PLATFORM = { tiktok: 5, facebook: 5, shopee: 1 };

function tiktokUser(target) {
	return String(target || "").trim().replace(/^https?:\/\/(www\.)?tiktok\.com\//i, "").replace(/^@/, "").split(/[/?#]/)[0];
}

function labelFor(c) {
	if (c.platform === "tiktok") { const u = tiktokUser(c.target); return u ? "@" + u : "TikTok"; }
	if (c.platform === "facebook") return facebookPageName(c.id) || "Facebook";
	return "Shopee";
}

function addConn(platform, id, target = "") {
	if (!id) {
		let n = 1;
		while (conns[platform + n]) n++;
		id = platform + n;
	}
	conns[id] = { id, platform, target, label: "", state: "off", message: "", viewers: null, preview: null };
	conns[id].label = labelFor(conns[id]);
	return conns[id];
}

let shopeeFrame = null; // latest Shopee Live Studio screenshot from the live PC
let resume = [];
try {
	const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
	if (Array.isArray(saved.connections)) {
		for (const c of saved.connections) {
			if (!STARTERS[c.platform] || typeof c.id !== "string") continue;
			addConn(c.platform, c.id, String(c.target || ""));
			if (c.active) resume.push(c.id);
		}
	} else {
		// old format: { tiktok: "...", facebook: "...", shopee: "...", active: [...] }
		const active = Array.isArray(saved.active) ? saved.active : [];
		for (const p of Object.keys(STARTERS)) {
			const id = p === "tiktok" ? "tiktok1" : p;
			addConn(p, id, typeof saved[p] === "string" ? saved[p] : "");
			if (active.includes(p)) resume.push(id);
		}
	}
} catch {}
if (!Object.values(conns).some(c => c.platform === "tiktok")) addConn("tiktok", "tiktok1");
if (!conns.facebook) addConn("facebook", "facebook");
if (!conns.shopee) addConn("shopee", "shopee");

function saveTargets() {
	fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
	const connections = Object.values(conns).map(c => ({ id: c.id, platform: c.platform, target: c.target, active: !!stops[c.id] }));
	fs.writeFileSync(CONFIG_FILE, JSON.stringify({ connections }, null, 2));
}

function broadcast(type, data) {
	const line = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
	for (const res of clients) res.write(line);
}

// ---------- live sessions (every comment is kept until the live ends) ----------
// Each connection has at most one open session. Messages are appended to
// data/sessions/<sid>.jsonl as they arrive, so nothing is lost if the
// dashboard is closed mid-live. When the live ends a report is written to
// reports/ and the session file is moved to data/sessions/done/.
let productCache = { session: "", at: 0, items: [] };
// Last known cart (number + name), kept on disk so reports can match comments to products
// even for TikTok/Facebook lives or after a restart.
const PRODUCTS_FILE = path.resolve("data/products.json");
function saveProducts(items) {
	if (!items?.length) return;
	try { fs.mkdirSync(path.dirname(PRODUCTS_FILE), { recursive: true }); fs.writeFileSync(PRODUCTS_FILE, JSON.stringify(items.map(it => ({ id: it.id, no: it.no, name: it.name, image: it.image || "" })))); } catch {}
}
function knownProducts() {
	if (productCache.items?.length) return productCache.items.map(it => ({ id: it.id, no: it.no, name: it.name, image: it.image || "" }));
	try { return JSON.parse(fs.readFileSync(PRODUCTS_FILE, "utf8")); } catch { return []; }
}
let shownCache = { at: 0, item: null };
// Comment text posted on the Facebook live when a product is pinned. Placeholders: {no} {name} {price} {link}
function fbPinText(it) {
	const price = it.price != null ? "Rp" + Math.round(it.price).toLocaleString("id-ID") : "";
	const link = `https://shopee.co.id/product/${it.shopId}/${it.id}`;
	const tpl = (process.env.FB_PIN_TEMPLATE || "📌 {name}\nCheckout: {link}").replace(/\\n/g, "\n");
	return tpl.replace(/\{no\}/g, it.no ?? "").replace(/\{name\}/g, it.name).replace(/\{price\}/g, price ? " — " + price : "").replace(/\{link\}/g, link);
}
let expectedPin = null;
// TikTok has no pin API: a Chrome extension on the live PC fetches this command and clicks Pin itself.
let tiktokPinCmd = null;       // { id, no, name, at }
let tiktokExtSeen = 0;         // last time any extension checked in
const tiktokExtByAccount = {};  // "@handle" (or "" when not set in the extension) -> last check-in
const normAcc = a => { const t = String(a || "").trim().toLowerCase().replace(/^@?/, "@"); return t === "@" ? "" : t.slice(0, 60); };
// Live TikTok cards and whether the pin extension of that account is checking in.
function tiktokPinCoverage() {
	const live = Object.values(conns).filter(c => c.platform === "tiktok" && c.state === "live").map(c => normAcc(c.target || c.label));
	const fresh = a => Date.now() - (tiktokExtByAccount[a] || 0) < 90000;
	const unnamed = fresh("");
	const ready = live.filter(fresh), missing = live.filter(a => !fresh(a));
	// An extension without an account set covers one live account when only one is missing.
	if (unnamed && missing.length === 1) ready.push(missing.pop());
	return { live, ready, missing };
}
// Which live TikTok card an extension report belongs to. With one live account an unnamed
// extension is that account; with several, it must say its account (popup field), or be the
// only one left that no named extension covers.
function tiktokConnFor(acc) {
	const live = Object.values(conns).filter(c => c.platform === "tiktok" && c.state === "live");
	if (acc) return live.find(c => normAcc(c.target || c.label) === acc) || null;
	if (live.length === 1) return live[0];
	const fresh = a => Date.now() - (tiktokExtByAccount[a] || 0) < 90000;
	const left = live.filter(c => !fresh(normAcc(c.target || c.label)));
	return left.length === 1 ? left[0] : null;
}
const tiktokExtActive = () => Date.now() - tiktokExtSeen < 90000; // last product pinned from the dashboard (TikTok host must pin the same one)
const sessions = {}; // conn id -> session
const endTimers = {}; // conn id -> pending "live ended" timer
const reportDueAt = {}; // conn id -> when that timer writes the report (shown in Laporan)
const END_GRACE_MS = 5 * 60000;
const pad2 = n => String(n).padStart(2, "0");

function openSession(id) {
	if (sessions[id]) return sessions[id];
	const c = conns[id];
	const now = Date.now();
	const d = new Date(now);
	const sid = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}-${id}`;
	const s = { sid, conn: id, platform: c.platform, label: c.label, target: c.target, startedAt: now, endedAt: null, viewersPeak: 0, messages: [], file: path.join(SESSION_DIR, sid + ".jsonl") };
	fs.mkdirSync(SESSION_DIR, { recursive: true });
	fs.writeFileSync(s.file, JSON.stringify({ type: "meta", sid, conn: id, platform: s.platform, label: s.label, target: s.target, startedAt: now }) + "\n");
	sessions[id] = s;
	return s;
}

function logLine(s, obj) {
	try { fs.appendFileSync(s.file, JSON.stringify(obj) + "\n"); } catch {}
}

function slug(text) {
	return String(text || "").toLowerCase().replace(/^@/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "live";
}

function writeReport(list, reason) {
	fs.mkdirSync(REPORT_DIR, { recursive: true });
	const first = Math.min(...list.map(s => s.startedAt));
	const d = new Date(first);
	const plats = [...new Set(list.map(s => s.platform))];
	const who = list.length === 1 ? `${list[0].platform}_${slug(list[0].label)}` : plats.length === 1 ? `${plats[0]}_semua-akun` : "gabungan";
	let name = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}_${who}`;
	let file = name + ".html", n = 2;
	while (fs.existsSync(path.join(REPORT_DIR, file))) file = `${name}_${n++}.html`;
	fs.writeFileSync(path.join(REPORT_DIR, file), buildReport(list, { reason, products: knownProducts() }));
	const info = { file, url: "/reports/" + encodeURIComponent(file), label: list.map(s => s.label).join(", "), comments: list.reduce((a, s) => a + s.messages.filter(m => !m.event).length, 0), at: Date.now(), reason: reason || "" };
	broadcast("report", info);
	console.log("  Laporan dibuat: reports/" + file);
	return info;
}

function closeSession(id, reason) {
	const s = sessions[id];
	if (!s) return null;
	delete sessions[id];
	s.endedAt = Date.now();
	logLine(s, { type: "end", at: s.endedAt });
	const done = path.join(SESSION_DIR, "done");
	fs.mkdirSync(done, { recursive: true });
	try { fs.renameSync(s.file, path.join(done, path.basename(s.file))); } catch {}
	// Skip empty sessions (e.g. connected for a few seconds, nothing happened)
	if (!s.messages.length && s.endedAt - s.startedAt < 120000) return null;
	const info = writeReport([s], reason);
	if (!reason) liveEndedSummary(s, info);
	return info;
}

// Short wrap-up to the team group when a live ends by itself.
function liveEndedSummary(s, info) {
	if (!telegramReady()) return;
	const comments = s.messages.filter(m => !m.event && m.text);
	const mins = Math.round((s.endedAt - s.startedAt) / 60000);
	const plat = { tiktok: "TikTok", facebook: "Facebook", shopee: "Shopee" }[s.platform] || s.platform;
	const top = productMentions(comments, knownProducts()).slice(0, 3);
	let text = `🏁 <b>Live selesai: ${escTg(plat)} ${escTg(s.label)}</b>\n${mins >= 60 ? Math.floor(mins / 60) + " jam " : ""}${mins % 60} menit · ${comments.length} komentar${s.viewersPeak ? ` · puncak ${s.viewersPeak} penonton` : ""}`;
	if (top.length) text += `\n\nProduk paling ditanya:\n${top.map(p => `• #${escTg(p.no)} ${escTg(String(p.name).slice(0, 60))} (${p.count}×)`).join("\n")}`;
	text += `\n\n<a href="${PUBLIC_URL}${info.url}">Buka laporan lengkap</a>`;
	notify(text);
}

function loadSessionFile(file) {
	const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
	let s = null;
	for (const line of lines) {
		let o; try { o = JSON.parse(line); } catch { continue; }
		if (o.type === "meta") s = { ...o, endedAt: null, viewersPeak: 0, messages: [], file };
		else if (!s) continue;
		else if (o.type === "msg") s.messages.push(o.m);
		else if (o.type === "v") s.viewersPeak = Math.max(s.viewersPeak, o.v || 0);
		else if (o.type === "end") s.endedAt = o.at;
		else if (o.type === "m") { s.metrics = o.m; s.metricsAt = o.at; }
	}
	return s;
}

// Sessions left over from a previous run: continue them if the same account
// is being resumed shortly after, otherwise write their report now.
function recoverSessions(resumeIds) {
	let files = [];
	try { files = fs.readdirSync(SESSION_DIR).filter(f => f.endsWith(".jsonl")).map(f => path.join(SESSION_DIR, f)); } catch { return; }
	for (const file of files) {
		const s = loadSessionFile(file);
		if (!s) continue;
		const lastAt = Math.max(s.startedAt, ...s.messages.map(m => m.at), fs.statSync(file).mtimeMs);
		if (!s.endedAt && resumeIds.includes(s.conn) && conns[s.conn] && !sessions[s.conn] && Date.now() - lastAt < 15 * 60000) {
			sessions[s.conn] = s;
			history.push(...s.messages.slice(-200));
			continue;
		}
		s.endedAt = s.endedAt || lastAt;
		const done = path.join(SESSION_DIR, "done");
		fs.mkdirSync(done, { recursive: true });
		try { fs.renameSync(file, path.join(done, path.basename(file))); } catch {}
		if (s.messages.length) writeReport([s], "Dashboard sempat ditutup sebelum live selesai — laporan dibuat dari catatan yang tersimpan sampai jam " + new Date(lastAt).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }) + ".");
	}
	history.sort((a, b) => a.at - b.at);
	if (history.length > 500) history.splice(0, history.length - 500);
}

function emitFrom(id) {
	return function emit(msg) {
		const c = conns[id];
		if (!c) return;
		const m = {
			source: id,
			account: c.label,
			platform: msg.platform,
			id: msg.id,
			name: String(msg.name || "").slice(0, 80),
			text: String(msg.text || "").slice(0, 1000),
			avatar: /^https:\/\//.test(msg.avatar || "") ? msg.avatar : "",
			gift: msg.gift ? String(msg.gift).slice(0, 80) : "",
			event: msg.event || "",
			product: msg.product ? { id: String(msg.product.id || "").slice(0, 40), title: String(msg.product.title || "").slice(0, 200), price: String(msg.product.price || "").slice(0, 40) } : undefined,
			at: msg.at && msg.at > 0 ? msg.at : Date.now()
		};
		if (!m.text && !m.gift && !m.event) return;
		const sess = openSession(id);
		// Same comment re-sent after a reconnect/restart: record it only once.
		if (m.id) {
			sess.ids = sess.ids || new Set(sess.messages.map(x => x.id).filter(Boolean));
			if (sess.ids.has(m.id)) return;
			sess.ids.add(m.id);
		}
		sess.messages.push(m);
		logLine(sess, { type: "msg", m });
		history.push(m);
		if (history.length > 500) history.shift();
		broadcast("message", m);
	};
}

const health = createHealthWatch({ publicUrl: PUBLIC_URL, getConns: () => conns, extSeen: () => tiktokExtSeen });

function setStatus(id, patch) {
	if (!conns[id]) return;
	const prevState = conns[id].state;
	Object.assign(conns[id], patch);
	if (patch.state && patch.state !== prevState) health.onStatus(conns[id]);
	if (patch.state === "live") {
		// Came back after a short drop: keep recording into the same session.
		if (endTimers[id]) { clearTimeout(endTimers[id]); delete endTimers[id]; }
		openSession(id);
	}
	// Shopee live numbers (GMV, orders, ...) go into the session so the report has them.
	const met = patch.preview?.metrics;
	if (met && sessions[id] && patch.preview.metricsAt && patch.preview.metricsAt !== sessions[id].metricsAt) {
		sessions[id].metrics = met; sessions[id].metricsAt = patch.preview.metricsAt;
		logLine(sessions[id], { type: "m", m: met, at: patch.preview.metricsAt });
	}
	if (patch.viewers != null && sessions[id] && patch.viewers > sessions[id].viewersPeak) {
		sessions[id].viewersPeak = patch.viewers;
		logLine(sessions[id], { type: "v", v: patch.viewers, at: Date.now() });
	}
	if (patch.state === "ended") {
		conns[id].preview = null;
		// Wait a few minutes before writing the report: TikTok sometimes reports
		// "ended"/offline during a short network drop and the live continues.
		if (sessions[id] && !endTimers[id]) {
			reportDueAt[id] = Date.now() + END_GRACE_MS;
			endTimers[id] = setTimeout(() => { delete endTimers[id]; closeSession(id, ""); }, END_GRACE_MS);
		}
	}
	broadcast("status", conns[id]);
}

function connect(id, target) {
	const c = conns[id];
	// Stop any running connection, but keep the session (comment log) open:
	// reconnecting the same account continues the same report.
	if (stops[id]) { try { stops[id](); } catch {} delete stops[id]; }
	if (sessions[id] && conns[id].target && String(target || "") !== conns[id].target) closeSession(id, "Akun diganti — laporan mencakup komentar sampai saat itu.");
	c.target = target || "";
	c.label = labelFor(c);
	// Shopee without a session is not a failure: the PC helper connects it once a live starts.
	if (c.platform === "shopee" && !c.target.trim()) {
		setStatus(id, { state: "waiting", message: "tersambung sendiri begitu live Shopee dimulai di PC live" });
		saveTargets();
		return;
	}
	try {
		stops[id] = STARTERS[c.platform](c.target, { emit: emitFrom(id), status: p => setStatus(id, p), allowHls: allowHlsUrl, conn: id });
	} catch (e) {
		setStatus(id, { state: "error", message: e.message });
	}
	saveTargets();
}

function disconnect(id, save = true) {
	if (stops[id]) { try { stops[id](); } catch {} delete stops[id]; }
	const liveHadEnded = !!endTimers[id];
	if (liveHadEnded) { clearTimeout(endTimers[id]); delete endTimers[id]; }
	closeSession(id, liveHadEnded ? "" : "Koneksi diputus dari dashboard — laporan mencakup komentar sampai saat itu.");
	setStatus(id, { state: "off", message: "", viewers: null, preview: null });
	if (save) saveTargets();
}

// Facebook watches the Page all the time once a token is saved: no target, no clicks.
// A Shopee live session found somewhere (PC helper, clipboard, Live Studio files): connect the Shopee card.
// A running live is only replaced when the source knows the live changed (helper/files), never by a copied link.
const shopeeLink = sid => `https://live.shopee.co.id/share?from=live&session=${sid}`;
async function offerShopeeSession(raw, source) {
	const sid = parseSession(await resolveSessionTarget(String(raw || "").slice(0, 300)).catch(() => ""));
	if (!sid) return { error: "session tidak valid" };
	const c = Object.values(conns).find(x => x.platform === "shopee");
	if (!c) return { error: "kartu Shopee tidak ada" };
	const cur = parseSession(c.target);
	if (cur === sid && stops[c.id] && c.state !== "ended") return { ok: true, session: sid, switched: false };
	// The PC helper reads Shopee's files and can pick up an old session or a number that isn't
	// a session of this shop: only switch to a session that belongs to us and is still live.
	if (cur !== sid) {
		const chk = await sessionCheck(sid);
		if (chk.error) { console.log(`  [shopee] sesi ${sid} dari ${source} ditolak: ${chk.error.slice(0, 120)}`); return { error: "sesi bukan milik akun Shopee ini / tidak terbaca", session: sid }; }
		if (chk.ended) { console.log(`  [shopee] sesi ${sid} dari ${source} diabaikan: sudah selesai`); return { error: "sesi sudah selesai", session: sid }; }
	}
	if (source === "clipboard" && cur && cur !== sid && ["live", "connecting"].includes(c.state)) {
		broadcast("shopee-offer", { id: c.id, session: sid, target: shopeeLink(sid) });
		return { ok: true, session: sid, switched: false, asked: true };
	}
	connect(c.id, shopeeLink(sid));
	const from = { clipboard: "link yang di-copy", files: "Shopee Live Studio", helper: "PC live" }[source] || source;
	broadcast("notice", { text: `🔗 Sesi live Shopee ${sid} terdeteksi dari ${from} — tersambung otomatis.` });
	return { ok: true, session: sid, switched: true };
}

// When the dashboard runs on the live computer itself (Mac/Windows), watch it directly.
const LOCAL_WATCH = process.env.SHOPEE_WATCH !== "0" && ["darwin", "win32"].includes(process.platform);
if (LOCAL_WATCH) watchShopee(r => offerShopeeSession(r.session || r.link, r.file === "clipboard" ? "clipboard" : "files")
	.then(x => console.log(`  [shopee-watch] ${r.file}: ${x.session || ""} ${x.error || (x.switched ? "tersambung" : x.asked ? "ditanyakan dulu" : "sudah tersambung")}`)));

// Every Facebook card with a saved Page watches that Page by itself.
function autoConnectFacebook() {
	for (const c of Object.values(conns)) {
		if (c.platform !== "facebook" || stops[c.id] || !facebookStatus(c.id).authorized) continue;
		connect(c.id, "");
	}
}

function removeConn(id) {
	const c = conns[id];
	if (!c) return;
	disconnect(id, false);
	// keep at least one card per platform
	if (Object.values(conns).filter(x => x.platform === c.platform).length > 1) {
		if (c.platform === "facebook") forgetFacebook(id);
		delete conns[id];
		broadcast("removed", { id });
	}
	saveTargets();
}

// ---------- http ----------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".zip": "application/zip" };

function readBody(req, limit = 1e5) {
	return new Promise((resolve, reject) => {
		let data = "";
		req.on("data", c => { data += c; if (data.length > limit) { reject(new Error("too large")); req.destroy(); } });
		req.on("end", () => { try { resolve(JSON.parse(data || "{}")); } catch (e) { reject(e); } });
	});
}

function readRaw(req) {
	return new Promise((resolve, reject) => {
		let data = "";
		req.on("data", c => { data += c; if (data.length > 1e4) req.destroy(); });
		req.on("end", () => resolve(data));
		req.on("error", reject);
	});
}
const redirect = (res, to, headers = {}) => { res.writeHead(302, { Location: to, ...headers }); res.end(); };

function json(res, code, obj) {
	res.writeHead(code, { "Content-Type": "application/json" });
	res.end(JSON.stringify(obj));
}

// ---------- TikTok live preview ----------
// TikTok's video CDN doesn't allow playback from other websites, so the
// dashboard plays the stream through this small local relay. Only hosts that
// came from a TikTok room (or from its playlists) are relayed.
const hlsHosts = new Set();
function allowHlsUrl(u) { try { hlsHosts.add(new URL(u).host); } catch {} }

async function proxyHls(target, res) {
	let u;
	try { u = new URL(target); } catch { res.writeHead(400); return res.end(); }
	if (!/^https?:$/.test(u.protocol) || !hlsHosts.has(u.host)) { res.writeHead(403); return res.end(); }
	try {
		const ac = new AbortController();
		res.on("close", () => ac.abort());
		const r = await fetch(u, { signal: ac.signal, headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", Referer: "https://www.tiktok.com/" } });
		const type = r.headers.get("content-type") || "";
		if (/mpegurl/i.test(type) || /\.m3u8($|\?)/i.test(u.pathname)) {
			const text = await r.text();
			const wrap = x => { const abs = new URL(x, r.url || u).toString(); allowHlsUrl(abs); return "/hls?u=" + encodeURIComponent(abs); };
			const out = text.split("\n").map(line => {
				const t = line.trim();
				if (!t) return line;
				if (t.startsWith("#")) return line.replace(/URI="([^"]+)"/g, (_, x) => `URI="${wrap(x)}"`);
				return wrap(t);
			}).join("\n");
			res.writeHead(r.status, { "Content-Type": "application/vnd.apple.mpegurl", "Cache-Control": "no-store" });
			return res.end(out);
		}
		res.writeHead(r.status, { "Content-Type": type || "video/mp2t", "Cache-Control": "no-store" });
		if (!r.body) return res.end();
		Readable.fromWeb(r.body).on("error", () => res.end()).pipe(res);
	} catch {
		if (!res.headersSent) res.writeHead(502);
		res.end();
	}
}

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, "http://localhost");
	const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();

	// ---------- login (only when DASHBOARD_PASSWORD is set) ----------
	if (url.pathname === "/login") {
		if (!auth.authEnabled()) return redirect(res, "/");
		if (req.method === "POST") {
			if (auth.tooManyTries(ip)) { res.writeHead(429, { "Content-Type": "text/html; charset=utf-8" }); return res.end(auth.loginPage("Terlalu banyak percobaan. Coba lagi 10 menit lagi.")); }
			const pw = new URLSearchParams(await readRaw(req).catch(() => "")).get("password");
			if (auth.checkPassword(pw)) return redirect(res, "/", { "Set-Cookie": auth.loginCookie(PUBLIC_URL.startsWith("https://")) });
			auth.noteFail(ip);
			res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
			return res.end(auth.loginPage("Password salah."));
		}
		res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
		return res.end(auth.loginPage());
	}
	if (url.pathname === "/logout") return redirect(res, "/login", { "Set-Cookie": auth.logoutCookie() });

	// The helper script for the live PC (no secrets inside: the key is passed when running it).
	if (req.method === "GET" && ["/shopee-helper.ps1", "/tiktok-studio-scan.ps1"].includes(url.pathname)) {
		res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
		return res.end(fs.readFileSync(path.resolve("deploy" + url.pathname)));
	}

	// ---------- Shopee video preview: the helper on the live PC sends a JPEG of the
	// Shopee Live Studio window every ~1.5 s (Shopee's API gives no playable stream).
	if (req.method === "POST" && url.pathname === "/api/shopee/frame") {
		const key = (process.env.INGEST_KEY || "").trim();
		if (!key || String(req.headers["x-ingest-key"] || "") !== key) return json(res, 401, { error: "kunci salah" });
		const chunks = []; let size = 0, tooBig = false;
		req.on("data", c => { size += c.length; if (size > 900000) { tooBig = true; req.destroy(); } else chunks.push(c); });
		req.on("end", () => {
			if (tooBig) return;
			const buf = Buffer.concat(chunks);
			if (buf.length < 500 || buf[0] !== 0xff || buf[1] !== 0xd8) return json(res, 400, { error: "bukan JPEG" });
			shopeeFrame = { buf, at: Date.now() };
			broadcast("shopee-frame", { at: shopeeFrame.at });
			json(res, 200, { ok: true });
		});
		return;
	}

	// ---------- TikTok pin extension (Chrome on the live PC), key = INGEST_KEY ----------
	if (req.method === "POST" && url.pathname === "/api/tiktok/products") {
		const key = (process.env.INGEST_KEY || "").trim();
		if (!key || String(req.headers["x-ingest-key"] || "") !== key) return json(res, 401, { error: "kunci salah" });
		let body;
		try { body = await readBody(req); } catch { return json(res, 400, { error: "request tidak valid" }); }
		const n = saveTiktokProducts(body.titles, normAcc(body.account), !!body.full);
		broadcast("tiktok-products", { count: n });
		return json(res, 200, { ok: true, count: n });
	}
	// The extension reads LIVE Manager: which product is pinned right now (what viewers see) + cart size.
	if (req.method === "POST" && url.pathname === "/api/tiktok/pinned") {
		const key = (process.env.INGEST_KEY || "").trim();
		if (!key || String(req.headers["x-ingest-key"] || "") !== key) return json(res, 401, { error: "kunci salah" });
		let body;
		try { body = await readBody(req); } catch { return json(res, 400, { error: "request tidak valid" }); }
		const s = v => String(v ?? "").slice(0, 300);
		const it = body.item && body.item.title ? { id: "lm:" + s(body.item.title), title: s(body.item.title), price: s(body.item.price), original: s(body.item.original), promo: s(body.item.promo).slice(0, 40), no: s(body.item.no).slice(0, 4), image: /^https:\/\//.test(body.item.image || "") ? s(body.item.image) : "", at: Date.now(), source: "manager" } : null;
		const count = Number(body.count) || null;
		// LIVE Manager analytics: "Rp1,49 jt", "1.234", "2,33%" -> numbers (GMV, sold, clicks...)
		const num = v => {
			let t = String(v ?? "").trim().toLowerCase().replace(/^rp\s?/, "");
			const mm = t.match(/^([\d.,]+)\s*(jt|rb|m|k|b)?$/); if (!mm) return null;
			const mult = { jt: 1e6, m: 1e6, rb: 1e3, k: 1e3, b: 1e9 }[mm[2]] || 1;
			let n = mm[1];
			if (mult > 1) n = n.replace(/,/g, ".");
			else n = n.replace(/[.,](?=\d{3}(\D|$))/g, "").replace(",", ".");
			const x = Number(n) * mult; return isFinite(x) ? Math.round(x) : null;
		};
		const st = body.stats && typeof body.stats === "object" ? body.stats : null;
		const ttm = st ? { gmv: num(st.gmv), sold: num(st.sold), clicks: num(st.clicks), ccu: num(st.viewers), ctr: s(st.ctr).slice(0, 12), avgWatch: s(st.avgWatch).slice(0, 12), source: "tiktok" } : null;
		const acc = normAcc(body.account);
		tiktokExtByAccount[acc] = Date.now();
		for (const c of [tiktokConnFor(acc)].filter(Boolean)) {
			const id = c.id;
			const samePin = (c.pinned?.title || "") === (it?.title || "");
			const patch = {};
			if (!samePin) patch.pinned = it ? it : null;
			else if (it && c.pinned && !c.pinned.image && it.image) patch.pinned = { ...c.pinned, ...it, at: c.pinned.at };
			if (count && count !== c.cartCount) patch.cartCount = count;
			if (ttm && (ttm.gmv != null || ttm.sold != null)) {
				patch.ttMetrics = ttm; patch.ttMetricsAt = Date.now();
				if (sessions[id]) { sessions[id].metrics = ttm; sessions[id].metricsAt = Date.now(); logLine(sessions[id], { type: "m", m: ttm, at: Date.now() }); }
			}
			if (Object.keys(patch).length) setStatus(id, patch);
		}
		return json(res, 200, { ok: true });
	}
	if (url.pathname === "/api/tiktok/pin-next" || url.pathname === "/api/tiktok/pin-result") {
		const key = (process.env.INGEST_KEY || "").trim();
		if (!key || String(req.headers["x-ingest-key"] || "") !== key) return json(res, 401, { error: "kunci salah" });
		// ?check=1: the extension popup testing the key; doesn't count as "pin page open".
		if (url.searchParams.get("check")) return json(res, 200, { ok: true, pinPageSeen: tiktokExtSeen ? Date.now() - tiktokExtSeen : null });
		tiktokExtSeen = Date.now();
		const extAcc = normAcc(url.searchParams.get("account"));
		if (req.method === "GET") tiktokExtByAccount[extAcc] = Date.now();
		if (req.method === "GET") return json(res, 200, { cmd: tiktokPinCmd && Date.now() - tiktokPinCmd.at < 60000 ? tiktokPinCmd : null });
		let body;
		try { body = await readBody(req); } catch { return json(res, 400, { error: "request tidak valid" }); }
		const name = String(body.name || "").slice(0, 200), matched = String(body.matched || "").slice(0, 200);
		const who = normAcc(body.account) || "TikTok";
		broadcast("notice", { text: body.ok ? `✅ ${who}: “${matched || name}” ${body.already ? "sudah ter-pin" : "di-pin otomatis"}.` : `⚠️ ${who}: gagal pin “${name}” — ${String(body.error || "tidak diketahui").slice(0, 220)}. Pin manual di TikTok.` });
		if (!body.ok && expectedPin && tiktokPinCmd && body.id === tiktokPinCmd.id) {
			expectedPin.tiktokFailed = { ...expectedPin.tiktokFailed, [normAcc(body.account)]: String(body.error || "tidak diketahui").slice(0, 220) };
			broadcast("pin", { expected: expectedPin });
		}
		console.log(`  [tiktok-pin] ${who}: ${body.ok ? "OK " + matched : "GAGAL " + String(body.error || "").slice(0, 160)}`);
		return json(res, 200, { ok: true });
	}

	// ---------- Shopee session from the live PC (Shopee Live Studio helper) ----------
	// POST {"session": "233596544"} with header X-Ingest-Key: <INGEST_KEY>
	if (req.method === "POST" && url.pathname === "/api/shopee/session") {
		const key = (process.env.INGEST_KEY || "").trim();
		if (!key || String(req.headers["x-ingest-key"] || "") !== key) return json(res, 401, { error: "kunci salah" });
		let body;
		try { body = await readBody(req); } catch { return json(res, 400, { error: "request tidak valid" }); }
		if (Array.isArray(body.sessions)) {
			// Candidates from Shopee Live Studio files: connect to the first one that is ours and live.
			const c = Object.values(conns).find(x => x.platform === "shopee");
			const cur = c ? parseSession(c.target) : "";
			const list = [...new Set(body.sessions.map(x => String(x).replace(/\D/g, "")).filter(x => x.length >= 6))].slice(0, 15);
			if (cur && list.includes(cur) && c.state !== "ended" && stops[c.id]) return json(res, 200, { ok: true, session: cur, switched: false });
			for (const sid of list) {
				if (sid === cur) continue;
				const r = await offerShopeeSession(sid, "helper");
				if (!r.error) return json(res, 200, r);
			}
			return json(res, 404, { error: "tidak ada sesi live Shopee milik toko ini di antara " + list.length + " nomor" });
		}
		const r = await offerShopeeSession(body.session || body.link, "helper");
		return json(res, r.error ? 400 : 200, r);
	}

	// The laptop running the dashboard never needs the password; other devices (Wi-Fi, internet) do.
	const fromThisComputer = !req.headers["x-forwarded-for"] && /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress || "");
	if (!fromThisComputer && !auth.authEnabled() && !LOOPBACK_HOST) {
		res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
		return res.end("Dashboard dibuka dari perangkat lain tapi DASHBOARD_PASSWORD belum diisi di .env.");
	}
	if (!fromThisComputer && !auth.isLoggedIn(req)) {
		if (url.pathname.startsWith("/api/") || url.pathname === "/events" || url.pathname === "/hls") return json(res, 401, { error: "Belum login" });
		return redirect(res, "/login");
	}
	// For the "Alat PC live" panel (logged-in team only): the address and key the live PC tools need.
	if (req.method === "GET" && url.pathname === "/api/pc-setup") return json(res, 200, { dashboard: PUBLIC_URL, key: (process.env.INGEST_KEY || "").trim() });
	if (req.method === "GET" && url.pathname === "/api/auth") return json(res, 200, { enabled: auth.authEnabled() && !fromThisComputer, shopeeWatch: LOCAL_WATCH && fromThisComputer });

	// ---------- login callbacks (one click, no copy-paste when PUBLIC_URL is the real domain) ----------
	if (req.method === "GET" && url.pathname === "/api/tiktokshop/callback") {
		try { const r = await tts.exchangeCode(url.toString()); return redirect(res, "/?tts=" + encodeURIComponent(r.seller || "ok")); }
		catch (e) { return redirect(res, "/?ttserr=" + encodeURIComponent(String(e.message).slice(0, 200))); }
	}
	// ---------- Shopee product catalogue (2nd app, shop authorization) ----------
	if (req.method === "GET" && url.pathname === "/api/shopee/shop-auth") {
		try { return redirect(res, shopeeShop.authUrl(PUBLIC_URL + "/api/shopee/shop-callback")); }
		catch (e) { return json(res, 400, { error: e.message }); }
	}
	if (req.method === "GET" && url.pathname === "/api/shopee/shop-callback") {
		try { const r = await shopeeShop.exchangeCode(url.searchParams.get("code"), url.searchParams.get("shop_id")); return redirect(res, "/studio.html?shopeeShop=" + r.shop_id); }
		catch (e) { return redirect(res, "/studio.html?shopeeShopErr=" + encodeURIComponent(String(e.message).slice(0, 200))); }
	}
	if (req.method === "GET" && url.pathname === "/api/shopee/catalog") {
		if (!shopeeShop.isConfigured()) return json(res, 400, { error: "SHOPEE_SHOP_PARTNER_ID / KEY belum diisi" });
		try {
			const items = await shopeeShop.catalog(!!url.searchParams.get("refresh"));
			const words = String(url.searchParams.get("q") || "").toLowerCase().split(/\s+/).filter(Boolean);
			const hit = x => { const t = (x.name + " " + x.sku + " " + x.models.join(" ")).toLowerCase(); return words.every(w => t.includes(w)); };
			const shop = shopeeShop.shopId();
			const list = (words.length ? items.filter(hit) : items).map(x => ({ ...x, link: `https://shopee.co.id/product/${shop}/${x.id}` }));
			return json(res, 200, { shop_id: shop, total: items.length, count: list.length, items: list.slice(0, 500) });
		} catch (e) { return json(res, 500, { error: e.message }); }
	}

	if (req.method === "GET" && url.pathname === "/api/shopee/callback") {
		try { await shopeeExchange(url.toString()); return redirect(res, "/?shp=ok"); }
		catch (e) { return redirect(res, "/?shperr=" + encodeURIComponent(String(e.message).slice(0, 200))); }
	}

	if (url.pathname === "/events") {
		res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
		res.write(`event: init\ndata: ${JSON.stringify({ connections: Object.values(conns), history })}\n\n`);
		clients.add(res);
		const ping = setInterval(() => res.write(": ping\n\n"), 20000);
		req.on("close", () => { clearInterval(ping); clients.delete(res); });
		return;
	}

	if (req.method === "POST" && url.pathname === "/api/product-map/import") {
		let body;
		try { body = await readBody(req, 20e6); } catch { return json(res, 400, { error: "data terlalu besar / tidak valid" }); }
		try { return json(res, 200, { ok: true, ...importBySku(body.shopee, body.tiktok) }); }
		catch (e) { return json(res, 400, { error: e.message }); }
	}
	// Shopee SKU ↔ TikTok product pairs (for the TikTok pin extension).
	if (url.pathname === "/api/product-map") {
		if (req.method === "POST") {
			let body;
			try { body = await readBody(req); } catch { return json(res, 400, { error: "request tidak valid" }); }
			if (!body.item_id) return json(res, 400, { error: "item_id kosong" });
			setPair(body.item_id, body.tiktok === undefined ? null : body.tiktok);
		}
		const shopee = knownProducts().filter(x => x.id != null);
		const tt = tiktokProducts();
		return json(res, 200, { shopee, tiktok: tt.titles, tiktokAt: tt.at, tiktokAccounts: Object.fromEntries(Object.entries(tt.accounts || {}).map(([k, v]) => [k || "(akun belum diisi)", { titles: v.titles, at: v.at }])), pairs: pairAll(shopee, tt.titles) });
	}

	if (req.method === "GET" && url.pathname === "/api/shopee/frame.jpg") {
		if (!shopeeFrame || Date.now() - shopeeFrame.at > 30000) { res.writeHead(404, { "Cache-Control": "no-store" }); return res.end(); }
		res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "no-store", "X-Frame-At": String(shopeeFrame.at) });
		return res.end(shopeeFrame.buf);
	}

	if (req.method === "GET" && url.pathname === "/api/reports") {
		let list = [];
		try {
			list = fs.readdirSync(REPORT_DIR).filter(f => f.endsWith(".html"))
				.map(f => ({ file: f, url: "/reports/" + encodeURIComponent(f), at: fs.statSync(path.join(REPORT_DIR, f)).mtimeMs }))
				.sort((a, b) => b.at - a.at).slice(0, 100);
		} catch {}
		const open = Object.values(sessions).map(s => ({ conn: s.conn, platform: s.platform, label: s.label, startedAt: s.startedAt, comments: s.messages.filter(m => !m.event).length, reportAt: endTimers[s.conn] ? reportDueAt[s.conn] : null }));
		return json(res, 200, { reports: list, open });
	}

	// ---------- live cart products (Shopee list = same order on every platform) ----------
	if (url.pathname === "/api/products" || url.pathname === "/api/products/pin" || url.pathname === "/api/products/unpin") {
		const shp = Object.values(conns).find(c => c.platform === "shopee");
		const sessionId = shp && parseSession(shp.target);
		if (!sessionId) return json(res, 400, { error: "Shopee belum tersambung. Mulai live di Shopee Live Studio, atau sambungkan manual lewat Koneksi. Daftar produk diambil dari keranjang live Shopee." });
		try {
			if (req.method === "POST") {
				const body = await readBody(req);
				if (url.pathname.endsWith("/unpin")) { await unpinItem(sessionId); expectedPin = null; }
				else {
					const it = (productCache.items || []).find(x => String(x.id) === String(body.item_id));
					if (!it) return json(res, 400, { error: "Produk tidak ada di keranjang live ini" });
					// Shopee sometimes refuses API pins mid-live (error 7905001 ErrorMsgShowItem). Don't let that block TikTok/Facebook.
					var shopeeErr = null;
					try { await pinItem(sessionId, it.id, it.shopId); }
					catch (e) {
						// Shopee sometimes applies the pin but still answers 7905001 — check what is actually shown.
						const shownNow = await new Promise(r => setTimeout(r, 800)).then(() => getShownItem(sessionId)).catch(() => null);
						if (shownNow && String(shownNow.id) === String(it.id)) { console.log(`  [shopee-pin] #${it.no} OK (Shopee balas ${e.message.slice(0, 40)}, tapi produk tampil)`); }
						else { shopeeErr = /7905001|ErrorMsgShowItem|internal/i.test(e.message) ? "Shopee menolak pin dari dashboard — pin manual di Shopee Live Studio" : "Shopee: " + e.message; console.log(`  [shopee-pin] #${it.no} GAGAL ${e.message}`); } }
					expectedPin = shopeeErr ? null : { id: it.id, no: it.no, name: it.name, at: Date.now() };
					if (!expectedPin) expectedPin = { id: it.id, no: it.no, name: it.name, at: Date.now(), shopeeFailed: true };
					const tt = tiktokTargetFor(it, knownProducts());
					var ttSkip = !!tt.skip;
					var ttUnpaired = !!tt.unpaired;
					tiktokPinCmd = tt.target || tt.targetId ? { id: Date.now(), no: it.no, name: it.name, target: tt.target || "", targets: tt.targets || [], targetId: tt.targetId || "", at: Date.now() } : null;
					if (tt.target) expectedPin.tiktok = tt.target;
					// What the TikTok side of this pin needs, so every open dashboard can say it plainly.
					expectedPin.tiktokNames = tt.targets || [];
					expectedPin.tiktokState = ttUnpaired ? "unpaired" : ttSkip ? "skip" : "sent";
					// Facebook: the Page comments the product on its live (no product pin exists there).
					var fb = null;
					if (process.env.FB_PIN_COMMENT !== "0" && facebookLiveId()) {
						fb = await commentOnLive(fbPinText(it)).then(() => ({ ok: true }), e => ({ error: e.message }));
						console.log(`  [facebook-pin] #${it.no}: ${fb.ok ? "Page komentar link produk" : "GAGAL " + fb.error}`);
					} else fb = { offline: true };
				}
				shownCache.at = 0;
				broadcast("pin", { expected: expectedPin, tiktok: tiktokPinCmd });
				return json(res, 200, { ok: true, shopeeError: typeof shopeeErr !== "undefined" ? shopeeErr : null, expected: expectedPin, fb, tiktokExt: tiktokExtActive(), tiktokCover: tiktokPinCoverage(), tiktokSkip: !!ttSkip, tiktokUnpaired: !!ttUnpaired });
			}
			if (productCache.session !== sessionId || Date.now() - productCache.at > 60000 || url.searchParams.get("refresh")) {
				productCache = { session: sessionId, at: Date.now(), items: await getLiveItems(sessionId) };
				saveProducts(productCache.items);
			}
			if (Date.now() - shownCache.at > 4000) shownCache = { at: Date.now(), item: await getShownItem(sessionId).catch(() => null) };
			return json(res, 200, { sessionId, items: productCache.items, shown: shownCache.item, expected: expectedPin, tiktokCover: tiktokPinCoverage() });
		} catch (e) {
			return json(res, 400, { error: "Shopee: " + e.message });
		}
	}

	// Which Facebook card a request is for (each card = one Page).
	const fbConn = v => { const k = String(v || "facebook"); return conns[k]?.platform === "facebook" ? k : "facebook"; };
	if (req.method === "GET" && url.pathname === "/api/facebook/status") return json(res, 200, facebookStatus(fbConn(url.searchParams.get("conn"))));
	// One-click Facebook login → long-lived Page token → watch the Page for lives automatically.
	const fbRedirect = `${PUBLIC_URL}/api/facebook/callback`;
	const fbDone = (r, conn, extra = "") => {
		if (r.choose) {
			const list = r.choose.map(p => `<a class="b" href="/api/facebook/pick?conn=${encodeURIComponent(conn)}&id=${encodeURIComponent(p.id)}">${p.name.replace(/[<>&"]/g, "")}</a>`).join("");
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			return res.end(`<!doctype html><meta charset=utf-8><meta name="viewport" content="width=device-width, initial-scale=1"><body style="font:15px 'Helvetica Neue',Helvetica,Arial,sans-serif;background:#0e0f11;color:#eee;padding:40px"><h2>Pilih Page yang dipakai live</h2>`
				+ `<style>.b{display:block;margin:8px 0;padding:12px 16px;background:#22262b;border-radius:10px;color:#fff;text-decoration:none;max-width:420px}.b:hover{background:#2c3138}input{width:100%;max-width:420px;box-sizing:border-box;padding:11px 14px;border-radius:10px;border:1px solid #333;background:#16181b;color:#eee;font:inherit;margin-bottom:6px}p{color:#9a978f;max-width:520px}</style>`
				+ `<input id=q placeholder="Cari nama Page… (mis. paradise)" autofocus><p>${r.choose.length} Page. Page tidak ada di daftar? Login ulang dan di jendela Facebook klik <b>Edit akses / Pilih Page</b>, lalu centang Page itu.</p><div id=l>${list}</div>`
				+ `<script>q.oninput=()=>{const v=q.value.toLowerCase();for(const a of l.children)a.style.display=a.textContent.toLowerCase().includes(v)?"":"none"}</script></body>`);
		}
		if (conns[conn]) { conns[conn].label = labelFor(conns[conn]); broadcast("status", conns[conn]); }
		autoConnectFacebook();
		res.writeHead(302, { Location: "/?fb=" + encodeURIComponent(r.page || "ok") + extra });
		res.end();
	};
	const fbFail = e => { res.writeHead(302, { Location: "/?fberr=" + encodeURIComponent(String(e.message || e).slice(0, 200)) }); res.end(); };
	if (req.method === "GET" && url.pathname === "/api/facebook/login") {
		try { res.writeHead(302, { Location: fbLoginUrl(fbRedirect, fbConn(url.searchParams.get("conn"))) }); return res.end(); } catch (e) { return fbFail(e); }
	}
	if (req.method === "GET" && url.pathname === "/api/facebook/callback") {
		if (!url.searchParams.get("code")) return fbFail(new Error(url.searchParams.get("error_description") || "Login Facebook dibatalkan"));
		const conn = fbConn(url.searchParams.get("state"));
		try { return fbDone(await exchangeFbCode(url.searchParams.get("code"), fbRedirect, conn), conn); } catch (e) { return fbFail(e); }
	}
	if (req.method === "GET" && url.pathname === "/api/facebook/pick") {
		const conn = fbConn(url.searchParams.get("conn"));
		try { return fbDone(await pickFbPage(url.searchParams.get("id") || "", conn), conn); } catch (e) { return fbFail(e); }
	}
	if (req.method === "POST" && url.pathname === "/api/facebook/token") {
		let body;
		try { body = await readBody(req); } catch { return json(res, 400, { error: "request tidak valid" }); }
		const conn = fbConn(body.conn);
		try {
			const r = await saveFacebookToken(String(body.token || "").slice(0, 1000), body.pageId, conn);
			if (r.ok) { conns[conn].label = labelFor(conns[conn]); broadcast("status", conns[conn]); autoConnectFacebook(); }
			return json(res, 200, r);
		}
		catch (e) { return json(res, 400, { error: "Facebook menolak token: " + e.message }); }
	}
	if (req.method === "GET" && url.pathname === "/api/tiktokshop/status") {
		return json(res, 200, { configured: tts.isConfigured(), authorized: tts.isAuthorized(), link: tts.authUrl(), seller: tts.sellerName() });
	}
	if (req.method === "POST" && url.pathname === "/api/tiktokshop/code") {
		let body;
		try { body = await readBody(req); } catch { return json(res, 400, { error: "request tidak valid" }); }
		try { return json(res, 200, { ok: true, ...(await tts.exchangeCode(String(body.url || "").slice(0, 3000))) }); }
		catch (e) { return json(res, 400, { error: e.message }); }
	}
	if (req.method === "GET" && url.pathname === "/api/shopee/status") {
		let link = "", error = "";
		try { link = shopeeAuthUrl(); } catch (e) { error = e.message; }
		return json(res, 200, { authorized: shopeeAuthorized(), link, error });
	}
	if (req.method === "POST" && url.pathname === "/api/shopee/code") {
		let body;
		try { body = await readBody(req); } catch { return json(res, 400, { error: "request tidak valid" }); }
		try { return json(res, 200, { ok: true, ...(await shopeeExchange(String(body.url || "").slice(0, 2000))) }); }
		catch (e) { return json(res, 400, { error: e.message }); }
	}

	if (url.pathname === "/hls") return proxyHls(url.searchParams.get("u") || "", res);

	if (req.method === "POST" && url.pathname.startsWith("/api/")) {
		let body;
		try { body = await readBody(req); } catch { return json(res, 400, { error: "request tidak valid" }); }
		const route = url.pathname.slice(5);
		if (route === "clear") { history.length = 0; return json(res, 200, { ok: true }); }
		if (route === "telegram/test") {
			const r = await notify("✅ Tes notifikasi dari Dashboard Live Chat MIJ. Kalau pesan ini masuk, notifikasi live sudah aktif.");
			return json(res, r.ok ? 200 : 400, r.ok ? { ok: true } : { error: r.error });
		}
		if (route === "report") {
			// Manual export while live is still running: snapshot, session stays open.
			// Pick: one account (id), several (ids), one platform (platform), or everything.
			const ids = body.id ? [body.id] : Array.isArray(body.ids) ? body.ids.map(String) : Object.keys(sessions);
			const list = ids.map(i => sessions[i]).filter(s => s && (!body.platform || s.platform === body.platform));
			if (!list.length) return json(res, 400, { error: "Belum ada live yang sedang tercatat. Laporan otomatis dibuat setiap live selesai — lihat daftar Laporan." });
			const info = writeReport(list, "Laporan sementara — diekspor manual saat live masih berjalan (" + new Date().toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }) + ").");
			return json(res, 200, { ok: true, ...info });
		}
		if (route === "add") {
			const platform = body.platform;
			if (!STARTERS[platform]) return json(res, 400, { error: "platform tidak dikenal" });
			if (Object.values(conns).filter(c => c.platform === platform).length >= MAX_PER_PLATFORM[platform]) {
				return json(res, 400, { error: "jumlah akun maksimal tercapai" });
			}
			const c = addConn(platform);
			saveTargets();
			broadcast("status", c);
			return json(res, 200, { ok: true, id: c.id });
		}
		const c = conns[body.id];
		if (!c) return json(res, 400, { error: "koneksi tidak dikenal" });
		if (route === "connect") {
			let target = String(body.target || "").slice(0, 300);
			if (c.platform === "shopee") target = await resolveSessionTarget(target);
			connect(c.id, target);
		}
		else if (route === "disconnect") disconnect(c.id);
		else if (route === "remove") removeConn(c.id);
		else return json(res, 404, { error: "tidak ada" });
		return json(res, 200, { ok: true });
	}

	// static files (dashboard, saved reports, hls.js player)
	let root = PUBLIC, rel = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
	if (rel.startsWith("/reports/")) { root = REPORT_DIR; rel = rel.slice(8); }
	else if (rel === "/vendor/hls.min.js") { root = path.resolve("node_modules/hls.js/dist"); rel = "/hls.min.js"; }
	else if (rel === "/vendor/mpegts.js") { root = path.resolve("node_modules/mpegts.js/dist"); rel = "/mpegts.js"; }
	const file = path.join(root, path.normalize(rel));
	if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
	fs.readFile(file, (err, buf) => {
		if (err) { res.writeHead(404); return res.end("Not found"); }
		res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
		res.end(buf);
	});
});

recoverSessions(resume);

// Closing the dashboard keeps the session files: if it is reopened within
// 15 minutes the same report continues, otherwise the report is written on
// the next start (see recoverSessions).
function shutdown() {
	process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGHUP", shutdown);

server.listen(PORT, HOST, () => {
	console.log(`\n  Dashboard Live Chat MIJ jalan di  ${PUBLIC_URL}  (listen ${HOST}:${PORT}${auth.authEnabled() ? ", pakai password" : ""})\n  Laporan live tersimpan di folder: ${REPORT_DIR}\n  (tekan Ctrl+C untuk berhenti)\n`);
	// Reconnect accounts that were connected before the last restart
	// stagger reconnects so two TikTok accounts don't hit the sign-server limit at the same moment
	resume.forEach((id, i) => setTimeout(() => conns[id] && connect(id, conns[id].target), i * 15000));
	setTimeout(autoConnectFacebook, 2000);
});
