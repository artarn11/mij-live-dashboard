// Telegram alerts to the team group: a live connection that drops, the TikTok pin
// extension going quiet, and a short summary when a live ends.
// Needs TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env; without them nothing is sent.

const token = () => (process.env.TELEGRAM_BOT_TOKEN || "").trim();
const chat = () => (process.env.TELEGRAM_CHAT_ID || "").trim();
export const telegramReady = () => !!(token() && chat());

const lastSent = new Map(); // key -> time, so one problem doesn't spam the group
export const escTg = t => String(t ?? "").replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

export async function notify(html, { key, every = 10 * 60000 } = {}) {
	if (!telegramReady()) return { ok: false, error: "TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID belum diisi" };
	if (key) {
		if (Date.now() - (lastSent.get(key) || 0) < every) return { ok: false, skipped: true };
		lastSent.set(key, Date.now());
	}
	try {
		const res = await fetch(`https://api.telegram.org/bot${token()}/sendMessage`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ chat_id: chat(), text: html, parse_mode: "HTML", disable_web_page_preview: true }),
			signal: AbortSignal.timeout(10000)
		});
		const body = await res.json().catch(() => ({}));
		if (!body.ok) { console.log("  [telegram] gagal kirim:", body.description || res.status); return { ok: false, error: body.description || `HTTP ${res.status}` }; }
		return { ok: true };
	} catch (e) {
		console.log("  [telegram] gagal kirim:", e.message);
		return { ok: false, error: e.message };
	}
}

const PLAT = { tiktok: "TikTok", facebook: "Facebook", shopee: "Shopee" };
const BAD_MS = 2 * 60000; // a drop must last this long before the group hears about it

/**
 * Watches connection states. Call onStatus(conn) after every status change.
 * Only connections that were live and then broke are reported; switching a card
 * off from the dashboard ("off") is on purpose and stays quiet.
 */
export function createHealthWatch({ publicUrl, getConns, extSeen }) {
	const h = {}; // id -> { wasLive, timer, alerted, liveSince }
	const name = c => `${PLAT[c.platform] || c.platform} ${c.label || ""}`.trim();
	const link = () => publicUrl ? `\n<a href="${publicUrl}">Buka dashboard</a>` : "";

	function onStatus(c) {
		const s = h[c.id] ||= {};
		if (c.state === "live") {
			clearTimeout(s.timer); s.timer = null;
			if (s.alerted) notify(`✅ <b>${escTg(name(c))}</b> tersambung lagi.`);
			s.alerted = false;
			if (!s.wasLive) s.liveSince = Date.now();
			s.wasLive = true;
			return;
		}
		if (c.state === "off" || c.state === "ended" || c.state === "waiting") {
			clearTimeout(s.timer); s.timer = null;
			if (s.alerted && c.state !== "off") notify(`ℹ️ <b>${escTg(name(c))}</b>: ${escTg(c.message || "live sudah selesai")}`);
			s.alerted = false;
			s.wasLive = false;
			return;
		}
		// "error" or "connecting" while a live was running
		if (!s.wasLive || s.timer || s.alerted) return;
		s.timer = setTimeout(() => {
			s.timer = null;
			const cur = getConns()[c.id];
			if (!cur || !["error", "connecting"].includes(cur.state)) return;
			s.alerted = true;
			notify(`⚠️ <b>${escTg(name(cur))}</b> putus lebih dari 2 menit saat live.\n${escTg(cur.message || "")}${link()}`, { key: "drop|" + c.id });
		}, BAD_MS);
	}

	// TikTok pin extension: it checks in every few seconds while the TikTok LIVE page is open.
	let extAlerted = false;
	setInterval(() => {
		const liveTiktok = Object.values(getConns()).filter(c => c.platform === "tiktok" && c.state === "live");
		if (!liveTiktok.length) { extAlerted = false; return; }
		const since = Math.min(...liveTiktok.map(c => h[c.id]?.liveSince || Date.now()));
		const seen = extSeen();
		const quiet = Date.now() - seen;
		if (seen >= since && quiet < 60000) {
			if (extAlerted) notify("✅ Ekstensi TikTok Pin aktif lagi.");
			extAlerted = false;
			return;
		}
		if (extAlerted) return;
		if (seen >= since && quiet > 3 * 60000) {
			extAlerted = true;
			notify(`⚠️ Ekstensi TikTok Pin di PC live tidak terhubung lagi (terakhir ${Math.round(quiet / 60000)} menit lalu). Pin dari dashboard tidak akan sampai ke TikTok. Cek halaman LIVE TikTok di Chrome PC live masih terbuka.${link()}`, { key: "ext" });
		} else if (seen < since && Date.now() - since > 10 * 60000) {
			extAlerted = true;
			notify(`⚠️ TikTok sudah live 10 menit tapi ekstensi TikTok Pin belum terhubung. Buka halaman LIVE TikTok di Chrome PC live yang sudah terpasang ekstensinya.${link()}`, { key: "ext-never", every: 3 * 3600000 });
		}
	}, 30000).unref();

	return { onStatus };
}
