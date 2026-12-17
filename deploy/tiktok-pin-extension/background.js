// Fetches the latest Pin command from the dashboard and hands it to ONE TikTok tab.
const DEFAULT_URL = "https://live.moncerindonesiajaya.com";

async function settings() {
	const s = await chrome.storage.local.get({ url: DEFAULT_URL, key: "", account: "" });
	const a = String(s.account || "").trim().replace(/^@?/, "@");
	return { url: String(s.url || DEFAULT_URL).replace(/\/$/, ""), key: s.key, account: a === "@" ? "" : a };
}
async function note(status) { await chrome.storage.local.set({ status: { ...status, at: Date.now() } }); }

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
	if (msg.type === "sleep") { setTimeout(() => reply({}), Math.min(5000, Math.max(0, +msg.ms || 0))); return true; }
	(async () => {
		const { url, key, account } = await settings();
		const acc = account ? `account=${encodeURIComponent(account)}` : "";
		if (msg.type === "titles") { if (msg.titles?.length) sendTiktokProducts(msg.titles, true); return reply({}); }
		if (msg.type === "check") return reply(await check(url, key));
		if (msg.type === "relay") return reply(await relay(msg.cmd));
		if (msg.type === "claim") {
			// Exactly one tab acts on a command, whether it came by relay or by polling.
			const { claimed } = await chrome.storage.session.get({ claimed: 0 });
			if (msg.id <= claimed) return reply({ ok: false });
			await chrome.storage.session.set({ claimed: msg.id });
			return reply({ ok: true });
		}
		if (msg.type === "page") {
			// Diagnostics per tab/frame; the popup shows the best one (most Pin buttons found).
			const { pages } = await chrome.storage.session.get({ pages: {} });
			const k = `${sender.tab?.id}|${sender.frameId}`;
			pages[k] = { ...msg.diag, title: sender.tab?.title || "", at: Date.now() };
			if (msg.diag.titles?.length) sendTiktokProducts(msg.diag.titles);
			for (const [kk, v] of Object.entries(pages)) if (Date.now() - v.at > 20000) delete pages[kk];
			await chrome.storage.session.set({ pages });
			return reply({});
		}
		if (!key) { await note({ ok: false, text: "Kunci belum diisi" }); return reply({ cmd: null }); }
		if (msg.type === "poll") {
			try {
				const r = await fetch(`${url}/api/tiktok/pin-next${acc ? "?" + acc : ""}`, { headers: { "X-Ingest-Key": key } }).then(x => x.json());
				if (r.error) { await note({ ok: false, text: "Dashboard: " + r.error }); return reply({ cmd: null }); }
				const { claimed } = await chrome.storage.session.get({ claimed: 0 });
				await note({ ok: true, page: "pin", text: "Siap ✓ — halaman Pin TikTok terbuka, menunggu Pin dari dashboard", tab: sender.tab?.title || "" });
				if (!r.cmd) return reply({ cmd: null });
				if (!msg.armed) { await chrome.storage.session.set({ claimed: Math.max(claimed, r.cmd.id) }); return reply({ cmd: null }); }
				if (r.cmd.id <= claimed) return reply({ cmd: null });
				await chrome.storage.session.set({ claimed: r.cmd.id }); // only one tab acts on a command
				return reply({ cmd: r.cmd });
			} catch (e) {
				await note({ ok: false, text: "Tidak bisa menghubungi dashboard: " + e.message });
				return reply({ cmd: null });
			}
		}
		if (msg.type === "pinned") {
			try { await fetch(`${url}/api/tiktok/pinned`, { method: "POST", headers: { "X-Ingest-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ item: msg.item, count: msg.count, stats: msg.stats, account }) }); } catch {}
			return reply({ ok: true });
		}
		if (msg.type === "result") {
			await note({ ok: msg.ok, text: msg.ok ? `Pin: ${msg.matched}` : `Gagal pin: ${msg.error}` });
			try {
				await fetch(`${url}/api/tiktok/pin-result`, { method: "POST", headers: { "X-Ingest-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ ...msg, account }) });
			} catch {}
			return reply({ ok: true });
		}
		reply({});
	})();
	return true; // async reply
});

// Test the address and key right away (popup "Simpan"), without waiting for a TikTok page.
async function check(url, key) {
	if (!key) return { ok: false, text: "Kunci (INGEST_KEY) belum diisi." };
	try {
		const res = await fetch(`${url}/api/tiktok/pin-next?check=1`, { headers: { "X-Ingest-Key": key } });
		const r = await res.json().catch(() => ({}));
		if (res.status === 401) return { ok: false, text: "Kunci salah. Salin ulang kunci dari halaman SOP dashboard." };
		if (!res.ok || !r.ok) return { ok: false, text: "Dashboard menjawab error: " + (r.error || res.status) };
		return { ok: true, text: "Kunci benar, dashboard terhubung ✓" };
	} catch (e) {
		return { ok: false, text: "Alamat dashboard tidak bisa dihubungi (" + e.message + "). Cek alamatnya." };
	}
}

// Pin command from the dashboard tab: give it to the TikTok tab/frame that shows Pin buttons.
async function relay(cmd) {
	if (!cmd?.id) return {};
	const { claimed } = await chrome.storage.session.get({ claimed: 0 });
	if (cmd.id <= claimed) return {};
	const { pages } = await chrome.storage.session.get({ pages: {} });
	const targets = Object.entries(pages).filter(([, p]) => p.rows > 0 && Date.now() - p.at < 120000).sort((a, b) => b[1].rows - a[1].rows);
	for (const [k] of targets) {
		const [tabId, frameId] = k.split("|").map(Number);
		try {
			const r = await chrome.tabs.sendMessage(tabId, { type: "pin", cmd }, { frameId });
			if (r?.taken) return { ok: true };
		} catch {}
	}
	return {};
}

// The TikTok LIVE product list, so the dashboard can pair each Shopee SKU with its TikTok product.
let lastSent = "", lastSentAt = 0;
async function sendTiktokProducts(titles, full = false) {
	const sig = (full ? "F" : "") + titles.join("\n");
	if (sig === lastSent && Date.now() - lastSentAt < 5 * 60000) return;
	const { url, key, account } = await settings();
	if (!key) return;
	try {
		const r = await fetch(`${url}/api/tiktok/products`, { method: "POST", headers: { "X-Ingest-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ titles, account, full }) });
		if (r.ok) { lastSent = sig; lastSentAt = Date.now(); }
	} catch {}
}
