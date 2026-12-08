const $ = id => document.getElementById(id);
async function load() {
	const s = await chrome.storage.local.get({ url: "https://live.moncerindonesiajaya.com", key: "", status: null });
	$("url").value = s.url; $("key").value = s.key;
	const st = s.status;
	$("st").className = st ? (st.ok ? "ok" : "err") : "";
	$("st").textContent = st ? `${st.text} (${new Date(st.at).toLocaleTimeString("id-ID")})` : "Status: belum ada. Buka halaman LIVE TikTok yang ada daftar produknya.";
}
$("save").onclick = async () => {
	await chrome.storage.local.set({ url: $("url").value.trim().replace(/\/$/, ""), key: $("key").value.trim() });
	$("save").textContent = "Tersimpan ✓";
	setTimeout(() => ($("save").textContent = "Simpan"), 1500);
};
load();
setInterval(load, 3000);
