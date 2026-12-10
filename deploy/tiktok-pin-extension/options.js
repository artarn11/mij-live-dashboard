const $ = id => document.getElementById(id);
const ago = t => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s} dtk lalu` : `${Math.round(s / 60)} mnt lalu`; };
let conn = null; // result of the last key check

async function load(first) {
	const s = await chrome.storage.local.get({ url: "https://live.moncerindonesiajaya.com", key: "", account: "", status: null });
	if (first) { $("url").value = s.url; $("key").value = s.key; $("account").value = s.account; }
	const st = s.status;
	// 1. dashboard + key
	if (conn) { $("s1").className = conn.ok ? "ok" : "err"; $("s1").textContent = (conn.ok ? "✓ " : "✗ ") + conn.text; }
	// 2. TikTok page with Pin buttons (what the extension sees on each open TikTok tab)
	const { pages } = await chrome.storage.session.get({ pages: {} });
	const list = Object.values(pages).filter(p => Date.now() - p.at < 20000).sort((a, b) => b.rows - a.rows || b.buttons - a.buttons);
	const best = list[0];
	const esc = t => String(t).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
	if (!best) {
		$("s2").className = "wait";
		$("s2").textContent = "⏳ Belum ada tab TikTok yang terbuka di Chrome ini. Buka halaman Pengelola LIVE (host), bukan halaman menonton live.";
	} else if (best.rows) {
		const st2 = s.status && s.status.page === "pin" && Date.now() - s.status.at < 15000;
		$("s2").className = "ok";
		$("s2").innerHTML = `✓ Siap. ${best.rows} produk dengan tombol Pin terdeteksi di <b>${esc(best.host)}</b>${st2 ? ", terhubung ke dashboard" : ""}.<br><span class="dim">Contoh: ${best.sample.map(esc).join(" · ")}</span>`;
	} else {
		$("s2").className = "err";
		$("s2").innerHTML = `✗ Tab TikTok terbuka (<b>${esc(best.host)}</b>${best.frame === "iframe" ? ", iframe" : ""}) tapi <b>tombol Pin produk tidak terdeteksi</b>.` +
			(best.buttons ? ` Ada ${best.buttons} tombol mirip Pin tapi tidak ketemu nama produknya.` : "") +
			(best.pinTexts.length ? `<br><span class="dim">Tulisan mirip pin di halaman: ${best.pinTexts.map(esc).join(" · ")}</span>` : "") +
			`<br><span class="dim">Pastikan LIVE sudah berjalan dan daftar produk keranjang terlihat. Kalau tetap ✗, kirim screenshot popup ini + halamannya.</span>`;
	}
	$("tabs").textContent = list.length > 1 ? `Tab TikTok terbuka: ${list.map(p => `${p.host}${p.path} (${p.rows} produk)`).join(", ")}` : "";
	if (st?.text?.startsWith("Pin:") || st?.text?.startsWith("Gagal pin")) $("last").textContent = `Terakhir: ${st.text} (${ago(st.at)})`;
}
async function check() {
	$("s1").className = "wait"; $("s1").textContent = "Mengecek kunci…";
	conn = await chrome.runtime.sendMessage({ type: "check" });
	load();
}
$("save").onclick = async () => {
	const acc = $("account").value.trim().replace(/^@?/, "@").replace(/^@$/, "");
	await chrome.storage.local.set({ url: $("url").value.trim().replace(/\/$/, ""), key: $("key").value.trim(), account: acc.toLowerCase() });
	$("save").textContent = "Tersimpan ✓";
	setTimeout(() => ($("save").textContent = "Simpan"), 1500);
	check();
};
load(true).then(check);
setInterval(load, 2000);
