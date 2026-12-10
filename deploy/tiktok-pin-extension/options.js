const $ = id => document.getElementById(id);
const ago = t => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s} dtk lalu` : `${Math.round(s / 60)} mnt lalu`; };
let conn = null; // result of the last key check

async function load(first) {
	const s = await chrome.storage.local.get({ url: "https://live.moncerindonesiajaya.com", key: "", status: null, page: null });
	if (first) { $("url").value = s.url; $("key").value = s.key; }
	// 1. dashboard + key
	if (conn) { $("s1").className = conn.ok ? "ok" : "err"; $("s1").textContent = (conn.ok ? "✓ " : "✗ ") + conn.text; }
	// 2. TikTok page with Pin buttons
	const st = s.status, pinFresh = st && st.page === "pin" && Date.now() - st.at < 15000;
	const pageFresh = s.page && Date.now() - s.page.at < 25000;
	if (pinFresh) { $("s2").className = "ok"; $("s2").textContent = "✓ " + st.text; }
	else if (st && !st.ok && Date.now() - st.at < 15000) { $("s2").className = "err"; $("s2").textContent = "✗ " + st.text; }
	else if (pageFresh) { $("s2").className = "wait"; $("s2").textContent = "⏳ Halaman TikTok terbuka, tapi tombol Pin produk belum terlihat. Tombol Pin baru muncul setelah LIVE dimulai — biarkan halaman ini terbuka, ekstensi otomatis siap begitu live jalan."; }
	else { $("s2").className = "wait"; $("s2").textContent = "⏳ Belum ada halaman LIVE TikTok yang terbuka. Buka halaman kontrol LIVE (yang menampilkan daftar produk keranjang dengan tombol Pin) di Chrome ini."; }
	if (st?.text?.startsWith("Pin:") || st?.text?.startsWith("Gagal pin")) $("last").textContent = `Terakhir: ${st.text} (${ago(st.at)})`;
}
async function check() {
	$("s1").className = "wait"; $("s1").textContent = "Mengecek kunci…";
	conn = await chrome.runtime.sendMessage({ type: "check" });
	load();
}
$("save").onclick = async () => {
	await chrome.storage.local.set({ url: $("url").value.trim().replace(/\/$/, ""), key: $("key").value.trim() });
	$("save").textContent = "Tersimpan ✓";
	setTimeout(() => ($("save").textContent = "Simpan"), 1500);
	check();
};
load(true).then(check);
setInterval(load, 2000);
