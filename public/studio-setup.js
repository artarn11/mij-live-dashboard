// Studio: account permissions (Facebook login, Shopee and TikTok Shop authorization) and
// Shopee ↔ TikTok product pairing. Used by studio.html.
window.studioSetup = ({ toast, conns }) => {
	const $ = id => document.getElementById(id);
	const el = (t, c, txt) => { const e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; };
	const NO_SERVER = { error: "Server tidak merespons" };
	const get = u => fetch(u).then(r => r.json()).catch(() => NO_SERVER);
	const send = (u, b) => fetch(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }).then(r => r.json()).catch(() => NO_SERVER);

	// ---------- permissions ----------
	function authRow(icon, name, ok, okText, needText) {
		const row = el("div", "arow"), head = el("div", "ah"), img = el("img"), info = el("div");
		img.src = icon; img.alt = "";
		info.append(el("b", null, name), el("small", ok ? "ok" : "need", ok ? okText : needText));
		head.append(img, info); row.appendChild(head);
		return { row, head };
	}
	function linkBtn(ok, text, href, newTab) {
		const a = el("a", ok ? "btn-unpin" : "btn-pin", text);
		a.href = href;
		if (newTab) { a.target = "_blank"; a.rel = "noopener"; }
		return a;
	}
	// Paste-back form for the address (or token) a platform hands over after permission.
	function pasteForm(placeholder, type, onSave) {
		const f = el("form"), inp = el("input"), b = el("button", "btn-unpin", "Simpan"), msg = el("div", "hint");
		inp.placeholder = placeholder; inp.type = type; inp.required = true; inp.autocomplete = "off"; b.type = "submit";
		f.append(inp, b);
		f.onsubmit = async e => { e.preventDefault(); b.disabled = true; msg.textContent = "Menghubungkan…"; msg.textContent = await onSave(inp.value.trim()) || ""; b.disabled = false; };
		return [f, msg];
	}
	function manual(title, hint, parts, open) {
		const d = el("details"); d.open = open;
		d.append(el("summary", null, title), el("div", "hint", hint), ...parts);
		return d;
	}

	async function facebookRow(conn, several) {
		const s = await get("/api/facebook/status?conn=" + encodeURIComponent(conn.id));
		const { row, head } = authRow("icons/facebook.png", "Facebook" + (several && conn.label && conn.label !== "Facebook" ? " · " + conn.label : ""), s.authorized, "Sudah login" + (s.page ? " · Page " + s.page : ""), s.error || "Belum login");
		if (s.appReady) head.appendChild(linkBtn(s.authorized, s.authorized ? "Login ulang" : "Login dengan Facebook", "/api/facebook/login?conn=" + encodeURIComponent(conn.id)));
		const pick = el("div", "pick");
		const save = async (token, pageId) => {
			const r = await send("/api/facebook/token", { token, pageId, conn: conn.id });
			pick.replaceChildren();
			if (r.error) return r.error;
			if (r.choose) {
				r.choose.forEach(p => { const b = el("button", "btn-unpin", p.name); b.type = "button"; b.onclick = async () => { const err = await save(token, p.id); if (err) toast(err, 9000); }; pick.appendChild(b); });
				return "Token ini punya beberapa Page. Pilih Page yang dipakai live:";
			}
			toast(`Facebook terhubung ke Page ${r.page}. Tersambung sendiri setiap Page live.`, 9000);
			refreshAuth();
		};
		row.appendChild(manual("Tempel token manual", (s.appReady ? "" : "Tombol login belum aktif karena FB_APP_ID / FB_APP_SECRET di .env server masih kosong. ") + "Token dari developers.facebook.com/tools/explorer, dengan izin pages_show_list, pages_read_engagement, pages_read_user_content, pages_manage_engagement.",
			[...pasteForm("Tempel access token", "password", t => save(t)), pick], !s.authorized && !s.appReady));
		return row;
	}
	async function shopeeRow() {
		const s = await get("/api/shopee/status");
		const { row, head } = authRow("icons/shopee.png", "Shopee", s.authorized, "Sudah diizinkan", s.error || "Belum diizinkan");
		if (s.link) {
			head.appendChild(linkBtn(s.authorized, s.authorized ? "Izinkan ulang" : "Buka izin Shopee", s.link, true));
			row.appendChild(manual("Tidak kembali ke dashboard setelah izin?", "Login pakai akun Shopee yang dipakai live, lalu klik izinkan. Kalau yang terbuka halaman lain, copy alamat lengkapnya dari address bar dan tempel di sini.",
				pasteForm("https://…?code=…", "text", async url => { const r = await send("/api/shopee/code", { url }); if (r.error) return r.error; toast("Akun Shopee berhasil dihubungkan.", 9000); refreshAuth(); }), false));
		}
		return row;
	}
	async function tiktokShopRow() {
		const s = await get("/api/tiktokshop/status");
		if (!s.configured) return null;
		const { row, head } = authRow("icons/tiktok.png", "TikTok Shop (GMV & pesanan)", s.authorized, "Sudah diizinkan" + (s.seller ? " · " + s.seller : ""), "Belum diizinkan");
		if (s.link) head.appendChild(linkBtn(s.authorized, s.authorized ? "Izinkan ulang" : "Buka izin TikTok Shop", s.link, true));
		row.appendChild(manual("Tidak kembali ke dashboard setelah izin?", "Login pakai akun seller TikTok Shop, klik izinkan, lalu copy alamat halaman yang terbuka dan tempel di sini.",
			pasteForm("https://…?code=…", "text", async url => { const r = await send("/api/tiktokshop/code", { url }); if (r.error) return r.error; toast("TikTok Shop terhubung.", 9000); refreshAuth(); }), false));
		return row;
	}
	async function refreshAuth() {
		const fb = Object.values(conns).filter(c => c.platform === "facebook");
		const rows = await Promise.all([...(fb.length ? fb : [{ id: "facebook" }]).map(c => facebookRow(c, fb.length > 1)), shopeeRow(), tiktokShopRow()]);
		$("authList").replaceChildren(...rows.filter(Boolean));
	}

	// Back from a platform's login page: say how it went, then drop the query from the address.
	function loginResult() {
		const q = new URLSearchParams(location.search), v = k => q.get(k);
		const named = (k, what) => v(k) && toast(`${what} terhubung${v(k) !== "ok" ? " (" + v(k) + ")" : ""}.`, 12000);
		named("fb", "Facebook"); named("tts", "TikTok Shop"); named("shp", "Shopee");
		if (v("shopeeShop")) toast("Katalog produk Shopee terhubung.", 12000);
		[["fberr", "Login Facebook"], ["ttserr", "Izin TikTok Shop"], ["shperr", "Izin Shopee"], ["shopeeShopErr", "Izin katalog Shopee"]].forEach(([k, what]) => v(k) && toast(`${what} gagal: ${v(k)}. Coba lagi di Koneksi → Izin akun.`, 20000));
		if (location.search) history.replaceState(null, "", location.pathname);
	}

	// ---------- product pairing ----------
	const modal = el("div", "rmodal"); modal.id = "mapModal"; modal.hidden = true;
	modal.innerHTML = `<div class="rbox mbox" role="dialog" aria-modal="true" aria-labelledby="mapTitle">
	<h2><svg class="i" aria-hidden="true"><use href="#i-link"/></svg><span id="mapTitle">Cocokkan produk Shopee ↔ TikTok</span> <button class="x" id="mapClose" aria-label="Tutup"><svg class="i" aria-hidden="true"><use href="#i-x"/></svg></button></h2>
	<div class="note">Pilih produk TikTok yang sama untuk tiap produk Shopee. Cukup sekali, langsung tersimpan. Produk yang belum dipasangkan tidak ikut di-pin di TikTok. <span id="mapInfo"></span></div>
	<details class="imp"><summary><b>Pasangkan otomatis lewat kode SKU</b> dari file export Shopee &amp; TikTok</summary>
		<ol><li><b>Shopee Seller Centre</b> → Produk Saya → Update Massal → Unduh info produk. Buka file-nya, Ctrl+A, Copy, tempel di kotak pertama.</li>
		<li><b>TikTok Seller Center</b> → Produk → Kelola produk → Ekspor. Buka file-nya, Ctrl+A, Copy, tempel di kotak kedua.</li>
		<li>Klik Cocokkan. Kode yang tidak ketemu atau bentrok dilaporkan, tidak ditebak.</li></ol>
		<div class="grid"><textarea id="impShopee" placeholder="Isi file export Shopee (termasuk judul kolom)"></textarea><textarea id="impTiktok" placeholder="Isi file export TikTok (termasuk judul kolom)"></textarea></div>
		<p><button class="btn-pin" id="impRun" type="button">Cocokkan lewat SKU</button> <span id="impMsg"></span></p><div id="impReport"></div></details>
	<div class="tools"><input id="mapSearch" type="search" placeholder="Cari produk" autocomplete="off"><label><input type="checkbox" id="mapOnlyTodo"> Hanya yang belum dipasangkan</label></div>
	<div class="mlist" id="mapList"></div></div>`;
	document.body.appendChild(modal);
	const fold = s => String(s || "").toLowerCase();
	let data = null;
	async function loadMap(change) {
		const r = change ? await send("/api/product-map", change) : await get("/api/product-map");
		if (r.error) { if (change || !modal.hidden) toast(r.error, 8000); return; }
		data = r;
		if (change) toast("Pasangan tersimpan. Berlaku mulai pin berikutnya.");
		$("mapTodo").textContent = r.pairs.filter(p => p.source !== "manual").length || "";
		if (!modal.hidden) renderMap();
	}
	function renderMap() {
		const list = $("mapList"), keep = list.scrollTop;
		const mins = data.tiktokAt ? Math.round((Date.now() - data.tiktokAt) / 60000) : 0;
		$("mapInfo").textContent = data.tiktok.length ? `Daftar TikTok: ${data.tiktok.length} produk (${mins < 1 ? "barusan" : mins + " menit lalu"}).` : "Daftar produk TikTok belum ada: buka LIVE Manager TikTok di Chrome PC live yang terpasang ekstensi, nanti terisi sendiri.";
		if (!data.shopee.length) return list.replaceChildren(el("div", "note", "Daftar produk Shopee belum ada. Sambungkan live Shopee dulu."));
		const byId = new Map(data.pairs.map(p => [String(p.id), p])), q = fold($("mapSearch").value.trim()), todo = $("mapOnlyTodo").checked;
		const rows = data.shopee.map(it => [it, byId.get(String(it.id)) || { source: "none", tiktok: "" }])
			.filter(([it, p]) => !(todo && p.source === "manual") && (!q || fold(it.name + " " + it.no + " " + p.tiktok).includes(q))).map(([it, p]) => mapRow(it, p));
		list.replaceChildren(...(rows.length ? rows : [el("div", "note", "Tidak ada yang cocok dengan pencarian ini.")]));
		list.scrollTop = keep;
	}
	function mapRow(it, p) {
		const row = el("div", "mrow"), img = el("img"), sel = el("select"), cell = el("div", "cell"), acc = el("div", "acc");
		img.src = it.image || ""; img.alt = ""; img.referrerPolicy = "no-referrer";
		const opt = (v, t) => { const o = el("option", null, t); o.value = v; sel.appendChild(o); };
		sel.setAttribute("aria-label", "Produk TikTok untuk " + it.name);
		opt("__none", "Pilih produk TikTok…"); opt("__skip", "Tidak ada di TikTok (jangan pin)");
		data.tiktok.forEach(t => opt(t, t));
		if (p.source === "manual" && p.tiktok && !data.tiktok.includes(p.tiktok)) opt(p.tiktok, p.tiktok);
		// Only confirmed pairs are selected; a suggestion stays a suggestion until clicked.
		sel.value = p.source === "manual" ? p.tiktok || "__skip" : "__none";
		sel.onchange = () => loadMap({ item_id: it.id, tiktok: sel.value === "__none" ? null : sel.value === "__skip" ? "" : sel.value });
		cell.appendChild(sel);
		if (p.source === "manual") {
			const tag = el("span", "badge " + (p.tiktok ? "ok" : "skip"), !p.tiktok ? "Tidak di TikTok" : p.via === "sku" ? "Lewat SKU" : "Dipasangkan");
			if (p.sku) tag.title = "Kode SKU: " + p.sku + ((p.tiktokNames || []).length > 1 ? "\n• " + p.tiktokNames.join("\n• ") : "");
			acc.appendChild(tag);
		} else {
			acc.appendChild(el("span", "badge wait", "Belum dipasangkan"));
			if (p.source === "auto") {
				cell.appendChild(el("div", "hint", "Saran: " + p.tiktok));
				const b = el("button", "btn-unpin", "Pakai saran"); b.onclick = () => loadMap({ item_id: it.id, tiktok: p.tiktok }); acc.appendChild(b);
			}
		}
		row.append(el("div", "no", String(it.no ?? "")), img, el("div", null, it.name), cell, acc);
		return row;
	}
	function openMap(search = "") { $("mapSearch").value = search; $("mapOnlyTodo").checked = false; modal.hidden = false; if (data) renderMap(); loadMap(); }
	const closeMap = () => { modal.hidden = true; };
	$("mapOpen").onclick = () => openMap();
	$("mapClose").onclick = closeMap;
	modal.addEventListener("click", e => { if (e.target === modal) closeMap(); });
	document.addEventListener("keydown", e => { if (e.key === "Escape") closeMap(); });
	$("mapSearch").oninput = $("mapOnlyTodo").onchange = () => data && renderMap();
	$("impRun").onclick = async () => {
		const shopee = $("impShopee").value, tiktok = $("impTiktok").value, rep = $("impReport");
		if (!shopee.trim() || !tiktok.trim()) return void ($("impMsg").textContent = "Isi dua kotaknya dulu.");
		$("impMsg").textContent = "Mencocokkan…"; rep.replaceChildren();
		const r = await send("/api/product-map/import", { shopee, tiktok });
		if (r.error) return void ($("impMsg").textContent = r.error);
		$("impMsg").textContent = `${r.paired} produk Shopee dipasangkan (dari ${r.shopeeCount} Shopee, ${r.tiktokCount} TikTok).`;
		const section = (title, arr) => { if (!arr?.length) return; const ul = el("ul"); arr.slice(0, 200).forEach(x => ul.appendChild(el("li", null, x))); rep.append(el("div", null, `${title} (${arr.length}):`), ul); };
		section("Bentrok, satu SKU cocok ke beberapa produk TikTok, tidak dipasangkan", r.conflict);
		section("Tidak ketemu di export TikTok", r.noMatch);
		section("Produk Shopee tanpa kode SKU", r.noSku);
		if (r.tiktokNoName) rep.appendChild(el("div", null, `${r.tiktokNoName} produk TikTok tanpa nama di export. Pastikan kolom nama ikut ter-copy.`));
		$("impShopee").value = $("impTiktok").value = "";
		loadMap();
	};
	loadMap();
	setInterval(() => { if (modal.hidden || !data?.tiktok.length) loadMap(); }, 60000);
	setTimeout(loginResult);
	return { refreshAuth, openMap, loadMap: () => loadMap() };
};
