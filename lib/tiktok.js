import { TikTokLiveConnection, WebcastEvent, ControlEvent } from "tiktok-live-connector";
import * as tts from "./tiktokshop.js";

function avatarOf(user) {
	const p = user?.profilePicture;
	return p?.url?.[0] || p?.urls?.[0] || p?.urlList?.[0] || user?.avatarThumb?.urlList?.[0] || "";
}

// Real time the comment was written. TikTok message IDs carry the unix time
// in their top 32 bits; createTime is used when present.
function timeOf(d) {
	const ct = Number(d?.common?.createTime);
	if (ct > 1e12) return ct;
	if (ct > 1e9) return ct * 1000;
	try { const s = Number(BigInt(String(d?.common?.msgId)) >> 32n); if (s > 1e9) return s * 1000; } catch {}
	return Date.now();
}

function nameOf(user) {
	return user?.nickname || user?.uniqueId || "Penonton";
}

// Pick a low-bandwidth HLS playlist from TikTok room info for the preview.
function pickHls(info) {
	const ri = info?.data?.stream_url ? info.data : info;
	const su = ri?.stream_url || {};
	const map = su.hls_pull_url_map || {};
	let url = map.SD1 || map.SD2 || map.HD1 || su.hls_pull_url || map.FULL_HD1 || "";
	if (!url) {
		try {
			const sd = JSON.parse(su.live_core_sdk_data?.pull_data?.stream_data || "{}").data || {};
			const q = sd.ld || sd.sd || sd.hd || sd.origin || Object.values(sd)[0];
			url = q?.main?.hls || "";
		} catch {}
	}
	return /^https?:\/\//.test(url) ? url : "";
}

// Some lives (e.g. started from the phone app) only offer FLV, no HLS.
function pickFlv(info) {
	const ri = info?.data?.stream_url ? info.data : info;
	const su = ri?.stream_url || {};
	const map = su.flv_pull_url || {};
	let url = map.SD1 || map.SD2 || map.HD1 || map.FULL_HD1 || "";
	if (!url) {
		try {
			const sd = JSON.parse(su.live_core_sdk_data?.pull_data?.stream_data || "{}").data || {};
			const q = sd.ld || sd.sd || sd.hd || sd.origin || Object.entries(sd).find(([k]) => k !== "ao")?.[1];
			url = q?.main?.flv || "";
		} catch {}
	}
	return /^https?:\/\//.test(url) ? url : "";
}

