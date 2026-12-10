// Fetches the latest Pin command from the dashboard and hands it to ONE TikTok tab.
const DEFAULT_URL = "https://live.moncerindonesiajaya.com";

async function settings() {
	const s = await chrome.storage.local.get({ url: DEFAULT_URL, key: "" });
	return { url: String(s.url || DEFAULT_URL).replace(/\/$/, ""), key: s.key };
}
async function note(status) { await chrome.storage.local.set({ status: { ...status, at: Date.now() } }); }

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
	(async () => {
		const { url, key } = await settings();
		if (msg.type === "check") return reply(await check(url, key));
		if (msg.type === "page") {
			// A TikTok tab is open but shows no Pin buttons yet.
			const { status } = await chrome.storage.local.get({ status: null });
			if (!status || Date.now() - status.at > 15000 || status.page !== "pin") await chrome.storage.local.set({ page: { at: Date.now(), title: sender.tab?.title || "" } });
			return reply({});
		}
		if (!key) { await note({ ok: false, text: "Kunci belum diisi" }); return reply({ cmd: null }); }
		if (msg.type === "poll") {
			try {
				const r = await fetch(`${url}/api/tiktok/pin-next`, { headers: { "X-Ingest-Key": key } }).then(x => x.json());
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
		if (msg.type === "result") {
			await note({ ok: msg.ok, text: msg.ok ? `Pin: ${msg.matched}` : `Gagal pin: ${msg.error}` });
			try {
				await fetch(`${url}/api/tiktok/pin-result`, { method: "POST", headers: { "X-Ingest-Key": key, "Content-Type": "application/json" }, body: JSON.stringify(msg) });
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
