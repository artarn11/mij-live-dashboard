// Runs on TikTok LIVE pages (LIVE Manager / Seller Center / TikTok Studio).
// When the dashboard pins a product, find the same product in this page's product list and click its Pin button.
(() => {
	if (window.__mijTikTokPin) return;
	// Only TikTok / TikTok Shop / Tokopedia seller pages (any subdomain or country domain).
	if (!/(^|\.)(tiktok|tiktokshop|tiktokglobalshop|tokopedia|bytedance|byteoversea|tiktokv)\.[a-z.]+$/i.test(location.hostname)) return;
	window.__mijTikTokPin = true;

	const PIN_RE = /^\s*(pin|pin produk|sematkan|semat|tampilkan|show)\s*$/i;
	const UNPIN_RE = /^\s*(unpin|lepas(kan)?( sematan| pin)?|batal(kan)? (pin|sematan)|hapus sematan|batal(kan)? semat(kan|an)?|pinned|disematkan|sedang disematkan)\s*$/i;
	const norm = s => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
	const STOP = new Set(["dan", "untuk", "dengan", "yang", "di", "ke", "the", "and", "for", "with", "of", "pcs", "original", "ori"]);
	const tokens = s => new Set(norm(s).split(" ").filter(w => w.length > 1 && !STOP.has(w)));
	const similarity = (a, b) => {
		const A = tokens(a), B = tokens(b);
		if (!A.size || !B.size) return 0;
		let n = 0;
		A.forEach(w => { if (B.has(w)) n++; });
		return (2 * n) / (A.size + B.size);
	};
	const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
	const ownText = el => (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
	const clickables = () => [...document.querySelectorAll('button, [role="button"], a, [class*="button" i], [class*="btn" i], [class*="pin" i], [aria-label], [title], [data-e2e], [data-testid]')].filter(visible);

	// Label of a button: its text, or (icon-only buttons) its aria-label / title / test id / class name.
	const ATTR_PIN = /(^|[^a-z])(pin|sematkan|semat)([^a-z]|$)/i, ATTR_UNPIN = /(unpin|un-pin|unpinned|lepas|pinned|disematkan)/i;
	function pinKind(b) {
		const t = ownText(b);
		if (t && t.length < 30) {
			if (UNPIN_RE.test(t)) return "unpin";
			if (PIN_RE.test(t)) return "pin";
			if (t.length > 2) return null; // a button with other text
		}
		const attrs = [b.getAttribute("aria-label"), b.getAttribute("title"), b.getAttribute("data-e2e"), b.getAttribute("data-testid"),
			...String(b.getAttribute("class") || "").split(/\s+/).filter(c => /(^|[-_])pin([-_]|$)/i.test(c))].filter(Boolean).join(" ");
		if (!attrs) return null;
		if (ATTR_UNPIN.test(attrs)) return "unpin";
		if (ATTR_PIN.test(attrs)) return "pin";
		return null;
	}

	// Each Pin/Unpin button and the product "row" around it (the closest ancestor holding exactly one such button).
	function pinButtons() {
		const all = clickables().map(b => ({ b, kind: pinKind(b) })).filter(x => x.kind);
		// Keep the outermost clickable only (an icon inside a pin button is the same button).
		return all.filter(x => !all.some(y => y !== x && y.b.contains(x.b)));
	}
	// Product name inside a row: the longest line that isn't a price, stock, number or button label.
	function titleOf(row, btn) {
		const lines = String(row.innerText || "").split("\n").map(l => l.trim()).filter(l => l && l !== ownText(btn));
		const good = lines.filter(l => l.length > 6 && !/^(rp|idr|\$)|^[\d.,%\s#x×-]+$|terjual|stok|stock|sold|komisi|commission/i.test(l));
		return (good.sort((a, b) => b.length - a.length)[0] || "").slice(0, 200);
	}
	function productRows() {
		const found = pinButtons(), btns = found.map(x => x.b);
		const rows = [];
		for (const btn of btns) {
			// The row is the LARGEST ancestor that still holds only this one button: a smaller box may hold
			// only the price/stock part and miss the product name.
			let row = btn.parentElement, best = null;
			for (let i = 0; i < 12 && row && row !== document.body; i++) {
				if (btns.filter(b => row.contains(b)).length > 1) break;
				if (ownText(row).replace(ownText(btn), " ").trim().length > 12) best = row;
				row = row.parentElement;
			}
			if (best) { const text = ownText(best).replace(ownText(btn), " ").trim(); rows.push({ btn, row: best, text, title: titleOf(best, btn) || text, pinned: found.find(x => x.b === btn).kind === "unpin" }); }
		}
		return rows;
	}

	function realClick(el) {
		const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
		const opts = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 };
		["pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach(type =>
			el.dispatchEvent(type.startsWith("pointer") ? new PointerEvent(type, { ...opts, pointerType: "mouse", isPrimary: true }) : new MouseEvent(type, opts)));
	}

	// Chrome slows page timers in a tab that isn't on screen (up to once a minute), so short
	// waits go through the extension's background worker, whose timers keep running.
	const wait = ms => chrome.runtime.sendMessage({ type: "sleep", ms }).catch(() => new Promise(r => setTimeout(r, ms)));
	// The product list only renders the rows on screen: find the element that scrolls it.
	function scrollerOf(el) {
		for (let p = el?.parentElement; p && p !== document.documentElement; p = p.parentElement) {
			const oy = getComputedStyle(p).overflowY;
			if (/(auto|scroll|overlay)/.test(oy) && p.scrollHeight > p.clientHeight + 20) return p;
		}
		const se = document.scrollingElement;
		return se && se.scrollHeight > se.clientHeight + 20 ? se : null;
	}
	const lineSet = row => new Set(String(row.row.innerText || "").split("\n").map(norm).filter(Boolean));
	function matcher(cmd) {
		const names = [...new Set([cmd.target, ...(cmd.targets || [])].filter(Boolean).map(norm))];
		return r => {
			if (cmd.targetId && (r.row.outerHTML || "").includes(cmd.targetId)) return true;
			if (!names.length) return false;
			const lines = lineSet(r);
			if (names.some(n => lines.has(n)) || names.includes(norm(r.title))) return true;
			const t = norm(r.text);
			return names.some(n => n.length >= 25 && t.includes(n));   // full TikTok name inside the row
		};
	}
	// Walk the whole list top to bottom. Returns every matching product (by name) and all titles seen.
	async function scanList(match, stopOnHit = false) {
		const first = productRows()[0];
		const sc = first && scrollerOf(first.row);
		const hits = new Map(), titles = new Set();
		const look = () => productRows().forEach(r => { titles.add(r.title); if (match(r)) { const k = norm(r.title); if (!hits.has(k)) hits.set(k, { title: r.title, top: sc ? sc.scrollTop : 0 }); } });
		if (!sc) { look(); return { hits: [...hits.values()], titles: [...titles], sc }; }
		// Background tabs delay the browser's own scroll event, so fire it ourselves: the list re-renders now.
		const scrollTo = async y => { sc.scrollTop = y; sc.dispatchEvent(new Event("scroll", { bubbles: true })); (sc === document.scrollingElement ? window : sc).dispatchEvent(new Event("scroll")); await wait(220); };
		await scrollTo(0); look();
		if (stopOnHit && hits.size) return { hits: [...hits.values()], titles: [...titles], sc };
		for (let i = 0; i < 80; i++) {
			const before = sc.scrollTop;
			await scrollTo(before + Math.max(120, sc.clientHeight * 0.7));
			look();
			if (stopOnHit && hits.size) break;               // found it: no need to read the rest
			if (Math.abs(sc.scrollTop - before) < 2) break;   // reached the bottom
		}
		return { hits: [...hits.values()], titles: [...titles], sc };
	}

	async function pin(cmd) {
		if (!productRows().length) return { ok: false, error: "daftar produk dengan tombol Pin tidak terlihat di halaman TikTok" };
		// Only the TikTok product paired with this Shopee SKU (same seller SKU code). Never a guess.
		if (!cmd.target && !cmd.targetId && !cmd.targets?.length) return { ok: false, error: "produk belum dipasangkan dengan produk TikTok di dashboard" };
		const match = matcher(cmd);
		const what = `“${String(cmd.target || cmd.targets?.[0] || cmd.targetId || "").slice(0, 60)}”`;
		// Don't move the page more than needed: the host may be looking at this screen.
		const sc0 = scrollerOf(productRows()[0].row), startTop = sc0 ? sc0.scrollTop : 0;
		const restore = () => { if (sc0 && sc0.scrollTop !== startTop) { sc0.scrollTop = startTop; sc0.dispatchEvent(new Event("scroll", { bubbles: true })); } };
		const single = [...new Set([cmd.target, ...(cmd.targets || [])].filter(Boolean))].length <= 1;
		const onScreen = productRows().filter(match);
		if (single && onScreen.length === 1) {   // already visible: click without scrolling
			const r = onScreen[0], label = r.title.slice(0, 80);
			if (r.pinned) return { ok: true, matched: label, already: true };
			return await clickPin(r.btn, label);
		}
		const scan = await scanList(match, single);
		chrome.runtime.sendMessage({ type: "titles", titles: scan.titles }).catch(() => {});
		try { return await pinFromScan(scan, match, what); } finally { await wait(300); restore(); }
	}
	async function clickPin(btn, label) {
		realClick(btn);
		await wait(700);
		// Pinned now? Some pages swap the button to "Unpin", others show a confirm dialog.
		const confirm = clickables().find(b => /^\s*(konfirmasi|confirm|ok|ya|pin)\s*$/i.test(ownText(b)) && b.closest('[role="dialog"], [class*="modal" i], [class*="dialog" i], [class*="popover" i]'));
		if (confirm) { realClick(confirm); await wait(500); }
		return { ok: true, matched: label };
	}
	async function pinFromScan(scan, match, what) {
		if (!scan.hits.length) return { ok: false, error: `produk pasangan ${what} tidak ada di keranjang LIVE akun ini (dicek ${scan.titles.length} produk)` };
		if (scan.hits.length > 1) return { ok: false, error: `${scan.hits.length} produk di keranjang LIVE cocok dengan SKU ini (${scan.hits.map(h => "“" + h.title.slice(0, 40) + "”").join(", ")}) — tidak di-pin supaya tidak salah` };
		const want = norm(scan.hits[0].title);
		if (scan.sc && Math.abs(scan.sc.scrollTop - scan.hits[0].top) > 2) { scan.sc.scrollTop = Math.max(0, scan.hits[0].top); scan.sc.dispatchEvent(new Event("scroll", { bubbles: true })); await wait(250); }
		const best = productRows().find(r => norm(r.title) === want && match(r));
		if (!best) return { ok: false, error: `produk ${what} ketemu tapi tombol Pin-nya tidak bisa diklik (daftar berubah?)` };
		const label = best.title.slice(0, 80);
		if (best.pinned) return { ok: true, matched: label, already: true };
		return await clickPin(best.btn, label);
	}

	let busy = false, lastPageNote = 0;

	// Instant path: the dashboard tab relayed the command through the extension.
	chrome.runtime.onMessage.addListener((msg, sender, reply) => {
		if (msg?.type !== "pin" || !msg.cmd) return;
		if (busy || !productRows().length) { reply({ taken: false }); return; }
		(async () => {
			const claim = await chrome.runtime.sendMessage({ type: "claim", id: msg.cmd.id });
			if (!claim?.ok) return reply({ taken: false });
			busy = true;
			reply({ taken: true });
			try {
				const r = await pin(msg.cmd).catch(e => ({ ok: false, error: e.message }));
				await chrome.runtime.sendMessage({ type: "result", id: msg.cmd.id, name: msg.cmd.name, ...r });
			} finally { busy = false; }
		})();
		return true;
	});
	const started = Date.now();
	async function tick() {
		if (busy) return;
		const rows = productRows();
		if (Date.now() - lastPageNote > 5000) {
			// What this page looks like to the extension, shown in the popup.
			lastPageNote = Date.now();
			chrome.runtime.sendMessage({ type: "page", diag: {
				host: location.hostname, path: location.pathname.slice(0, 60), frame: window !== top ? "iframe" : "tab",
				rows: rows.length, buttons: pinButtons().length,
				sample: rows.slice(0, 3).map(r => r.title.slice(0, 50)),
				titles: rows.map(r => r.title),
				pinTexts: [...new Set(clickables().map(ownText).filter(t => /pin|semat/i.test(t) && t.length < 40))].slice(0, 5)
			} }).catch(() => {});
		}
		if (!rows.length) return; // only tabs that show a product list take part
		reportPinned(rows);
		busy = true;
		try {
			// The first seconds after opening the page only record the current command: a refresh never re-pins.
			const res = await chrome.runtime.sendMessage({ type: "poll", armed: Date.now() - started > 4000 });
			if (res?.cmd) {
				const r = await pin(res.cmd).catch(e => ({ ok: false, error: e.message }));
				await chrome.runtime.sendMessage({ type: "result", id: res.cmd.id, name: res.cmd.name, ...r });
			}
		} catch {} finally { busy = false; }
	}
	(async function loop() { for (;;) { try { await tick(); } catch {} await wait(1000); } })();

	// LIVE analytics panel of LIVE Manager (English or Indonesian UI).
	const STAT_LABELS = {
		gmv: /^(attributed gmv|perolehan gmv)$/i,
		sold: /^(attributed items sold|produk terjual.*|items sold)$/i,
		viewers: /^(current viewers|penonton saat ini)$/i,
		clicks: /^(product clicks|klik produk)$/i,
		ctr: /^(tap-through rate|rasio ketuk tayang)$/i,
		avgWatch: /^(avg\. viewing duration|durasi rata-rata)$/i
	};
	const VALUE_RE = /^(rp\s?)?[\d.,]+\s*(jt|rb|m|k|b|%|d|s|dtk|mnt|min)?$/i;
	function leaves(root) { return [...root.querySelectorAll("*")].filter(e => !e.children.length && (e.textContent || "").trim()); }
	function readStats() {
		const out = {}, all = leaves(document.body);
		for (const [k, re] of Object.entries(STAT_LABELS)) {
			const lab = all.find(e => re.test(e.textContent.trim().replace(/\s+/g, " ")));
			if (!lab) continue;
			let box = lab.parentElement;
			for (let i = 0; i < 3 && box; i++, box = box.parentElement) {
				const v = leaves(box).find(e => e !== lab && VALUE_RE.test(e.textContent.trim()));
				if (v) { out[k] = v.textContent.trim(); break; }
			}
		}
		return Object.keys(out).length ? out : null;
	}

	// What is pinned right now, read from LIVE Manager itself (= what viewers see): sent when it changes.
	let pinnedSig = "", pinnedAt = 0;
	function reportPinned(rows) {
		const r = rows.find(x => x.pinned);
		const lines = r ? String(r.row.innerText || "").split("\n").map(l => l.trim()).filter(Boolean) : [];
		const img = r ? [...r.row.querySelectorAll("img")].map(i => i.currentSrc || i.src).find(u => /^https:\/\//.test(u) && !/avatar|icon/i.test(u)) || "" : "";
		const m = (document.body.innerText || "").match(/(?:Buy now|Beli sekarang|Beli Sekarang)\s*\((\d+)\s*\/\s*\d+\)/);
		const item = r ? {
			title: r.title,
			price: lines.find(l => /^rp\s?[\d.,]+$/i.test(l)) || "",
			original: lines.filter(l => /^rp\s?[\d.,]+$/i.test(l))[1] || "",
			promo: lines.find(l => /\d+\s*%/.test(l) && /(off|diskon|live)/i.test(l)) || "",
			no: (lines.find(l => /^\d{1,3}$/.test(l)) || (r.row.querySelector("input")?.value || "")).slice(0, 4),
			image: img
		} : null;
		const payload = { item, count: m ? Number(m[1]) : null, stats: readStats() };
		const sig = JSON.stringify({ item, count: payload.count });
		// Pin changes go out at once; the numbers (GMV etc.) at most every 15 seconds.
		if (sig === pinnedSig && Date.now() - pinnedAt < 15000) return;
		pinnedSig = sig; pinnedAt = Date.now();
		chrome.runtime.sendMessage({ type: "pinned", ...payload }).catch(() => {});
	}

	// For testing on any page: window.postMessage({ mijTestPin: "nama produk" }, "*")
	window.addEventListener("message", async e => { if (e.data?.mijTestPin) console.log("[MIJ pin]", await pin({ name: e.data.mijTestPin, target: e.data.mijTestPin })); });
	window.__mijPin = pin;
	window.__mijRows = productRows;
})();
