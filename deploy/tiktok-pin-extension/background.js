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
		if (!key) { await note({ ok: false, text: "Kunci belum diisi" }); return reply({ cmd: null }); }
		if (msg.type === "poll") {
			try {
				const r = await fetch(`${url}/api/tiktok/pin-next`, { headers: { "X-Ingest-Key": key } }).then(x => x.json());
				if (r.error) { await note({ ok: false, text: "Dashboard: " + r.error }); return reply({ cmd: null }); }
				const { claimed } = await chrome.storage.session.get({ claimed: 0 });
				await note({ ok: true, text: "Terhubung ke dashboard, menunggu Pin", tab: sender.tab?.title || "" });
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