// target: username, @username, or https://www.tiktok.com/@username/live
export function startTikTok(target, { emit, status, allowHls = () => {} }) {
	const username = String(target).trim().replace(/^https?:\/\/(www\.)?tiktok\.com\//i, "").replace(/^@/, "").split(/[/?#]/)[0];
	if (!username) throw new Error("Isi username TikTok dulu");

	const options = { processInitialData: false, enableExtendedGiftInfo: false };
	if (process.env.EULER_API_KEY) options.signApiKey = process.env.EULER_API_KEY;
	const conn = new TikTokLiveConnection(username, options);
	let stopped = false;
	let retry = null;
	let videoTimer = null;
	let wasLive = false;
	// Live sales numbers from the TikTok Shop API (GMV, pesanan, produk), if the shop is connected.
	let shopTimer = null, shopFails = 0;
	async function pollShop() {
		clearTimeout(shopTimer);
		if (stopped || !wasLive || !conn.roomId || !tts.isAuthorized()) return;
		try {
			const [stats, products] = await Promise.all([tts.liveCoreStats(conn.roomId), tts.liveProductStats(conn.roomId).catch(() => null)]);
			shopFails = 0;
			status({ shop: { ...stats, top: products ? products.slice(0, 5) : null, at: Date.now() }, shopError: "" });
		} catch (e) {
			shopFails++;
			const noPerm = e.code === 66009315 || /permission/i.test(e.message);
			status({ shopError: noPerm ? "Room ini bukan milik toko yang terhubung ke TikTok Shop API" : "Data TikTok Shop: " + String(e.message).slice(0, 120) });
			if (noPerm && shopFails >= 3) return; // other shop's account: stop asking
		}
		shopTimer = setTimeout(pollShop, 20000);
	}
	// TikTok replays recent chat on every (re)connect: skip repeats and old backlog.
	const seen = new Set();
	const MAX_AGE = 3 * 60000;
	function fresh(d) {
		const id = d?.common?.msgId ? String(d.common.msgId) : "";
		if (id) { if (seen.has(id)) return false; seen.add(id); if (seen.size > 20000) seen.clear(); }
		return Date.now() - timeOf(d) < MAX_AGE;
	}

	conn.on(WebcastEvent.CHAT, d => {
		if (!fresh(d)) return;
		emit({
			platform: "tiktok", id: d.common?.msgId ? String(d.common.msgId) : undefined, at: timeOf(d),
			name: nameOf(d.user), avatar: avatarOf(d.user), text: d.content ?? d.comment ?? ""
		});
	});
	conn.on(WebcastEvent.GIFT, d => {
		if (d.giftDetails?.giftType === 1 && !d.repeatEnd) return; // wait for the streak to finish
		if (!fresh(d)) return;
		const gift = d.giftDetails?.giftName || d.extendedGiftInfo?.name || "Gift";
		emit({ platform: "tiktok", name: nameOf(d.user), avatar: avatarOf(d.user), text: "", gift: `${gift} x${d.repeatCount || 1}` });
	});
	conn.on(WebcastEvent.MEMBER, d => emit({ platform: "tiktok", name: nameOf(d.user), event: "joined" }));
	conn.on(WebcastEvent.FOLLOW, d => emit({ platform: "tiktok", name: nameOf(d.user), event: "followed" }));
	conn.on(WebcastEvent.SHARE, d => emit({ platform: "tiktok", name: nameOf(d.user), event: "shared" }));
	conn.on(WebcastEvent.ROOM_USER, d => {
		const v = d.viewerCount ?? d.total ?? d.totalUser ?? d.onlineUserCount;
		if (v != null) status({ viewers: Number(v) });
	});
	// Keranjang kuning: the product the host pins in the TikTok Shop cart.
	let pinnedId = "";
	conn.on(WebcastEvent.OEC_LIVE_SHOPPING, d => {
		const p = d.popProduct;
		const count = Number(d.liveProductNumber) || null;
		if (!p?.title) { if (count) status({ cartCount: count }); return; }
		const id = String(p.productId || p.title);
		const product = { id, title: p.title, price: p.price || "", image: /^https:\/\//.test(p.imageUrl || "") ? p.imageUrl : "", at: Date.now() };
		status(count ? { pinned: product, cartCount: count } : { pinned: product });
		if (id === pinnedId) return;
		pinnedId = id;
		emit({ platform: "tiktok", event: "pinned", name: "", text: p.title + (p.price ? ` · ${p.price}` : ""), product: { id, title: p.title, price: p.price || "" } });
	});
	conn.on(WebcastEvent.STREAM_END, () => {
		wasLive = false;
		status({ state: "ended", message: "Live sudah selesai — laporan komentar dibuat otomatis" });
	});
	conn.on(ControlEvent.DISCONNECTED, () => {
		if (stopped) return;
		status({ state: "connecting", message: "Terputus, menyambung ulang…" });
		retry = setTimeout(connect, 5000);
	});

	function video(info) {
		const hls = pickHls(info), flv = hls ? "" : pickFlv(info);
		if (hls || flv) allowHls(hls || flv);
		return { type: hls ? "hls" : flv ? "flv" : "link", src: hls || flv ? "/hls?u=" + encodeURIComponent(hls || flv) : "", link: `https://www.tiktok.com/@${username}/live` };
	}
	// The room info can come without a video at first: ask again (this does not use the connection quota).
	function findVideo(wait) {
		clearTimeout(videoTimer);
		videoTimer = setTimeout(async () => {
			if (stopped || !wasLive) return;
			const v = video(await conn.fetchRoomInfo().catch(() => null));
			if (stopped || !wasLive) return;
			if (v.src) status({ message: `Terhubung ke @${username}`, preview: v });
			else findVideo(Math.min(wait * 2, 5 * 60000));
		}, wait);
	}

	async function connect() {
		if (stopped) return;
		status({ state: "connecting", message: `Menyambung ke @${username}…` });
		try {
			const st = await conn.connect();
			wasLive = true;
			const v = video(conn.roomInfo || st?.roomInfo);
			setTimeout(pollShop, 1500);
			const ri = conn.roomInfo?.data ?? conn.roomInfo ?? {};
			status({ state: "live", message: `Terhubung ke @${username}` + (v.src ? "" : " (room ini tidak membagikan video)"), preview: v });
			if (!v.src) findVideo(30000);
		} catch (e) {
			const msg = String(e?.message || e);
			const offline = /offline|online|not.*live|UserOffline|Room ID/i.test(msg) || e?.name === "UserOfflineError";
			const blocked = /DEVICE_BLOCKED|blocked/i.test(msg);
			if (offline && wasLive) {
				// Went offline without a STREAM_END event: treat it as the end of the live.
				wasLive = false;
				status({ state: "ended", message: "Live sudah selesai — laporan komentar dibuat otomatis" });
			}
			let text = "Gagal connect: " + msg.slice(0, 160);
			if (offline) text = `@${username} belum live (atau username salah). Dicek lagi tiap 30 detik…`;
			else if (blocked) text = "TikTok sedang membatasi koneksi dari laptop ini. Dicoba lagi otomatis dalam 3 menit…";
			const limited = /rate.?limit|too many/i.test(msg);
			const hourly = limited && /hour/i.test(msg);
			let wait = offline ? 30000 : blocked ? 180000 : 30000;
			if (limited) {
				// Each retry counts against the limit, so back off long enough for it to recover.
				wait = hourly ? 30 * 60000 : 2 * 60000 + Math.random() * 60000;
				const at = new Date(Date.now() + wait);
				const jam = String(at.getHours()).padStart(2, "0") + ":" + String(at.getMinutes()).padStart(2, "0");
				const key = process.env.EULER_API_KEY ? "" : " Supaya tidak kena lagi: isi EULER_API_KEY gratis di file .env.";
				text = (hourly ? "Batas koneksi gratis per JAM habis." : "Batas koneksi gratis per menit tercapai.") + ` Dicoba lagi otomatis jam ${jam}.` + key;
			}
			console.log(`  [TikTok @${username}] ${msg.split("\n")[0].slice(0, 200)}`);
			status({ state: "error", message: text });
			retry = setTimeout(connect, wait);
		}
	}
	connect();

	return () => {
		stopped = true;
		clearTimeout(retry);
		clearTimeout(shopTimer);
		clearTimeout(videoTimer);
		try { conn.disconnect(); } catch {}
	};
}
