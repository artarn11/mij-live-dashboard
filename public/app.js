(function () {
	const PLATFORMS = {
		tiktok: { label: "TikTok", icon: "icons/tiktok.png", placeholder: "username TikTok, mis. paradisefishingofficial" },
		facebook: { label: "Facebook", icon: "icons/facebook.png", placeholder: "kosongkan = live Page otomatis" },
		shopee: { label: "Shopee", icon: "icons/shopee.png", placeholder: "Session ID / link live Shopee" }
	};
	// Distinct colors so comments from different TikTok accounts are easy to tell apart
	const ACCOUNT_COLORS = ["#ff4f8b", "#22c7e0", "#9b7bff", "#ffb020", "#2ed38f"];
	const MAX_MESSAGES = 1500; // kept in memory (all accounts)
	const DOM_CAP = 400;       // rows rendered per feed
	const QUESTION_RE = /\?|\b(harga|berapa|brp|ready|stok|stock|ongkir|cod|ukuran|size|warna|kapan|link|keranjang|promo|diskon|voucher|garansi|original|ori)\b/i;
	const EVENT_TEXT = { pinned: "", joined: "bergabung", followed: "mengikuti", purchase: "membeli", shared: "membagikan live", liked: "menyukai live" };

	const $ = id => document.getElementById(id);
	const feed = $("feed"), list = $("list"), empty = $("empty"), newPill = $("newPill");
	const state = {
		conns: {},          // id -> connection status from server
		order: [],          // connection ids in display order
		messages: [], counts: {}, chatters: new Map(), questions: [],
		filter: "all", search: "", showEvents: false, paused: false, pausedQueue: [], lastAt: 0, recent: [],
		newestTop: localStorage.getItem("newestTop") !== "0",
		view: localStorage.getItem("view") === "all" ? "all" : "lanes"
	};

	// ---------- helpers ----------
	function el(tag, cls, text) {
		const e = document.createElement(tag);
		if (cls) e.className = cls;
		if (text != null) e.textContent = text;
		return e;
	}
	const pad = n => String(n).padStart(2, "0");
	const timeStr = ts => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
	const fullTime = ts => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
	const FRESH_MS = 60000; // comments younger than this get a "BARU" tag
	// "at the live edge": bottom in oldest-first mode, top in newest-first mode
	const atEdge = () => state.newestTop ? feed.scrollTop < 80 : feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
	const toEdge = () => { feed.scrollTop = state.newestTop ? 0 : feed.scrollHeight; };
	const tiktokIds = () => state.order.filter(id => state.conns[id]?.platform === "tiktok");

	function colorFor(source) {
		const i = tiktokIds().indexOf(source);
		return i >= 0 ? ACCOUNT_COLORS[i % ACCOUNT_COLORS.length] : "";
	}

	function accountPill(m) {
		if (m.platform !== "tiktok" || !m.account) return null;
		const pill = el("span", "acct", m.account);
		const color = colorFor(m.source);
		if (color) pill.style.setProperty("--acct", color);
		pill.title = "Komentar di akun " + m.account;
		return pill;
	}

	// ---------- message rendering ----------
	function avatar(m) {
		const wrap = el("div", "av-wrap");
		const initial = () => el("div", "av", (m.name || "?").trim().charAt(0).toUpperCase() || "?");
		let av = initial();
		if (m.avatar) {
			av = el("img", "av");
			av.referrerPolicy = "no-referrer";
			av.src = m.avatar;
			av.alt = "";
			av.onerror = () => av.replaceWith(initial());
		}
		wrap.appendChild(av);
		if (PLATFORMS[m.platform]) {
			const b = el("img", "badge"); b.src = PLATFORMS[m.platform].icon; b.alt = PLATFORMS[m.platform].label;
			wrap.appendChild(b);
		}
		return wrap;
	}

	function timePill(m) {
		const t = el("span", "time", timeStr(m.at));
		t.title = "Jam " + fullTime(m.at);
		return t;
	}

	function renderMessage(m) {
		if (m.event === "pinned") {
			const row = el("div", "event pinned");
			row.appendChild(el("span", "time", timeStr(m.at)));
			row.appendChild(el("span", null, "🛒 Produk di-pin di keranjang kuning: "));
			row.appendChild(el("b", null, m.text));
			const pill = accountPill(m);
			if (pill) row.appendChild(pill);
			return row;
		}
		if (m.event) {
			const row = el("div", "event");
			if (PLATFORMS[m.platform]) { const i = el("img"); i.src = PLATFORMS[m.platform].icon; i.alt = ""; row.appendChild(i); }
			row.appendChild(el("span", null, m.name ? `${m.name} ${EVENT_TEXT[m.event] || m.event}` : m.text));
			const pill = accountPill(m);
			if (pill) row.appendChild(pill);
			row.appendChild(el("span", "t", "· " + timeStr(m.at)));
			return row;
		}
		const isQ = QUESTION_RE.test(m.text);
		const row = el("div", "msg" + (m.gift ? " gift" : isQ ? " q" : ""));
		const color = colorFor(m.source);
		if (color) { row.style.setProperty("--acct", color); row.classList.add("has-acct"); }
		row.appendChild(avatar(m));
		const body = el("div", "body");
		const meta = el("div", "meta");
		meta.appendChild(timePill(m));
		meta.appendChild(el("span", "name", m.name || "Penonton"));
		const pill = accountPill(m);
		if (pill) meta.appendChild(pill);
		if (Date.now() - m.at < FRESH_MS) {
			meta.appendChild(el("span", "newtag", "BARU"));
			row.dataset.at = m.at;
		}
		if (m.gift) meta.appendChild(el("span", "tag gift", "🎁 " + m.gift));
		else if (isQ) meta.appendChild(el("span", "tag q", "Pertanyaan"));
		body.appendChild(meta);
		if (m.text) body.appendChild(el("div", "text", m.text));
		row.appendChild(body);
		return row;
	}

	function matches(m) {
		if (state.filter !== "all" && m.source !== state.filter) return false;
		if (m.event && m.event !== "pinned" && !state.showEvents) return false;
		if (state.search && !(m.name.toLowerCase().includes(state.search) || m.text.toLowerCase().includes(state.search))) return false;
		return true;
	}

	// Per-account feed next to each preview ("lanes"): same filters except the account chip.
	const laneMatch = m => (!m.event || m.event === "pinned" || state.showEvents) &&
		(!state.search || m.name.toLowerCase().includes(state.search) || m.text.toLowerCase().includes(state.search));
	function laneEmpty(c) {
		c.lfeed.textContent = "";
		c.lfeed.appendChild(el("div", "lempty", state.search ? "Tidak ada komentar yang cocok." : "Belum ada komentar di akun ini."));
	}
	function rerenderLane(id) {
		const c = cards[id];
		if (!c) return;
		const items = state.messages.filter(m => m.source === id && laneMatch(m)).slice(-DOM_CAP);
		if (!items.length) return laneEmpty(c);
		if (state.newestTop) items.reverse();
		c.lfeed.textContent = "";
		const frag = document.createDocumentFragment();
		items.forEach(m => frag.appendChild(renderMessage(m)));
		c.lfeed.appendChild(frag);
		c.lfeed.scrollTop = state.newestTop ? 0 : c.lfeed.scrollHeight;
	}
	function appendToLane(m) {
		const c = cards[m.source];
		if (!c || !laneMatch(m)) return;
		const f = c.lfeed;
		f.querySelector(".lempty")?.remove();
		const stick = state.newestTop ? f.scrollTop < 60 : f.scrollHeight - f.scrollTop - f.clientHeight < 60;
		const row = renderMessage(m);
		if (!m.event && stick) row.classList.add("fresh");
		if (state.newestTop) f.prepend(row); else f.appendChild(row);
		if (f.children.length > DOM_CAP) (state.newestTop ? f.lastElementChild : f.firstElementChild).remove();
		if (stick) f.scrollTop = state.newestTop ? 0 : f.scrollHeight;
	}

	function rerenderFeed() {
		Object.keys(cards).forEach(rerenderLane);
		list.textContent = "";
		const frag = document.createDocumentFragment();
		const items = state.messages.filter(matches).slice(-DOM_CAP);
		if (state.newestTop) items.reverse();
		items.forEach(m => frag.appendChild(renderMessage(m)));
		list.appendChild(frag);
		empty.style.display = state.messages.length ? "none" : "";
		newPill.textContent = state.newestTop ? "↑ Pesan baru" : "↓ Pesan baru";
		newPill.classList.toggle("ontop", state.newestTop);
		if (state.newestTop) feed.insertBefore(newPill, list); else feed.appendChild(newPill);
		toEdge();
		newPill.classList.remove("show");
	}

	function appendToFeed(m) {
		appendToLane(m);
		empty.style.display = "none";
		if (!matches(m)) return;
		const stick = atEdge();
		const row = renderMessage(m);
		if (!m.event && stick) row.classList.add("fresh");
		if (state.newestTop) list.prepend(row); else list.appendChild(row);
		if (list.children.length > DOM_CAP) (state.newestTop ? list.lastElementChild : list.firstElementChild).remove();
		if (stick) toEdge();
		else newPill.classList.add("show");
	}

	// drop the "BARU" tag once a comment is older than a minute
	setInterval(() => {
		const now = Date.now();
		document.querySelectorAll(".msg[data-at]").forEach(r => {
			if (now - Number(r.dataset.at) >= FRESH_MS) { r.querySelector(".newtag")?.remove(); delete r.dataset.at; }
		});
	}, 5000);

	// ---------- connection cards ----------
	const cards = {};
	const PLATFORM_ORDER = ["tiktok", "facebook", "shopee"];

	function sortOrder() {
		state.order = Object.keys(state.conns).sort((a, b) => {
			const pa = PLATFORM_ORDER.indexOf(state.conns[a].platform), pb = PLATFORM_ORDER.indexOf(state.conns[b].platform);
			return pa - pb || a.localeCompare(b, undefined, { numeric: true });
		});
	}

	function buildCard(id) {
		const c = state.conns[id];
		const info = PLATFORMS[c.platform];
		const card = el("div", "pcard");
		card.dataset.p = c.platform;
		const head = el("div", "phead");
		const icon = el("img", "picon"); icon.src = info.icon; icon.alt = ""; head.appendChild(icon);
		const inf = el("div", "pinfo");
		const pname = el("div", "pname");
		inf.appendChild(pname);
		const ptarget = el("div", "ptarget");
		inf.appendChild(ptarget);
		const st = el("div", "pstatus", "Belum disambungkan");
		inf.appendChild(st);
		head.appendChild(inf);
		const count = el("div", "pcount", "0");
		count.appendChild(el("small", null, "pesan"));
		head.appendChild(count);
		const pvBtn = el("button", "btn sm ghost", "Sembunyikan preview");
		pvBtn.type = "button";
		pvBtn.style.display = "none";
		const remove = el("button", "premove", "×");
		remove.type = "button";
		remove.title = "Hapus akun ini";
		remove.onclick = () => post("/api/remove", { id });
		head.appendChild(remove);
		card.appendChild(head);
		const tools = el("div", "ptools");
		// Once connected the input is hidden; this bar holds Putuskan.
		const bar = el("div", "pbar");
		bar.hidden = true;
		const stop = el("button", "btn sm", "Putuskan");
		stop.type = "button";
		stop.title = "Putuskan koneksi (laporan komentar langsung dibuat)";
		stop.onclick = () => post("/api/disconnect", { id });
		bar.append(pvBtn, stop);

		const form = el("form", "pform");
		const input = el("input");
		input.placeholder = info.placeholder;
		const btn = el("button", "btn primary", "Sambungkan");
		btn.type = "submit";
		form.append(input, btn);
		form.addEventListener("submit", e => {
			e.preventDefault();
			const on = state.conns[id] && state.conns[id].state !== "off";
			post(on ? "/api/disconnect" : "/api/connect", { id, target: input.value.trim() });
		});
		// Shopee & Facebook: no link field. They connect by themselves; a small manual
		// fallback stays hidden under "Tempel manual" for Shopee.
		const auto = c.platform === "shopee" || c.platform === "facebook";
		const autoRow = el("div", "pauto");
		if (auto) {
			form.hidden = true;
			const note = el("div", "pauto-note");
			const again = el("button", "btn sm", c.platform === "facebook" ? "Pantau lagi" : "Cek sesi lagi");
			again.type = "button";
			again.onclick = () => post("/api/connect", { id, target: c.platform === "facebook" ? "" : (state.conns[id].target || "") });
			autoRow.append(note);
			if (c.platform === "shopee") {
				const manual = el("details", "sa-more");
				manual.appendChild(el("summary", null, "Tempel manual"));
				manual.appendChild(form);
				form.hidden = false;
				autoRow.appendChild(manual);
			}
			autoRow.appendChild(again);
			autoRow.note = note;
			autoRow.again = again;
		}
		tools.append(auto ? autoRow : form, bar);
		card.appendChild(tools);
		if (c.platform === "shopee") card.appendChild(shopeeAuthBox());
		if (c.platform === "facebook") card.appendChild(facebookTokenBox());
		if (c.platform === "tiktok") card.appendChild(ttsAuthBox());
		// Body: preview on the left, this account's comments on the right.
		const pbody = el("div", "pbody");
		const pv = el("div", "preview");
		pv.hidden = true;
		const lcol = el("div", "lcol");
		const pin = el("div", "pinbox");
		pin.hidden = true;
		const lfeed = el("div", "lfeed");
		const tstats = el("div", "tstats");
		tstats.hidden = true;
		lcol.append(pin, tstats, lfeed);
		// Previews live in their own window ("📺 Preview"), the card body is comments only.
		pbody.append(lcol);
		pbody.classList.add("nopv");
		card.appendChild(pbody);
		const pvTile = el("div", "pvtile");
		pvTile.dataset.p = c.platform;
		pvTile.hidden = true;
		const pvHead = el("div", "pvt-head");
		const pvIcon = el("img", "picon"); pvIcon.src = info.icon; pvIcon.alt = "";
		const pvName = el("div", "pvt-name");
		const pvSt = el("div", "pvt-st");
		const pvNameBox = el("div", "pvt-info"); pvNameBox.append(pvName, pvSt);
		pvHead.append(pvIcon, pvNameBox);
		pvTile.append(pvHead, pv);
		$("pvGrid").appendChild(pvTile);
		pvBtn.onclick = () => {
			const hide = localStorage.getItem("pvHide:" + id) !== "1";
			localStorage.setItem("pvHide:" + id, hide ? "1" : "0");
			cards[id].pvKey = null;
			renderPreview(id);
		};
		cards[id] = { card, pname, ptarget, st, count, form, bar, auto, autoRow, input, btn, remove, pv, pvBtn, pvTile, pvName, pvSt, pin, pbody, lfeed, tstats, active: null, pvKey: null, hls: null, flv: null, pvViewers: null, pvStats: null };
		rerenderLane(id);
	}

	// Connected accounts (or ones with comments) get a big lane; the rest sit in the setup row.
	const isActive = id => ["live", "ended"].includes(state.conns[id]?.state) || (state.counts[id] || 0) > 0;
	function placeCards() {
		const lanes = $("lanes"), setup = $("setup");
		state.order.forEach(id => { cards[id].active = isActive(id); (cards[id].active ? lanes : setup).appendChild(cards[id].card); });
		setup.appendChild($("addTikTok"));
		$("addTikTok").style.display = tiktokIds().length < 5 ? "" : "none";
		// Welcome popup: always shown when the dashboard is opened (with the real status of each platform);
		// it only closes by itself when a live starts while it is open.
		const anyActive = state.order.some(id => cards[id].active);
		if (anyActive && performance.now() - pageOpenedAt > 6000) welcomeDismissed = true;
		$("lanesEmpty").hidden = welcomeDismissed;
		renderWelcome();
		// moving a <video> in the DOM pauses it
		document.querySelectorAll(".preview video").forEach(v => v.play().catch(() => {}));
	}
	function renderCards() {
		sortOrder();
		state.order.forEach(id => { if (!cards[id]) buildCard(id); });
		Object.keys(cards).forEach(id => { if (!state.conns[id]) { stopPreview(cards[id]); cards[id].card.remove(); cards[id].pvTile.remove(); delete cards[id]; } });
		placeCards();
		state.order.forEach(renderStatus);
		renderChips();
	}

	$("addTikTok").addEventListener("click", () => post("/api/add", { platform: "tiktok" }));

	// ---------- welcome module (shown while no live is connected) ----------
	const QUOTES = [
		"Live hari ini, closing hari ini. Gas! 🔥",
		"Satu komentar dibalas = satu calon pembeli yang merasa diperhatikan.",
		"Penonton nggak datang sendiri — kitalah alasan mereka bertahan.",
		"Konsisten ngalahin sempurna. Nyalain live-nya dulu, sisanya nyusul.",
		"Tiap live adalah latihan. Tiap latihan bikin closing makin gampang.",
		"Senyum dulu, baru on-air. Energi host nular ke penonton. 😄",
		"Jangan hitung penontonnya, bikin penonton yang ada betah.",
		"Rezeki nggak ketuker — tapi harus dijemput. Yuk live!",
		"Pertanyaan pembeli itu sinyal beli. Jawab cepat, closing dekat.",
		"Mancing butuh sabar, live juga. Umpan bagus, strike pasti datang. 🎣"
	];
	let quoteIdx = Math.floor(Math.random() * QUOTES.length);
	function showQuote() {
		const q = $("wlQuote");
		if (!q) return;
		q.classList.add("fade");
		setTimeout(() => { q.textContent = QUOTES[quoteIdx]; q.classList.remove("fade"); }, q.textContent ? 350 : 0);
	}
	(function greet() {
		const h = new Date().getHours();
		$("wlHello").textContent = (h < 11 ? "Selamat pagi" : h < 15 ? "Selamat siang" : h < 18 ? "Selamat sore" : "Selamat malam") + ", tim live 👋";
	})();
	showQuote();
	setInterval(() => { if (!$("lanesEmpty").hidden) { quoteIdx = (quoteIdx + 1) % QUOTES.length; showQuote(); } }, 9000);

	var fbAuthorized = null, fbAppReady = true;
	// Popup: shows when the dashboard opens with no live; closed = stays closed until the page is reopened.
	var welcomeDismissed = true, pageOpenedAt = performance.now(); // popup sambutan dimatikan
	function closeWelcome() { welcomeDismissed = true; $("lanesEmpty").hidden = true; }
	$("wlClose").onclick = closeWelcome;
	$("wlLater").onclick = closeWelcome;
	$("lanesEmpty").addEventListener("click", e => { if (e.target === e.currentTarget) closeWelcome(); });
	document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("lanesEmpty").hidden) closeWelcome(); });

	// Bring a card into view and put the cursor where the user acts next.
	function goToCard(id, focusSel) {
		const c = cards[id];
		if (!c) return;
		closeWelcome();
		c.card.scrollIntoView({ behavior: "smooth", block: "center" });
		c.card.animate([{ boxShadow: "0 0 0 3px var(--accent)" }, { boxShadow: "0 0 0 0 transparent" }], { duration: 1400 });
		if (focusSel) {
			const d = c.card.querySelector("details.sa-more");
			if (focusSel === "manual" && d) d.open = true;
			setTimeout(() => c.card.querySelector(".pform input")?.focus(), 400);
		}
	}
	// Each tile mirrors its real card: same status text, and a badge/button for the card's actual state.
	function renderWelcome() {
		const box = $("wlTiles");
		if (!box || $("lanesEmpty").hidden) return;
		const of = p => state.order.filter(id => state.conns[id]?.platform === p);
		const RANK = { live: 0, connecting: 1, waiting: 2, error: 3, ended: 4, off: 5 };
		const pick = p => of(p).sort((a, b) => (RANK[state.conns[a].state] ?? 9) - (RANK[state.conns[b].state] ?? 9))[0];
		const tiles = [];
		for (const p of ["tiktok", "facebook", "shopee"]) {
			const id = pick(p);
			if (!id) continue;
			const s = state.conns[id];
			const cardText = cards[id]?.st.textContent || "";
			const t = el("div", "wl-tile");
			const top = el("div", "wl-top");
			const img = el("img"); img.src = PLATFORMS[p].icon; img.alt = "";
			const txt = el("div", "wl-txt");
			const stEl = el("div", "wl-st");
			stEl.appendChild(el("span", null, cardText));
			stEl.title = cardText;
			txt.append(el("div", "wl-name", PLATFORMS[p].label), stEl);
			top.append(img, txt);
			// badge = state the card is really in; a button only when the user has something to do
			let kind, label, act = () => goToCard(id), href = "";
			if (s.state === "live") { kind = "live"; label = "● Live — lihat kartu"; }
			else if (s.state === "connecting") { kind = "wait"; label = "Menyambung…"; }
			else if (s.state === "error") { kind = "err"; label = "Ada masalah — lihat kartu"; }
			else if (s.state === "ended") { kind = "wait"; label = "Live selesai — lihat laporan"; }
			else if (p === "tiktok") { kind = "btn"; label = "Sambungkan TikTok"; act = () => goToCard(id, "input"); }
			else if (p === "facebook" && fbAuthorized === false) { kind = "btn"; label = "Login Facebook"; if (fbAppReady) href = "/api/facebook/login"; }
			else if (p === "facebook" && s.state === "off") { kind = "btn"; label = "Pantau Page"; act = () => { post("/api/connect", { id, target: "" }); }; }
			else { kind = "wait"; label = p === "shopee" ? "Menunggu sesi live dari PC" : "Menunggu Page live"; }
			t.dataset.s = kind;
			let b;
			if (kind === "btn") {
				b = el(href ? "a" : "button", "btn primary", label);
				if (href) { b.href = href; b.onclick = closeWelcome; } else { b.type = "button"; b.onclick = act; }
			} else {
				b = el("div", "wl-pill", label);
				b.title = "Lihat kartunya";
				b.onclick = act;
			}
			t.append(top, b);
			tiles.push(t);
		}
		box.replaceChildren(...tiles);
		const liveNames = state.order.filter(id => state.conns[id].state === "live").map(id => state.conns[id].label || PLATFORMS[state.conns[id].platform].label);
		$("wlSub").textContent = liveNames.length
			? `Sedang live: ${liveNames.join(", ")}. Tutup popup ini untuk lihat komentarnya.`
			: "Belum ada live yang tersambung. Pilih platform untuk mulai — tiap akun dapat kolom komentar sendiri. Video live ada di tombol 📺 Preview di atas.";
	}

	// Shopee needs a one-time permission from the seller account.
	function shopeeAuthBox() {
		const box = el("div", "shopauth");
		box.hidden = true;
		const step1 = el("div", "sa-step");
		step1.appendChild(el("b", null, "1. "));
		const open = el("a", "btn primary", "Buka halaman izin Shopee ↗");
		open.target = "_blank"; open.rel = "noopener";
		step1.appendChild(open);
		const hint1 = el("div", "sa-hint", "Login pakai akun Shopee yang dipakai untuk live, lalu klik izinkan (Confirm Authorization).");
		const step2 = el("form", "sa-step");
		step2.appendChild(el("b", null, "2. "));
		const inp = el("input");
		inp.placeholder = "Tempel alamat halaman setelah izin (https://moncermar.com/?code=...)";
		const save = el("button", "btn primary", "Simpan");
		save.type = "submit";
		step2.append(inp, save);
		const hint2 = el("div", "sa-hint", "Setelah izin, Shopee membuka moncermar.com. Copy alamat lengkap dari address bar browser lalu tempel di sini.");
		const msg = el("div", "sa-hint");
		box.append(el("div", "sa-title", "Hubungkan akun Shopee (sekali saja)"), step1, hint1, step2, hint2, msg);
		const refresh = () => shopeeStatusOnce().then(r => {
			box.hidden = r.authorized;
			if (r.link) open.href = r.link;
			if (r.error) msg.textContent = r.error;
		}).catch(() => {});
		open.addEventListener("click", () => setTimeout(refresh, 1000)); // fresh signed link next time
		step2.addEventListener("submit", async e => {
			e.preventDefault();
			msg.textContent = "Menghubungkan…";
			const r = await fetch("/api/shopee/code", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: inp.value }) }).then(x => x.json()).catch(() => ({ error: "Server dashboard tidak merespons" }));
			if (r.error) { msg.textContent = r.error; return; }
			msg.textContent = "";
			shopeeStatusAt = 0;
			toast("Akun Shopee berhasil dihubungkan. Sekarang isi Session ID / link live Shopee lalu klik Sambungkan.", 10000);
			refresh();
		});
		refresh();
		shopeeAuthRefresh = refresh;
		return box;
	}
	let shopeeAuthRefresh = () => {};
	// Many cards re-render at once: share one status request per few seconds.
	let shopeeStatusP = null, shopeeStatusAt = 0;
	function shopeeStatusOnce() {
		if (!shopeeStatusP || Date.now() - shopeeStatusAt > 5000) { shopeeStatusAt = Date.now(); shopeeStatusP = fetch("/api/shopee/status").then(r => r.json()); }
		return shopeeStatusP;
	}

	// Facebook: paste a Page (or User) access token once.
	function facebookTokenBox() {
		const box = el("div", "shopauth");
		box.hidden = true;
		const title = el("div", "sa-title", "Hubungkan Facebook Page (sekali saja)");
		const login = el("a", "btn primary", "Login dengan Facebook");
		login.href = "/api/facebook/login";
		const loginHint = el("div", "sa-hint", "Login, pilih Page, izinkan. Setelah itu dashboard otomatis tersambung setiap Page live.");
		const manual = el("details", "sa-more");
		manual.appendChild(el("summary", null, "Atau tempel token manual"));
		const form = el("form", "sa-step");
		const inp = el("input");
		inp.placeholder = "Tempel access token (dari Graph API Explorer)";
		inp.type = "password";
		const save = el("button", "btn primary", "Simpan");
		save.type = "submit";
		form.append(inp, save);
		const hint = el("div", "sa-hint", "Ambil di developers.facebook.com/tools/explorer → Generate Access Token (izin pages_show_list, pages_read_engagement, pages_read_user_content, pages_manage_engagement).");
		const choose = el("div", "sa-step");
		const msg = el("div", "sa-hint");
		manual.append(form, hint);
		const setup = el("div", "sa-warn");
		setup.hidden = true;
		setup.innerHTML = "<b>Tombol login belum aktif:</b> <code>FB_APP_ID</code> dan <code>FB_APP_SECRET</code> di file <code>.env</code> masih kosong. "
			+ "Ambil di developers.facebook.com → app → App settings → Basic, isi di <code>.env</code>, lalu restart dashboard.";
		box.append(title, setup, login, loginHint, manual, choose, msg);
		const send = async pageId => {
			msg.textContent = "Mengecek token…";
			const r = await fetch("/api/facebook/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: inp.value, pageId }) }).then(x => x.json()).catch(() => ({ error: "Server dashboard tidak merespons" }));
			choose.textContent = "";
			if (r.error) { msg.textContent = r.error; return; }
			if (r.choose) {
				msg.textContent = "Token ini punya beberapa Page. Pilih Page yang dipakai live:";
				r.choose.forEach(p => { const b = el("button", "btn", p.name); b.type = "button"; b.onclick = () => send(p.id); choose.appendChild(b); });
				return;
			}
			msg.textContent = "";
			inp.value = "";
			toast(`Token Facebook tersimpan untuk Page <b>${escapeHtml(r.page)}</b>. Klik Sambungkan di kartu Facebook.`, 10000);
			refresh();
		};
		form.addEventListener("submit", e => { e.preventDefault(); send(); });
		const refresh = () => fetch("/api/facebook/status").then(r => r.json()).then(r => {
			fbAuthorized = r.authorized; fbAppReady = !!r.appReady; renderWelcome();
			box.hidden = r.authorized;
			setup.hidden = !!r.appReady;
			login.classList.toggle("disabled", !r.appReady);
			login.onclick = r.appReady ? null : e => { e.preventDefault(); setup.animate([{ opacity: .3 }, { opacity: 1 }], 400); };

		}).catch(() => {});
		facebookTokenRefresh = refresh;
		refresh();
		return box;
	}
	let facebookTokenRefresh = () => {};

	// TikTok Shop API (GMV, pesanan, produk per live): one-time permission from the seller.
	const ttsBoxes = new Set();
	let ttsState = {};
	const ttsRefresh = () => fetch("/api/tiktokshop/status").then(r => r.json()).then(r => {
		ttsState = r;
		ttsBoxes.forEach(b => b.update());
	}).catch(() => {});
	function ttsAuthBox() {
		const box = el("div", "shopauth");
		box.hidden = true;
		const step1 = el("div", "sa-step");
		const open = el("a", "btn primary sm", "Buka halaman izin TikTok Shop ↗");
		open.target = "_blank"; open.rel = "noopener";
		step1.appendChild(open);
		const form = el("form", "sa-step");
		const inp = el("input");
		inp.placeholder = "Tempel alamat halaman setelah izin (…?code=...)";
		const save = el("button", "btn primary sm", "Simpan");
		save.type = "submit";
		form.append(inp, save);
		const msg = el("div", "sa-hint", "Login pakai akun seller TikTok Shop, klik izinkan, lalu copy alamat halaman yang terbuka setelahnya dan tempel di sini.");
		box.append(el("div", "sa-title", "Hubungkan TikTok Shop (GMV & pesanan live)"), step1, form, msg);
		box.update = () => {
			box.hidden = !ttsState.configured || ttsState.authorized;
			step1.hidden = !ttsState.link;
			if (ttsState.link) open.href = ttsState.link;
		};
		form.addEventListener("submit", async e => {
			e.preventDefault();
			msg.textContent = "Menghubungkan…";
			const r = await fetch("/api/tiktokshop/code", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: inp.value }) }).then(x => x.json()).catch(() => ({ error: "Server dashboard tidak merespons" }));
			if (r.error) { msg.textContent = r.error; return; }
			inp.value = "";
			toast(`TikTok Shop terhubung${r.seller ? " (" + escapeHtml(r.seller) + ")" : ""}. Statistik penjualan muncul di kartu TikTok yang sedang live dalam ±20 detik.`, 10000);
			ttsRefresh();
		});
		ttsBoxes.add(box);
		box.update();
		return box;
	}
	ttsRefresh();
	let serverWatchesShopee = null; // null until /api/auth answers
	fetch("/api/auth").then(r => r.json()).then(r => { if (r.enabled) $("logoutBtn").hidden = false; serverWatchesShopee = !!r.shopeeWatch; }).catch(() => {});

	// Back from a login page (Facebook / TikTok Shop / Shopee). Deferred so helpers defined further down exist.
	setTimeout(() => {
		const q = new URLSearchParams(location.search);
		if (q.get("fb")) toast(`Facebook terhubung${q.get("fb") !== "ok" ? " ke Page <b>" + escapeHtml(q.get("fb")) + "</b>" : ""}. Dashboard memantau Page dan otomatis tersambung setiap live.`, 12000);
		if (q.get("fberr")) toast("Login Facebook gagal: " + escapeHtml(q.get("fberr")), 15000);
		if (q.get("tts")) toast(`TikTok Shop terhubung${q.get("tts") !== "ok" ? " (" + escapeHtml(q.get("tts")) + ")" : ""}. GMV & pesanan muncul di kartu TikTok yang sedang live.`, 12000);
		if (q.get("ttserr")) toast("Izin TikTok Shop gagal: " + escapeHtml(q.get("ttserr")), 15000);
		if (q.get("shp")) toast("Akun Shopee berhasil dihubungkan.", 9000);
		if (q.get("shperr")) toast("Izin Shopee gagal: " + escapeHtml(q.get("shperr")), 15000);
		if (["fb", "fberr", "tts", "ttserr", "shp", "shperr"].some(k => q.get(k))) history.replaceState(null, "", "/");
	});

	function renderShopStats(c, s) {
		const box = c.tstats;
		const sh = s.state === "live" ? s.shop : null;
		box.hidden = !sh && !(s.state === "live" && s.shopError);
		if (box.hidden) return;
		box.textContent = "";
		if (!sh) { box.appendChild(el("div", "ts-err", s.shopError)); return; }
		const grid = el("div", "ts-grid");
		const tile = (val, label, hl) => { const t = el("div", "ts" + (hl ? " hl" : "")); t.append(el("b", null, val), el("span", null, label)); grid.appendChild(t); };
		tile(fmtRp(sh.gmv), "GMV", true);
		tile(fmtNum(sh.orders), "Pesanan", true);
		tile(fmtNum(sh.sold), "Terjual");
		tile(fmtNum(sh.productClicks), "Klik produk");
		box.appendChild(grid);
		const small = el("div", "ts-small");
		const sm = (label, val) => { const x = el("span"); x.append(label + " ", el("b", null, val)); small.appendChild(x); };
		sm("CTR", fmtPct(sh.ctr));
		sm("CO", fmtPct(sh.co));
		sm("Pembeli", fmtNum(sh.buyers));
		sm("Puncak", fmtNum(sh.peak));
		box.appendChild(small);
		if (sh.top?.length && sh.top[0].gmv) {
			const top = el("div", "ts-top");
			top.appendChild(el("span", "ts-lbl", "Terlaris:"));
			sh.top.filter(p => p.gmv).slice(0, 3).forEach(p => {
				const it = el("span", "ts-prod", `${p.name.slice(0, 28)}${p.name.length > 28 ? "…" : ""} · ${fmtNum(p.sold)}`);
				it.title = `${p.name}\nGMV ${fmtRp(p.gmv)} · ${fmtNum(p.orders)} pesanan · ${fmtNum(p.clicks)} klik`;
				top.appendChild(it);
			});
			box.appendChild(top);
		}
		if (s.shopError) box.appendChild(el("div", "ts-err", s.shopError));
	}

	function renderStatus(id) {
		const s = state.conns[id];
		const c = cards[id];
		if (!s || !c) return;
		const on = s.state !== "off";
		const multi = state.order.filter(x => state.conns[x].platform === s.platform).length > 1;
		c.pname.textContent = PLATFORMS[s.platform].label;
		if (s.platform === "tiktok" && multi) {
			const color = colorFor(id);
			const dot = el("span", "pdot");
			dot.style.background = color;
			c.pname.prepend(dot);
			c.card.style.setProperty("--acct", color);
		}
		c.remove.style.display = multi ? "" : "none";
		c.card.classList.toggle("connected", s.state === "live");
		c.card.dataset.state = s.state;
		if (c.active !== isActive(id)) placeCards();
		if (c.auto) {
			c.autoRow.hidden = ["live", "connecting"].includes(s.state);
			c.autoRow.note.textContent = s.platform === "facebook"
				? "Otomatis: tersambung sendiri setiap Page mulai live."
				: "Otomatis: tersambung sendiri saat live Shopee dimulai dari PC live (atau link live di-copy).";
			c.autoRow.again.hidden = s.platform === "shopee" && !s.target;
		} else c.form.hidden = on;
		c.bar.hidden = !on || (c.auto && !c.autoRow.hidden);
		if (s.target && !c.input.value) c.input.value = s.target;
		const tgt = String(s.target || "").trim();
		const sess = tgt.match(/session(?:_id)?[=/](\d+)/i)?.[1] || tgt.match(/^\d+$/)?.[0] || "";
		c.ptarget.textContent = !on ? "" : s.platform === "tiktok" ? (tgt ? "@" + tgt.replace(/^https?:\/\/(www\.)?tiktok\.com\//i, "").replace(/^@/, "").split(/[/?#]/)[0] : "")
			: s.platform === "shopee" ? (sess ? "Sesi " + sess : "")
			: tgt || "Live Page otomatis";
		let text = { off: c.auto ? "Menunggu live…" : "Belum disambungkan", connecting: "Menyambung…", live: "● Terhubung", error: "Ada masalah", ended: "Live selesai", waiting: "Menunggu live…" }[s.state] || s.state;
		if (s.message) text = (s.state === "live" ? "● " : "") + s.message;
		c.st.textContent = text;
		c.st.title = text;
		c.st.className = "pstatus" + (s.state === "live" ? " ok" : s.state === "error" ? " err" : "");
		c.count.firstChild.nodeValue = String(state.counts[id] || 0);
		renderPreview(id);
		if (c.pvViewers) c.pvViewers.textContent = "👁 " + (s.viewers != null ? fmtNum(s.viewers) : "–");
		renderKpis();
		renderWelcome();
		if (s.platform === "shopee") shopeeAuthRefresh();
		if (s.platform === "facebook" && /token/i.test(s.message || "")) facebookTokenRefresh();
		if (s.platform === "tiktok") renderShopStats(c, s);
		const showPin = s.state === "live" && (s.pinned || s.cartCount);
		c.pin.hidden = !showPin;
		if (showPin) {
			c.pin.textContent = "";
			if (s.pinned?.image) { const im = el("img"); im.src = s.pinned.image; im.alt = ""; im.referrerPolicy = "no-referrer"; c.pin.appendChild(im); }
			const t = el("div", "pintext");
			t.appendChild(el("div", "pinlabel", "🛒 Keranjang kuning" + (s.cartCount ? ` · ${s.cartCount} produk` : "")));
			t.appendChild(el("div", "pintitle", s.pinned ? s.pinned.title : "Belum ada produk yang di-pin"));
			if (s.pinned?.price) t.appendChild(el("div", "pinprice", s.pinned.price + " · di-pin " + timeStr(s.pinned.at)));
			c.pin.appendChild(t);
		}
	}

	// ---------- live preview window ----------
	var previewOpen = false;
	// Carousel: one live at a time in the middle; only that one streams video.
	var pvActive = localStorage.getItem("pvActive") || "";
	const pvLiveIds = () => state.order.filter(id => state.conns[id]?.state === "live" && state.conns[id]?.preview && cards[id]);
	function pvActiveId() { const ids = pvLiveIds(); return ids.includes(pvActive) ? pvActive : ids[0] || ""; }
	function pvShow(id) {
		if (!id || id === pvActiveId()) return;
		pvActive = id; localStorage.setItem("pvActive", id);
		state.order.forEach(k => { if (cards[k]) { cards[k].pvKey = null; renderPreview(k); } });
	}
	function pvStep(d) { const ids = pvLiveIds(); if (ids.length < 2) return; const i = ids.indexOf(pvActiveId()); pvShow(ids[(i + d + ids.length) % ids.length]); }
	function pvSyncNav() {
		const ids = pvLiveIds(), act = pvActiveId(), nav = $("pvNav");
		const sig = ids.join("|") + "#" + act + "#" + ids.map(id => state.conns[id].label || "").join("|");
		if (nav.dataset.sig !== sig) {
			nav.dataset.sig = sig;
			nav.replaceChildren(...(ids.length > 1 ? ids.map(id => {
				const s = state.conns[id], b = el("button", id === act ? "on" : "");
				b.type = "button";
				const ic = el("img"); ic.src = PLATFORMS[s.platform].icon; ic.alt = "";
				b.append(ic, el("span", null, s.label || PLATFORMS[s.platform].label));
				b.onclick = () => pvShow(id);
				return b;
			}) : []));
		}
		$("pvPrev").hidden = $("pvNext").hidden = ids.length < 2;
		Object.keys(cards).forEach(id => cards[id].pvTile.classList.toggle("pv-off", id !== act));
	}
	$("pvPrev").addEventListener("click", () => pvStep(-1));
	$("pvNext").addEventListener("click", () => pvStep(1));
	document.addEventListener("keydown", e => { if (!previewOpen || /input|textarea|select/i.test(e.target.tagName)) return; if (e.key === "ArrowLeft") pvStep(-1); if (e.key === "ArrowRight") pvStep(1); });
	function updatePreviewCount() {
		const n = state.order.filter(id => state.conns[id]?.state === "live" && state.conns[id]?.preview).length;
		$("previewCount").textContent = n ? String(n) : "";
		$("pvEmpty").hidden = n > 0;
		pvSyncNav();
	}
	function setPreviewOpen(open) {
		previewOpen = open;
		$("previewModal").hidden = !open;
		state.order.forEach(id => { if (cards[id]) { cards[id].pvKey = null; renderPreview(id); } });
	}
	$("previewBtn").addEventListener("click", () => { closeWelcome(); setPreviewOpen(true); });
	$("previewClose").addEventListener("click", () => setPreviewOpen(false));
	$("previewModal").addEventListener("click", e => { if (e.target.id === "previewModal") setPreviewOpen(false); });
	document.addEventListener("keydown", e => { if (e.key === "Escape" && previewOpen && !document.fullscreenElement) setPreviewOpen(false); });

	// ---------- live preview ----------
	function stopPreview(c) {
		if (c.hls) { try { c.hls.destroy(); } catch {} c.hls = null; }
		if (c.flv) { try { c.flv.destroy(); } catch {} c.flv = null; }
		c.pv.querySelectorAll("video").forEach(v => { v.pause(); v.removeAttribute("src"); v.load(); });
		c.pv.textContent = "";
	}

	function renderPreview(id) {
		const s = state.conns[id], c = cards[id];
		if (!s || !c) return;
		const p = s.state === "live" && s.preview ? s.preview : null;
		// Videos only play while the Preview window is open (saves bandwidth on the live PC).
		const hidden = !previewOpen || id !== pvActiveId();
		c.pvBtn.style.display = "none";
		c.pvTile.hidden = !p;
		c.pvName.textContent = s.label || PLATFORMS[s.platform].label;
		c.pvSt.textContent = s.viewers != null ? "👁 " + fmtNum(s.viewers) + " penonton" : "● Live";
		updatePreviewCount();
		// Live numbers (Shopee stats) change often: update them in place instead of rebuilding the preview.
		const key = p && !hidden ? JSON.stringify({ ...p, metrics: undefined, metricsAt: undefined }) : "";
		if (key === c.pvKey) { if (p?.type === "stats" && c.pvStats) fillStats(c.pvStats, p); fillCart(c, s); return; }
		c.pvKey = key;
		stopPreview(c);
		c.pvViewers = null; c.pvStats = null;
		c.pv.hidden = !key;
		if (!key) return;
		const big = el("button", "pv-pill", "⛶");
		big.type = "button";
		big.title = "Layar penuh (Esc untuk keluar)";
		big.onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else c.pv.requestFullscreen?.().catch(() => {}); };
		const top = el("div", "pv-top"), bot = el("div", "pv-bot");
		top.appendChild(el("span", "pv-pill pv-live", "● LIVE"));
		c.pvViewers = el("span", "pv-pill", "👁 " + (s.viewers != null ? fmtNum(s.viewers) : "–"));
		c.pvViewers.title = "Penonton sekarang";
		top.append(c.pvViewers, el("span", "sp"), big);
		bot.appendChild(el("span", "sp"));
		const link = () => {
			if (p.link) {
				const a = el("a", "pv-pill", "Buka " + PLATFORMS[s.platform].label + " ↗");
				a.href = p.link; a.target = "_blank"; a.rel = "noopener";
				bot.appendChild(a);
			}
			c.pvCart = el("div", "pv-cart" + (s.platform === "shopee" ? " shp" : ""));
			c.pv.append(top, c.pvCart, bot);
			fillCart(c, s);
		};
		const sound = v => {
			const snd = el("button", "pv-pill", "🔇 Suara");
			snd.type = "button";
			snd.onclick = () => { v.muted = !v.muted; snd.textContent = v.muted ? "🔇 Suara" : "🔊 Bisukan"; v.play().catch(() => {}); };
			bot.prepend(snd);
		};
		if (p.type === "flv" && p.src && window.mpegts && mpegts.getFeatureList().mseLivePlayback) {
			const v = el("video");
			v.muted = true; v.autoplay = true; v.playsInline = true;
			c.pv.appendChild(v);
			c.flv = mpegts.createPlayer({ type: "flv", isLive: true, url: p.src }, { enableStashBuffer: false, liveBufferLatencyChasing: true });
			c.flv.attachMediaElement(v);
			c.flv.on(mpegts.Events.ERROR, () => { stopPreview(c); c.pv.appendChild(el("div", "pv-msg", "Preview video belum bisa diputar. Chat tetap jalan normal.")); link(); });
			c.flv.load();
			v.play().catch(() => {});
			sound(v);
			link();
		} else if (p.type === "hls" && p.src) {
			const v = el("video");
			v.muted = true; v.autoplay = true; v.playsInline = true;
			c.pv.appendChild(v);
			const fail = () => { stopPreview(c); c.pv.appendChild(el("div", "pv-msg", "Preview video belum bisa diputar. Chat tetap jalan normal.")); link(); };
			if (window.Hls && Hls.isSupported()) {
				c.hls = new Hls({ liveSyncDurationCount: 2, maxBufferLength: 10, startLevel: 0 });
				let fatal = 0;
				c.hls.on(Hls.Events.ERROR, (_, d) => {
					if (!d.fatal) return;
					if (++fatal > 3) return fail();
					if (d.type === Hls.ErrorTypes.NETWORK_ERROR) setTimeout(() => c.hls && c.hls.startLoad(), 3000);
					else if (d.type === Hls.ErrorTypes.MEDIA_ERROR) c.hls.recoverMediaError();
					else fail();
				});
				c.hls.loadSource(p.src);
				c.hls.attachMedia(v);
			} else if (v.canPlayType("application/vnd.apple.mpegurl")) {
				v.src = p.src;
				v.onerror = fail;
			} else return fail();
			v.play().catch(() => {});
			sound(v);
			link();
		} else if (p.type === "iframe" && p.src) {
			const f = el("iframe");
			f.src = p.src;
			f.allow = "autoplay; encrypted-media; picture-in-picture";
			f.setAttribute("allowfullscreen", "");
			f.referrerPolicy = "no-referrer-when-downgrade";
			c.pv.appendChild(f);
			link();
		} else if (p.type === "stats") {
			if (p.src) { const bg = el("img", "pv-bg"); bg.src = p.src; bg.alt = ""; bg.referrerPolicy = "no-referrer"; c.pv.appendChild(bg); }
			c.pvStats = el("div", "pv-stats");
			c.pv.appendChild(c.pvStats);
			fillStats(c.pvStats, p);
			link();
		} else if (p.type === "image" && p.src) {
			const img = el("img", "cover");
			img.src = p.src; img.alt = ""; img.referrerPolicy = "no-referrer";
			c.pv.appendChild(img);
			link();
		} else {
			c.pv.appendChild(el("div", "pv-msg", s.platform === "shopee" ? "Shopee Live tidak bisa ditonton di luar aplikasi Shopee." : "Preview video tidak tersedia untuk live ini."));
			link();
		}
	}

	// Keranjang kuning like the viewer sees it: bag with item count + the pinned product card.
	function cartFor(s) {
		if (s.platform === "tiktok") {
			const p = s.pinned;
			return { count: s.cartCount || null, item: p ? { title: p.title, price: p.price, original: p.original, promo: p.promo, no: p.no, image: p.image } : null };
		}
		if (s.platform === "shopee") {
			const it = prod.shown;
			return { count: prod.items.length || null, item: it ? { title: it.name, price: it.price, original: it.original, image: it.image, no: it.no } : null };
		}
		return null;
	}
	function fillCart(c, s) {
		if (!c.pvCart) return;
		const d = cartFor(s);
		const sig = JSON.stringify(d);
		if (c.pvCart.dataset.sig === sig) return;
		c.pvCart.dataset.sig = sig;
		c.pvCart.replaceChildren();
		if (!d || (!d.count && !d.item)) return;
		if (!d.item) return;
		// Same look as the pinned card in TikTok LIVE Manager: photo with cart number, name, promo tag, price.
		const card = el("div", "pv-pcard");
		const ph = el("div", "pv-pimg");
		if (d.item.image) { const im = el("img"); im.src = d.item.image; im.alt = ""; im.referrerPolicy = "no-referrer"; ph.appendChild(im); }
		if (d.item.no) ph.appendChild(el("span", "pv-pno", String(d.item.no)));
		card.appendChild(ph);
		const info = el("div", "pv-pinfo");
		info.appendChild(el("div", "pv-ptitle", d.item.title));
		const num = v => { const t = String(v ?? "").replace(/^rp\s?/i, ""); return /^\d+(\.\d+)?$/.test(t) && !/^rp/i.test(String(v)) ? Number(t) : /^[\d.]+$/.test(t) ? Number(t.replace(/\./g, "")) : null; };
		const pv = num(d.item.price), ov = num(d.item.original);
		const off = pv && ov && ov > pv ? Math.round((1 - pv / ov) * 100) : 0;
		info.appendChild(el("span", "pv-tag", d.item.promo || (off ? `LIVE only ${off}% off` : "📌 Sedang di-pin")));
		const pr = el("div", "pv-price");
		const price = d.item.price === "" || d.item.price == null ? "" : pv != null ? fmtRp(pv) : String(d.item.price);
		if (price) pr.appendChild(el("b", null, price));
		if (off) pr.appendChild(el("s", null, fmtRp(ov)));
		info.appendChild(pr);
		card.appendChild(info);
		if (d.count) card.appendChild(el("span", "pv-pcount", "🛍 " + d.count));
		c.pvCart.appendChild(card);
	}

	const fmtNum = n => n == null || isNaN(n) ? "–" : Number(n).toLocaleString("id-ID");
	const fmtRp = n => {
		if (n == null || isNaN(n)) return "–";
		n = Number(n);
		if (n >= 1e9) return "Rp" + (n / 1e9).toLocaleString("id-ID", { maximumFractionDigits: 2 }) + " M";
		if (n >= 1e6) return "Rp" + (n / 1e6).toLocaleString("id-ID", { maximumFractionDigits: 2 }) + " jt";
		return "Rp" + n.toLocaleString("id-ID");
	};
	const fmtPct = n => n == null || isNaN(n) ? "–" : (Number(n) * 100).toLocaleString("id-ID", { maximumFractionDigits: 1 }) + "%";
	const fmtDur = ms => { const m = Math.max(0, Math.floor(ms / 60000)); return m >= 60 ? `${Math.floor(m / 60)}j ${m % 60}m` : `${m}m`; };

	// Shopee: live numbers on top of the cover (Shopee Live has no watchable stream).
	function fillStats(box, p) {
		const m = p.metrics || {};
		box.textContent = "";
		if (p.title) box.appendChild(el("div", "pv-title", p.title));
		const grid = el("div", "st-grid");
		const tile = (val, label, hl) => { const t = el("div", "st" + (hl ? " hl" : "")); t.append(el("b", null, val), el("span", null, label)); grid.appendChild(t); };
		tile(fmtRp(m.gmv), "Penjualan (GMV)", true);
		tile(fmtNum(m.orders), "Pesanan", true);
		tile(fmtNum(m.ccu), "Penonton sekarang");
		tile(fmtNum(m.peak), "Penonton puncak");
		tile(fmtNum(m.atc), "Masuk keranjang");
		tile(fmtNum(m.views), "Total ditonton");
		box.appendChild(grid);
		const small = el("div", "st-small");
		const sm = (label, val) => { const x = el("span"); x.append(label + " ", el("b", null, val)); small.appendChild(x); };
		sm("CTR", fmtPct(m.ctr));
		sm("CO", fmtPct(m.co));
		sm("❤", fmtNum(m.likes));
		sm("💬", fmtNum(m.comments));
		if (p.startedAt) sm("Durasi", fmtDur(Date.now() - p.startedAt));
		box.appendChild(small);
		box.appendChild(el("div", "st-upd", p.metricsAt ? "Data Shopee · update " + fullTime(p.metricsAt) : "Memuat statistik Shopee…"));
	}

	function renderKpis() {
		const live = state.order.map(id => state.conns[id]).filter(s => s && s.state === "live");
		const v = live.filter(s => s.viewers != null);
		$("kpiViewers").textContent = v.length ? fmtNum(v.reduce((a, s) => a + Number(s.viewers || 0), 0)) : "–";
		$("kpiViewers").parentElement.title = v.map(s => `${s.label || PLATFORMS[s.platform].label}: ${fmtNum(s.viewers)}`).join("\n");
		$("kpiComments").textContent = fmtNum(Object.values(state.counts).reduce((a, n) => a + n, 0));
		$("kpiQuestions").textContent = fmtNum(state.questions.length);
		const gmvs = live.map(s => s.platform === "shopee" ? s.preview?.metrics?.gmv : s.platform === "tiktok" ? s.shop?.gmv : null).filter(v => v != null);
		$("kpiGmv").parentElement.hidden = !gmvs.length;
		$("kpiGmv").textContent = fmtRp(gmvs.reduce((a, v) => a + Number(v), 0));
	}

	function renderChips() {
		const box = $("chips");
		box.textContent = "";
		const mk = (value, label, iconSrc, color) => {
			const b = el("button", "chip");
			b.type = "button";
			b.setAttribute("aria-pressed", String(state.filter === value));
			if (iconSrc) { const i = el("img"); i.src = iconSrc; i.alt = ""; b.appendChild(i); }
			if (color) { const d = el("span", "pdot"); d.style.background = color; b.appendChild(d); }
			b.appendChild(document.createTextNode(label));
			b.onclick = () => { state.filter = value; renderChips(); rerenderFeed(); };
			box.appendChild(b);
		};
		mk("all", "Semua");
		const multiTikTok = tiktokIds().length > 1;
		state.order.forEach(id => {
			const s = state.conns[id];
			const label = s.platform === "tiktok" ? (s.label && s.label !== "TikTok" ? s.label : "TikTok") : PLATFORMS[s.platform].label;
			mk(id, label, PLATFORMS[s.platform].icon, s.platform === "tiktok" && multiTikTok ? colorFor(id) : "");
		});
		if (state.filter !== "all" && !state.conns[state.filter]) { state.filter = "all"; renderChips(); }
	}

	function renderSide() {
		const qBox = $("questions");
		$("qCount").textContent = state.questions.length;
		$("qTabCount").textContent = state.questions.length || "";
		if (state.questions.length) {
			qBox.textContent = "";
			state.questions.slice(-40).reverse().forEach(m => {
				const it = el("div", "qitem");
				it.appendChild(el("b", null, m.name || "Penonton"));
				it.appendChild(document.createTextNode(" " + m.text + " "));
				const where = m.platform === "tiktok" && m.account ? m.account : (PLATFORMS[m.platform]?.label || m.platform);
				it.appendChild(el("span", "t", `· ${where} ${timeStr(m.at)}`));
				qBox.appendChild(it);
			});
		}
		const tBox = $("topChatters");
		$("viewerCount").textContent = state.chatters.size + " orang";
		const top = [...state.chatters.values()].sort((a, b) => b.n - a.n).slice(0, 10);
		if (top.length) {
			tBox.textContent = "";
			top.forEach(c => {
				const r = el("div", "top");
				if (PLATFORMS[c.platform]) { const i = el("img"); i.src = PLATFORMS[c.platform].icon; i.alt = ""; r.appendChild(i); }
				r.appendChild(el("span", "n", c.name));
				if (c.platform === "tiktok" && c.account && tiktokIds().length > 1) {
					const p = el("span", "acct", c.account);
					p.style.setProperty("--acct", colorFor(c.source));
					r.appendChild(p);
				}
				r.appendChild(el("span", "c", c.n + " pesan"));
				tBox.appendChild(r);
			});
		}
	}

	function renderLive() {
		const now = Date.now();
		state.recent = state.recent.filter(t => now - t < 60000);
		const on = now - state.lastAt < 60000;
		$("liveBadge").classList.toggle("on", on && !state.paused);
		$("liveText").textContent = state.paused ? "Dijeda" : on ? "Chat masuk" : "Menunggu chat…";
		$("kpiRate").textContent = fmtNum(state.recent.length);
		renderKpis();
	}

	// ---------- intake ----------
	let sideTimer = null;
	function add(m) {
		if (state.paused) { state.pausedQueue.push(m); return; }
		ingest(m);
	}
	const seenIds = new Set();
	function ingest(m) {
		// TikTok re-sends recent comments after a reconnect/restart: show each comment once.
		if (m.id) {
			const k = m.source + "|" + m.id;
			if (seenIds.has(k)) return;
			seenIds.add(k);
			if (seenIds.size > 20000) seenIds.clear();
		}
		state.messages.push(m);
		if (state.messages.length > MAX_MESSAGES) state.messages.shift();
		if (!m.event) {
			state.counts[m.source] = (state.counts[m.source] || 0) + 1;
			state.lastAt = Date.now();
			state.recent.push(state.lastAt);
			if (m.name) {
				const k = m.source + "|" + m.name;
				const c = state.chatters.get(k) || { name: m.name, platform: m.platform, source: m.source, account: m.account, n: 0 };
				c.n++;
				state.chatters.set(k, c);
			}
			if (QUESTION_RE.test(m.text)) {
				state.questions.push(m);
				if (state.questions.length > 200) state.questions.shift();
			}
			if (cards[m.source]) {
				cards[m.source].count.firstChild.nodeValue = String(state.counts[m.source]);
				if (!cards[m.source].active) placeCards();
			}
		}
		appendToFeed(m);
		clearTimeout(sideTimer);
		sideTimer = setTimeout(renderSide, 300);
		renderLive();
	}

	function post(url, body) {
		return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
			.then(r => r.json())
			.then(r => { if (r && r.error) alert(r.error); })
			.catch(() => {});
	}

	// ---------- live connection to the local server ----------
	function listen() {
		const es = new EventSource("/events");
		es.addEventListener("init", e => {
			const d = JSON.parse(e.data);
			state.conns = {};
			(d.connections || []).forEach(c => { state.conns[c.id] = c; });
			renderCards();
			if (!state.messages.length) (d.history || []).forEach(ingest);
		});
		es.addEventListener("status", e => {
			const s = JSON.parse(e.data);
			const isNew = !state.conns[s.id];
			const labelChanged = !isNew && state.conns[s.id].label !== s.label;
			state.conns[s.id] = s;
			if (isNew || labelChanged) renderCards();
			else renderStatus(s.id);
			if (s.platform === "tiktok" && s.pinned) renderPinStatus();
		});
		es.addEventListener("removed", e => {
			const { id } = JSON.parse(e.data);
			delete state.conns[id];
			renderCards();
		});
		es.addEventListener("message", e => add(JSON.parse(e.data)));
		const shortQuoted = t => String(t).replace(/“([^”]*)”/g, (_, q) => { const w = q.replace(/[|–—-]+/g, " ").trim().split(/\s+/).filter(Boolean); return "“" + w.slice(0, 4).join(" ") + (w.length > 4 ? "…" : "") + "”"; });
		es.addEventListener("notice", e => toast(escapeHtml(shortQuoted(JSON.parse(e.data).text)), 9000));
		es.addEventListener("shopee-offer", e => {
			const d = JSON.parse(e.data);
			const t = el("div", "toast");
			t.textContent = `Link live Shopee baru terdeteksi (sesi ${d.session}). Sesi yang tersambung sekarang masih jalan. `;
			const b = el("button", "btn sm", "Ganti ke sesi baru");
			b.onclick = () => { post("/api/connect", { id: d.id, target: d.target }); t.remove(); };
			t.appendChild(b);
			$("toasts").appendChild(t);
			setTimeout(() => t.remove(), 30000);
		});
		es.addEventListener("pin", e => {
			const d = JSON.parse(e.data); prod.expected = d.expected; renderPinStatus();
			// The TikTok Pin extension (if installed in this Chrome) passes this straight to the open TikTok LIVE tab.
			if (d.tiktok) window.postMessage({ mijPinCmd: d.tiktok }, location.origin);
		});
		es.addEventListener("report", e => {
			const r = JSON.parse(e.data);
			newReports++;
			$("reportCount").textContent = String(newReports);
			toast(`Laporan <b>${escapeHtml(r.label)}</b> tersimpan (${r.comments} komentar). <a href="${r.url}" target="_blank" rel="noopener">Buka laporan</a>`, 15000);
			if (!$("reportsModal").hidden) loadReports();
		});
		es.onerror = () => { $("liveText").textContent = "Server dashboard mati — jalankan ulang"; };
		es.onopen = () => renderLive();
	}

	// ---------- controls ----------
	function applyView() {
		document.body.classList.toggle("view-all", state.view === "all");
		document.querySelectorAll("#viewSeg button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.view === state.view)));
	}
	document.querySelectorAll("#viewSeg button").forEach(b => b.addEventListener("click", () => {
		state.view = b.dataset.view;
		localStorage.setItem("view", state.view);
		applyView();
		if (state.view === "all") rerenderFeed();
	}));
	applyView();
	$("search").addEventListener("input", e => { state.search = e.target.value.trim().toLowerCase(); rerenderFeed(); });
	$("showEvents").addEventListener("change", e => { state.showEvents = e.target.checked; rerenderFeed(); });
	$("clearBtn").addEventListener("click", () => {
		state.messages = []; state.questions = []; state.chatters.clear(); state.recent = []; state.counts = {};
		$("questions").innerHTML = '<div class="muted">Belum ada pertanyaan.</div>';
		$("topChatters").innerHTML = '<div class="muted">Belum ada.</div>';
		post("/api/clear", {});
		rerenderFeed(); state.order.forEach(renderStatus); renderSide(); renderLive();
	});
	$("pauseBtn").addEventListener("click", () => {
		state.paused = !state.paused;
		$("pauseBtn").textContent = state.paused ? "▶ Lanjut" : "⏸ Jeda";
		if (!state.paused) { const q = state.pausedQueue; state.pausedQueue = []; q.forEach(ingest); }
		renderLive();
	});
	newPill.addEventListener("click", () => { toEdge(); newPill.classList.remove("show"); });
	feed.addEventListener("scroll", () => { if (atEdge()) newPill.classList.remove("show"); });
	$("newestTop").checked = state.newestTop;
	$("newestTop").addEventListener("change", e => {
		state.newestTop = e.target.checked;
		localStorage.setItem("newestTop", state.newestTop ? "1" : "0");
		rerenderFeed();
	});

	$("demoBtn").addEventListener("click", () => {
		closeWelcome();
		const tk = tiktokIds();
		const t1 = tk[0] || "tiktok1", t2 = tk[1] || tk[0] || "tiktok1";
		const acc = id => state.conns[id]?.label && state.conns[id].label !== "TikTok" ? state.conns[id].label : (id === t2 && t2 !== t1 ? "@akun_kedua" : "@akun_pertama");
		const demo = [
			{ source: t1, platform: "tiktok", name: "budi_pancing", text: "kak joran UL masih ready?" },
			{ source: "shopee", platform: "shopee", name: "sari88", text: "ongkir ke surabaya berapa kak" },
			{ source: t2, platform: "tiktok", name: "rizky.mancing", text: "reel 3000 ada warna hitam?" },
			{ source: "facebook", platform: "facebook", name: "Andi Wijaya", text: "Mantap reel-nya, halus banget" },
			{ source: t1, platform: "tiktok", name: "dimas_fishing", text: "", gift: "Rose x5" },
			{ source: t2, platform: "tiktok", name: "budi_pancing", text: "checkout 2 ya kak 🔥" },
			{ source: "facebook", platform: "facebook", name: "Rina Kusuma", text: "Bisa COD?" },
			{ source: "shopee", platform: "shopee", name: "tokopancing_id", text: "senar PE 0.8 ada warna hijau?" }
		];
		demo.forEach((d, i) => setTimeout(() => add({ avatar: "", gift: "", event: "", account: d.platform === "tiktok" ? acc(d.source) : "", ...d, at: Date.now() }), i * 450));
	});

	// ---------- reports ----------
	let newReports = 0;
	const escapeHtml = t => String(t).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

	function toast(html, ms = 8000) {
		const t = el("div", "toast");
		t.innerHTML = html;
		$("toasts").appendChild(t);
		setTimeout(() => t.remove(), ms);
	}

	function niceName(file) {
		// 2026-12-08_1930_tiktok_paradisefishingofficial.html -> "08/12/2026 19:30 · tiktok paradisefishingofficial"
		const m = file.match(/^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})_(.+?)(?:_\d+)?\.html$/);
		if (!m) return file;
		return `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]} · ${m[6].replace(/_/g, " ").replace(/-/g, ".")}`;
	}

	async function loadReports() {
		const r = await fetch("/api/reports").then(x => x.json()).catch(() => ({ reports: [], open: [] }));
		const openBox = $("openSessions"), box = $("reportsList");
		openBox.textContent = ""; box.textContent = "";
		(r.open || []).forEach(o => {
			const row = el("div", "rep open");
			row.appendChild(el("span", null, "● Sedang dicatat: "));
			row.appendChild(el("b", null, o.label));
			row.appendChild(el("span", "t", `mulai ${timeStr(o.startedAt)} · ${o.comments} komentar`));
			row.appendChild(el("span", "spacer"));
			const b = el("button", "btn", "Export sekarang");
			b.onclick = () => exportNow(o.conn);
			row.appendChild(b);
			openBox.appendChild(row);
		});
		if (!r.reports?.length) { box.appendChild(el("div", "muted", "Belum ada laporan. Laporan pertama muncul setelah live selesai.")); return; }
		r.reports.forEach(f => {
			const row = el("div", "rep");
			const a = el("a", null, niceName(f.file));
			a.href = f.url; a.target = "_blank"; a.rel = "noopener"; a.title = f.file;
			row.appendChild(a);
			row.appendChild(el("span", "t", "dibuat " + new Date(f.at).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })));
			box.appendChild(row);
		});
	}

	async function exportNow(id, extra) {
		const r = await fetch("/api/report", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(id ? { id } : extra || {}) }).then(x => x.json()).catch(() => ({ error: "Server dashboard tidak merespons" }));
		if (r.error) return toast(escapeHtml(r.error), 9000);
		toast(`Laporan sementara dibuat. <a href="${r.url}" target="_blank" rel="noopener">Buka laporan</a>`, 15000);
		window.open(r.url, "_blank");
	}

	$("reportsBtn").addEventListener("click", () => {
		newReports = 0; $("reportCount").textContent = "";
		$("reportsModal").hidden = false;
		loadReports();
	});
	$("reportsClose").addEventListener("click", () => { $("reportsModal").hidden = true; });
	$("reportsModal").addEventListener("click", e => { if (e.target.id === "reportsModal") $("reportsModal").hidden = true; });
	document.addEventListener("keydown", e => { if (e.key === "Escape") $("reportsModal").hidden = true; });
	// Export menu: everything, one platform (all its accounts), or one account.
	const PLAT_NAME = { tiktok: "TikTok", facebook: "Facebook", shopee: "Shopee" };
	const PLAT_ICON = { tiktok: "🎵", facebook: "📘", shopee: "🛍️" };
	async function openExportMenu() {
		const m = $("exportMenu");
		m.textContent = ""; m.appendChild(el("div", "xe", "Memuat live yang sedang berjalan…")); m.hidden = false;
		const r = await fetch("/api/reports").then(x => x.json()).catch(() => ({ open: [] }));
		const open = r.open || [];
		m.textContent = "";
		if (!open.length) {
			m.appendChild(el("div", "xe", "Belum ada live yang sedang tercatat. Laporan otomatis dibuat setiap live selesai — lihat 📄 Laporan."));
			return;
		}
		const item = (label, count, fn, cls) => {
			const b = el("button", cls || null); b.type = "button"; b.setAttribute("role", "menuitem");
			b.append(label); b.appendChild(el("span", "xc", count + " komentar"));
			b.onclick = () => { m.hidden = true; fn(); };
			m.appendChild(b);
		};
		const sum = list => list.reduce((a, o) => a + (o.comments || 0), 0);
		if (open.length > 1) {
			item("📦 Semua live (gabungan)", sum(open), () => exportNow(null, {}));
			m.appendChild(el("div", "xsep"));
		}
		["tiktok", "facebook", "shopee"].forEach(p => {
			const list = open.filter(o => o.platform === p);
			if (!list.length) return;
			m.appendChild(el("div", "xh", PLAT_NAME[p]));
			if (list.length > 1) item(`${PLAT_ICON[p]} Semua akun ${PLAT_NAME[p]} (${list.length})`, sum(list), () => exportNow(null, { platform: p }));
			list.forEach(o => item(`${list.length > 1 ? "" : PLAT_ICON[p] + " "}${o.label}`, o.comments || 0, () => exportNow(o.conn), list.length > 1 ? "sub" : null));
		});
	}
	$("exportBtn").addEventListener("click", e => { e.stopPropagation(); $("exportMenu").hidden ? openExportMenu() : ($("exportMenu").hidden = true); });
	document.addEventListener("click", e => { if (!e.target.closest(".xwrap")) $("exportMenu").hidden = true; });
	document.addEventListener("keydown", e => { if (e.key === "Escape") $("exportMenu").hidden = true; });

	// ---------- live cart products & pin ----------
	// Product order is the same in the Shopee, TikTok and Meta carts, so the
	// Shopee list is the reference. Pin = Shopee pinned automatically; TikTok is
	// pinned by the host and confirmed here from what TikTok reports as pinned.
	const prod = { items: [], shown: null, expected: null, filter: "", warned: {}, confirmed: {}, error: "" };
	const rupiah = n => n == null ? "" : "Rp" + Number(n).toLocaleString("id-ID");
	const norm = t => String(t || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(w => w.length > 2);
	function sameProduct(a, b) {
		const A = new Set(norm(a)), B = norm(b);
		if (!A.size || !B.length) return false;
		const hit = B.filter(w => A.has(w)).length;
		return hit / Math.min(A.size, B.length) >= 0.6;
	}

	async function loadProducts(refresh) {
		const r = await fetch("/api/products" + (refresh ? "?refresh=1" : "")).then(x => x.json()).catch(() => ({ error: "Server dashboard tidak merespons" }));
		if (r.error) { prod.error = r.error; renderProducts(); return; }
		prod.error = "";
		prod.items = r.items || [];
		prod.shown = r.shown;
		if (r.expected && (!prod.expected || r.expected.at !== prod.expected.at)) prod.expected = r.expected;
		renderProducts();
		Object.keys(cards).forEach(id => { if (state.conns[id]?.platform === "shopee") fillCart(cards[id], state.conns[id]); });
	}

	function tiktokPinState() {
		return tiktokIds().filter(id => state.conns[id]?.state === "live").map(id => {
			const c = state.conns[id];
			const ok = !!(prod.expected && c.pinned && c.pinned.at >= prod.expected.at - 120000 && (sameProduct(prod.expected.name, c.pinned.title) || (prod.expected.tiktok && sameProduct(prod.expected.tiktok, c.pinned.title))));
			return { id, label: c.label, ok, pinned: c.pinned };
		});
	}

	function renderPinStatus() {
		const boxes = [$("pinStatus"), $("pinStatusBig")];
		if (!prod.expected) {
			boxes.forEach(box => box.innerHTML = '<div class="muted">Pilih produk lalu klik <b>Pin</b>: Shopee ter-pin otomatis, TikTok dicek apakah host sudah pin produk yang sama.</div>');
			return;
		}
		const cur = el("div", "cur", `📌 #${prod.expected.no ?? "?"} ${prod.expected.name}`);
		const row = el("div", "row");
		const shopeeOk = prod.shown && String(prod.shown.id) === String(prod.expected.id);
		row.appendChild(el("span", "pchip " + (shopeeOk ? "ok" : "wait"), shopeeOk ? "Shopee ✓ ter-pin" : "Shopee ⏳"));
		tiktokPinState().forEach(t => {
			const secs = Math.round((Date.now() - prod.expected.at) / 1000);
			row.appendChild(el("span", "pchip " + (t.ok ? "ok" : "wait"), t.ok ? `${t.label} ✓ sudah pin` : `${t.label} ⏳ belum pin (${secs} dtk)`));
			const key = prod.expected.at + "|" + t.id;
			if (t.ok && !prod.confirmed[key]) {
				prod.confirmed[key] = true;
				toast(`✅ Host sudah pin <b>#${prod.expected.no} ${escapeHtml(prod.expected.name.slice(0, 50))}</b> di TikTok ${escapeHtml(t.label)}`, 8000);
			}
			if (!t.ok && secs >= 60 && !prod.warned[key]) {
				prod.warned[key] = true;
				toast(`⚠️ Sudah 1 menit, host <b>belum pin #${prod.expected.no}</b> di TikTok ${escapeHtml(t.label)}. Ingatkan host!`, 15000);
			}
		});
		const fbr = prod.fb;
		const fbChip = el("span", "pchip " + (fbr?.ok ? "ok" : fbr?.error ? "wait" : "off"),
			fbr?.ok ? "Facebook ✓ link produk dikomentari" : fbr?.error ? "Facebook ✗ gagal komentar" : fbr?.offline ? "Facebook: tidak live" : "Facebook: link produk dikomentari saat pin");
		fbChip.title = fbr?.error || "Facebook tidak punya fitur pin produk. Saat Page live, dashboard otomatis mengomentari nama + link Shopee produk yang di-pin.";
		row.appendChild(fbChip);
		boxes.forEach(box => { box.textContent = ""; box.appendChild(cur.cloneNode(true)); box.appendChild(row.cloneNode(true)); });
	}

	// Search: every word typed must appear in the name (or be the cart number).
	// "12" or "#12" puts product no. 12 first; "pe 8" finds "PE ... X8 ... 8 Braid".
	const fold = t => String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
	function searchProducts(q) {
		const words = fold(q).replace(/#/g, " ").split(/\s+/).filter(Boolean);
		const isShown = it => prod.shown && String(prod.shown.id) === String(it.id);
		if (!words.length) {
			// Pinned product on top so the current one is always visible.
			return prod.items.slice().sort((a, b) => isShown(b) - isShown(a));
		}
		const out = [];
		prod.items.forEach((it, i) => {
			const name = fold(it.name), no = String(it.no ?? ""), toks = name.split(/[^a-z0-9]+/);
			let score = 0;
			for (const w of words) {
				const atStart = toks.some(t => t.startsWith(w));
				if (/^\d+$/.test(w) && w === no) score += 100;
				else if (atStart) score += 10;
				// Short letters ("pe", "ul") only count at the start of a word, so "pe" doesn't hit "SuPEr".
				else if (name.includes(w) && (w.length > 2 || /\d/.test(w))) score += 4;
				else return;
			}
			out.push({ it, score, i });
		});
		return out.sort((a, b) => b.score - a.score || a.i - b.i).map(x => x.it);
	}
	function highlight(text, q) {
		const words = fold(q).replace(/#/g, " ").split(/\s+/).filter(w => w.length > 1);
		const frag = document.createDocumentFragment();
		if (!words.length) { frag.append(text); return frag; }
		const f = fold(text), marks = new Array(text.length).fill(false);
		words.forEach(w => { let i = f.indexOf(w); while (i >= 0) { for (let k = i; k < i + w.length; k++) marks[k] = true; i = f.indexOf(w, i + w.length); } });
		let i = 0;
		while (i < text.length) {
			let j = i; while (j < text.length && marks[j] === marks[i]) j++;
			const part = text.slice(i, j);
			frag.append(marks[i] ? el("mark", null, part) : part);
			i = j;
		}
		return frag;
	}

	function tiktokCoverMsg(c, it) {
		let t = c.ready.length ? ` TikTok ${c.ready.map(escapeHtml).join(", ")}: ekstensi sedang pin…` : "";
		if (c.missing.length) t += ` <br>⚠️ ${c.missing.map(a => "<b>" + escapeHtml(a) + "</b>").join(", ")}: ekstensi TikTok belum aktif di akun ini — host pin <b>#${it.no}</b> manual.`;
		return t;
	}
	async function pinItem(it, b) {
		const label = b.textContent;
		document.querySelectorAll(".pinbtn").forEach(x => x.disabled = true);
		b.textContent = "Mem-pin…";
		const r = await fetch("/api/products/pin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ item_id: it.id }) }).then(x => x.json()).catch(() => ({ error: "Server dashboard tidak merespons" }));
		document.querySelectorAll(".pinbtn").forEach(x => x.disabled = false);
		b.textContent = label;
		if (r.error) return toast(escapeHtml(r.error), 9000);
		prod.expected = r.expected;
		prod.fb = r.fb || null;
		const fbMsg = !r.fb || r.fb.offline ? "" : r.fb.ok ? " Facebook: Page sudah komentar produk ini." : ` <br>Facebook gagal komentar: ${escapeHtml(r.fb.error)}`;
		const ttMsg = r.tiktokUnpaired ? ` <br>⚠️ TikTok <b>tidak di-pin</b>: #${it.no} belum dipasangkan dengan produk TikTok. Pasangkan di Pin produk → Perbesar → 🔗 Cocokkan TikTok, atau host pin manual.` : r.tiktokSkip ? " TikTok: produk ini ditandai tidak ada di TikTok." : r.tiktokExt || r.tiktokCover?.ready?.length ? " TikTok: ekstensi sedang pin…" : ` Host: pin <b>#${it.no}</b> juga di TikTok (ekstensi TikTok belum aktif).`;
		toast(`📌 #${it.no} di-pin di Shopee.${ttMsg}${fbMsg}`, r.fb?.error || r.tiktokUnpaired ? 15000 : 8000);
		loadProducts();
	}

	function productImg(it, cls) {
		if (!it.image) return el("div", cls || "noimg");
		const im = el("img"); im.src = it.image; im.alt = ""; im.loading = "lazy"; im.referrerPolicy = "no-referrer";
		return im;
	}
	function priceLine(it) {
		const pp = el("div", "pp");
		pp.appendChild(el("b", null, rupiah(it.price)));
		if (it.original && it.original !== it.price) pp.append(" · normal " + rupiah(it.original));
		return pp;
	}
	function pinButton(it, shown) {
		const b = el("button", "btn primary pinbtn", shown ? "📌 Pin lagi" : "📌 Pin");
		b.type = "button";
		b.onclick = () => pinItem(it, b);
		return b;
	}

	var pinBigOpen = false;
	function renderProducts() {
		const list = $("prodList"), grid = $("pinGrid");
		const countTxt = prod.items.length ? prod.items.length + " produk" : "";
		$("prodCount").textContent = countTxt;
		$("pinModalCount").textContent = countTxt ? "· " + countTxt : "";
		const keepScroll = [list.scrollTop, grid.scrollTop];
		list.textContent = ""; grid.textContent = "";
		if (prod.error) { list.appendChild(el("div", "muted", prod.error)); grid.appendChild(el("div", "pm-empty", prod.error)); renderPinStatus(); return; }
		const isShown = it => prod.shown && String(prod.shown.id) === String(it.id);

		const items = searchProducts(prod.filter);
		if (!items.length) list.appendChild(el("div", "muted", prod.items.length ? `Tidak ada produk cocok dengan “${prod.filter}”.` : "Belum ada produk di keranjang Shopee."));
		items.forEach(it => {
			const shown = isShown(it);
			const row = el("div", "prod" + (shown ? " shown" : ""));
			row.appendChild(el("span", "no", it.no ?? ""));
			row.appendChild(productImg(it));
			const pn = el("div", "pn");
			const nm = el("div"); nm.appendChild(highlight(it.name, prod.filter)); pn.appendChild(nm);
			const pp = priceLine(it);
			if (shown) pp.prepend(el("span", "nowtag", "● Sedang di-pin · "));
			pn.appendChild(pp);
			row.appendChild(pn);
			row.appendChild(pinButton(it, shown));
			list.appendChild(row);
		});

		if (pinBigOpen) {
			const big = searchProducts(prod.bigFilter || "");
			if (!big.length) grid.appendChild(el("div", "pm-empty", prod.items.length ? `Tidak ada produk cocok dengan “${prod.bigFilter}”.` : "Belum ada produk di keranjang Shopee."));
			big.forEach(it => {
				const shown = isShown(it);
				const card = el("div", "pm-card" + (shown ? " shown" : ""));
				card.appendChild(productImg(it));
				card.appendChild(el("span", "no", "#" + (it.no ?? "")));
				if (shown) card.appendChild(el("span", "nowtag", "● Sedang di-pin"));
				const body = el("div", "pmb");
				const nm = el("div", "pmn"); nm.title = it.name; nm.appendChild(highlight(it.name, prod.bigFilter || "")); body.appendChild(nm);
				body.appendChild(priceLine(it));
				body.appendChild(pinButton(it, shown));
				card.appendChild(body);
				grid.appendChild(card);
			});
		}
		[list.scrollTop, grid.scrollTop] = keepScroll;
		renderPinStatus();
	}

	function setPinBig(open) {
		pinBigOpen = open;
		$("pinModal").hidden = !open;
		if (open) {
			closeWelcome();
			$("pinSearchBig").value = prod.filter || "";
			prod.bigFilter = prod.filter || "";
			renderProducts();
			$("pinGrid").scrollTop = 0;
			setTimeout(() => $("pinSearchBig").focus(), 30);
		} else renderProducts();
	}
	$("pinBigBtn").onclick = () => setPinBig(true);
	$("pinClose").onclick = () => setPinBig(false);
	$("pinModal").addEventListener("click", e => { if (e.target.id === "pinModal") setPinBig(false); });
	$("pinSearchBig").addEventListener("input", e => { prod.bigFilter = e.target.value.trim(); renderProducts(); $("pinGrid").scrollTop = 0; });
	$("prodSearch").addEventListener("input", e => { prod.filter = e.target.value.trim(); renderProducts(); $("prodList").scrollTop = 0; });
	document.addEventListener("keydown", e => {
		if (e.key === "Escape" && pinBigOpen) { if (e.target.id === "pinSearchBig" && e.target.value) { e.target.value = ""; prod.bigFilter = ""; renderProducts(); } else setPinBig(false); return; }
		// "/" jumps to the product search from anywhere (not while typing elsewhere).
		if (e.key === "/" && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "")) {
			e.preventDefault();
			(pinBigOpen ? $("pinSearchBig") : $("prodSearch")).focus();
		}
	});
	// ---------- Shopee SKU ↔ TikTok product pairing ----------
	const map = { data: null, filter: "", onlyTodo: false };
	async function loadMap(post) {
		const r = await fetch("/api/product-map", post ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(post) } : {}).then(x => x.json()).catch(() => null);
		if (!r || r.error) return toast(escapeHtml(r?.error || "Server dashboard tidak merespons"), 8000);
		map.data = r;
		const todo = r.tiktok.length || r.pairs.some(p => p.source === "manual") ? r.pairs.filter(p => p.source !== "manual").length : 0;
		$("mapTodo").textContent = todo ? String(todo) : "";
		$("mapOpenBtn2").textContent = todo ? `🔗 Shopee↔TikTok (${todo} belum)` : "🔗 Shopee↔TikTok";
		if (!$("mapModal").hidden) renderMap();
	}
	function renderMap() {
		const d = map.data, list = $("mapList");
		list.textContent = "";
		const age = d.tiktokAt ? Math.round((Date.now() - d.tiktokAt) / 60000) : null;
		$("mapInfo").textContent = d.tiktok.length ? `Daftar TikTok: ${d.tiktok.length} produk (diambil ekstensi ${age < 1 ? "barusan" : age + " menit lalu"}).` : "";
		const dl = $("ttList"); dl.textContent = "";
		if (!d.tiktok.length && !d.pairs.some(p => p.source === "manual")) {
			list.appendChild(el("div", "pm-empty", "Daftar produk TikTok belum ada. Buka halaman Pengelola LIVE TikTok (yang ada tombol Pin) di Chrome PC live yang sudah terpasang ekstensi versi terbaru — daftar produknya terkirim ke sini otomatis."));
			return;
		}
		if (!d.shopee.length) { list.appendChild(el("div", "pm-empty", "Daftar produk Shopee belum ada. Sambungkan live Shopee dulu.")); return; }
		const byId = new Map(d.pairs.map(p => [String(p.id), p]));
		const f = fold(map.filter);
		d.shopee.forEach(it => {
			const p = byId.get(String(it.id)) || { source: "none", tiktok: "" };
			if (map.onlyTodo && p.source === "manual") return;
			if (f && !fold(it.name + " " + it.no + " " + p.tiktok).includes(f)) return;
			const row = el("div", "mrow");
			row.appendChild(el("div", "no", "#" + (it.no ?? "")));
			row.appendChild(productImg(it));
			const sn = el("div", "sn", it.name); sn.title = it.name; row.appendChild(sn);
			const sel = el("select");
			const opt = (v, t) => { const o = el("option", null, t); o.value = v; sel.appendChild(o); return o; };
			opt("__none", p.source === "none" ? "— pilih produk TikTok —" : "— belum dipasangkan —");
			opt("__skip", "✕ Tidak ada di TikTok (jangan pin)");
			d.tiktok.forEach(t => opt(t, t));
			if (p.source === "manual" && p.tiktok && !d.tiktok.includes(p.tiktok)) opt(p.tiktok, p.tiktok + (p.sku ? `  [SKU ${p.sku}]` : ""));
			// Only confirmed pairs are selected; a suggestion stays a suggestion until clicked.
			sel.value = p.source === "manual" ? (p.tiktok || "__skip") : "__none";
			sel.onchange = () => loadMap({ item_id: it.id, tiktok: sel.value === "__none" ? null : sel.value === "__skip" ? "" : sel.value });
			const cell = el("div");
			cell.appendChild(sel);
			if (p.source === "auto") {
				const h = el("div", "hint");
				h.append("Saran: "); h.appendChild(el("b", null, p.tiktok)); h.append(" — cek dulu, lalu klik Pakai.");
				cell.appendChild(h);
			}
			row.appendChild(cell);
			const acc = el("div", "acc");
			if (p.source === "manual" && p.via === "sku") {
				const n = (p.tiktokNames || []).length;
				const tg = el("span", "mtag sku", n > 1 ? `✓ SKU · ${n} listing` : "✓ SKU");
				tg.title = "Kode SKU: " + p.sku + (n > 1 ? "\nListing TikTok dengan SKU sama (yang di-pin = yang ada di keranjang live TikTok):\n• " + p.tiktokNames.join("\n• ") : "");
				acc.appendChild(tg);
			} else if (p.source === "manual") acc.appendChild(el("span", "mtag " + (p.tiktok ? "manual" : "skip"), p.tiktok ? "✓ Pasti" : "Tidak di TikTok"));
			else {
				acc.appendChild(el("span", "mtag auto", "Belum dipasangkan"));
				if (p.source === "auto") {
					const ok = el("button", "btn sm", "Pakai saran"); ok.type = "button";
					ok.onclick = () => loadMap({ item_id: it.id, tiktok: p.tiktok });
					acc.appendChild(ok);
				}
			}
			row.appendChild(acc);
			list.appendChild(row);
		});
		if (!list.children.length) list.appendChild(el("div", "pm-empty", "Tidak ada yang cocok dengan filter."));
	}
	$("impRun").onclick = async () => {
		const shopee = $("impShopee").value, tiktok = $("impTiktok").value;
		if (!shopee.trim() || !tiktok.trim()) return ($("impMsg").textContent = "Isi dua kotaknya dulu.");
		$("impMsg").textContent = "Mencocokkan…"; $("impReport").textContent = "";
		const r = await fetch("/api/product-map/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shopee, tiktok }) }).then(x => x.json()).catch(() => ({ error: "Server dashboard tidak merespons" }));
		if (r.error) return ($("impMsg").textContent = "❌ " + r.error);
		$("impMsg").textContent = `✓ ${r.paired} produk Shopee dipasangkan lewat SKU (dari ${r.shopeeCount} produk Shopee, ${r.tiktokCount} produk TikTok).`;
		const rep = $("impReport");
		const section = (title, arr) => { if (!arr.length) return; rep.appendChild(el("div", null, `${title} (${arr.length}):`)); const ul = el("ul"); arr.slice(0, 200).forEach(x => ul.appendChild(el("li", null, x))); rep.appendChild(ul); };
		section("⚠️ Bentrok — satu SKU Shopee cocok ke lebih dari satu produk TikTok, tidak dipasangkan", r.conflict);
		section("Tidak ketemu di TikTok (kode SKU-nya tidak ada di export TikTok)", r.noMatch);
		section("Produk Shopee tanpa kode SKU", r.noSku);
		if (r.tiktokNoName) rep.appendChild(el("div", null, `⚠️ ${r.tiktokNoName} produk TikTok tanpa nama di export — pastikan kolom nama produk ikut ter-copy.`));
		$("impShopee").value = ""; $("impTiktok").value = "";
		loadMap();
	};
	const openMap = () => { $("mapModal").hidden = false; if (map.data) renderMap(); loadMap(); };
	$("mapOpenBtn").onclick = openMap;
	$("mapOpenBtn2").onclick = openMap;
	$("mapClose").onclick = () => { $("mapModal").hidden = true; };
	$("mapModal").addEventListener("click", e => { if (e.target.id === "mapModal") $("mapModal").hidden = true; });
	$("mapSearch").addEventListener("input", e => { map.filter = e.target.value.trim(); renderMap(); });
	$("mapOnlyTodo").addEventListener("change", e => { map.onlyTodo = e.target.checked; renderMap(); });
	document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("mapModal").hidden) { e.stopImmediatePropagation(); $("mapModal").hidden = true; } }, true);
	loadMap();
	setInterval(() => { if (!$("mapModal").hidden || !map.data?.tiktok?.length) loadMap(); }, 30000);

	// Right column: one tab at a time so the product cart gets the full height.
	function setSideTab(t) {
		document.querySelectorAll(".stab").forEach(b => b.classList.toggle("on", b.dataset.tab === t));
		document.querySelectorAll(".side [data-pane]").forEach(p => p.hidden = p.dataset.pane !== t);
		try { localStorage.setItem("side-tab", t); } catch {}
	}
	document.querySelectorAll(".stab").forEach(b => b.onclick = () => setSideTab(b.dataset.tab));
	setSideTab(localStorage.getItem("side-tab") || "prod");
	setInterval(() => loadProducts(), 8000);
	setInterval(renderPinStatus, 5000);
	loadProducts();


	// ---------- Shopee: auto-connect from a copied live link ----------
	// Shopee has no API to find the live that is running, so the dashboard watches
	// the clipboard: copy the live link and it connects by itself.
	const SHOPEE_LINK_RE = /https?:\/\/\S*(?:shopee\.co\.id|shp\.ee|shope\.ee)\S*/i;
	const sidOf = t => String(t || "").match(/session(?:_id)?[=/](\d+)/i)?.[1] || "";
	let clipBusy = false, clipHinted = false;
	async function checkClipboard() {
		if (serverWatchesShopee !== false) return; // the server reads this computer's clipboard itself
		if (clipBusy || !document.hasFocus() || !navigator.clipboard?.readText) return;
		clipBusy = true;
		try {
			const text = (await navigator.clipboard.readText()).trim().slice(0, 500);
			const link = text.match(SHOPEE_LINK_RE)?.[0] || "";
			if (!link || link === localStorage.getItem("shopeeClip")) return;
			const sid = sidOf(link);
			if (!sid && !/shp\.ee|shope\.ee/i.test(link)) return; // a Shopee link, but not a live
			localStorage.setItem("shopeeClip", link);
			const c = Object.values(state.conns).find(x => x.platform === "shopee");
			if (!c) return;
			if (sid && sid === sidOf(c.target) && c.state !== "off") return;
			const busy = c.state === "live" || c.state === "connecting";
			if (busy) {
				// Never switch away from a running live by itself: ask first.
				const t = el("div", "toast");
				t.innerHTML = `Link live Shopee baru terdeteksi${sid ? " (sesi " + sid + ")" : ""}. Sesi yang tersambung sekarang masih jalan. `;
				const b = el("button", "btn sm", "Ganti ke sesi baru");
				b.onclick = () => { post("/api/connect", { id: c.id, target: link }); t.remove(); };
				t.appendChild(b);
				$("toasts").appendChild(t);
				setTimeout(() => t.remove(), 30000);
				return;
			}
			post("/api/connect", { id: c.id, target: link });
			toast(`🔗 Link live Shopee terdeteksi${sid ? " (sesi " + sid + ")" : ""} — tersambung otomatis.`, 9000);
		} catch {
			if (!clipHinted) { clipHinted = true; toast("Supaya link live Shopee tersambung otomatis, izinkan dashboard membaca clipboard (ikon 🔒 di address bar → Clipboard → Allow).", 12000); }
		} finally { clipBusy = false; }
	}
	window.addEventListener("focus", checkClipboard);
	document.addEventListener("visibilitychange", () => { if (!document.hidden) checkClipboard(); });
	setInterval(checkClipboard, 4000);

	rerenderFeed();
	listen();
	setInterval(renderLive, 5000);

	// Latar terang / gelap, diingat per browser (juga dipakai halaman SOP).
	function applyTheme(t) {
		if (t === "light") document.documentElement.dataset.theme = "light";
		else delete document.documentElement.dataset.theme;
		$("themeBtn").textContent = t === "light" ? "🌙" : "☀️";
		$("themeBtn").title = t === "light" ? "Ganti ke latar gelap" : "Ganti ke latar terang";
	}
	applyTheme(localStorage.getItem("theme") || "dark");
	$("themeBtn").onclick = () => {
		const t = document.documentElement.dataset.theme === "light" ? "dark" : "light";
		localStorage.setItem("theme", t);
		applyTheme(t);
	};
})();
