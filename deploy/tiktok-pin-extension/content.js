// Runs on TikTok LIVE pages (LIVE Manager / Seller Center / TikTok Studio).
// When the dashboard pins a product, find the same product in this page's product list and click its Pin button.
(() => {
	if (window.__mijTikTokPin) return;
	window.__mijTikTokPin = true;

	const PIN_RE = /^\s*(pin|pin produk|sematkan|semat|tampilkan|show)\s*$/i;
	const UNPIN_RE = /^\s*(unpin|lepas(kan)?( sematan| pin)?|batal(kan)? (pin|sematan)|hapus sematan|pinned|disematkan|sedang disematkan)\s*$/i;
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
	const clickables = () => [...document.querySelectorAll('button, [role="button"], a, [class*="button" i], [class*="btn" i]')].filter(visible);

	// Each Pin/Unpin button and the product "row" around it (the closest ancestor holding exactly one such button).
	function productRows() {
		const btns = clickables().filter(b => { const t = ownText(b); return t.length < 30 && (PIN_RE.test(t) || UNPIN_RE.test(t)); });
		const rows = [];
		for (const btn of btns) {
			let row = btn.parentElement;
			for (let i = 0; i < 10 && row && row !== document.body; i++) {
				const inside = btns.filter(b => row.contains(b)).length;
				if (inside > 1) break;
				const text = ownText(row).replace(ownText(btn), " ").trim();
				if (text.length > 12) { rows.push({ btn, row, text, pinned: UNPIN_RE.test(ownText(btn)) }); break; }
				row = row.parentElement;
			}
		}
		return rows;
	}

	function realClick(el) {
		el.scrollIntoView({ block: "center" });
		const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
		const opts = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 };
		["pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach(type =>
			el.dispatchEvent(type.startsWith("pointer") ? new PointerEvent(type, { ...opts, pointerType: "mouse", isPrimary: true }) : new MouseEvent(type, opts)));
	}

	async function pin(cmd) {
		const rows = productRows();
		if (!rows.length) return { ok: false, error: "daftar produk dengan tombol Pin tidak terlihat di halaman TikTok" };
		const scored = rows.map(r => ({ ...r, score: similarity(cmd.name, r.text) })).sort((a, b) => b.score - a.score);
		const best = scored[0];
		const label = best.text.slice(0, 80);
		if (best.score < 0.45) return { ok: false, error: `produk tidak ketemu (paling mirip: “${label}”)` };
		if (best.pinned) return { ok: true, matched: label, already: true };
		realClick(best.btn);
		await new Promise(r => setTimeout(r, 1500));
		// Pinned now? Some pages swap the button to "Unpin", others show a confirm dialog.
		const confirm = clickables().find(b => /^\s*(konfirmasi|confirm|ok|ya|pin)\s*$/i.test(ownText(b)) && b.closest('[role="dialog"], [class*="modal" i], [class*="dialog" i], [class*="popover" i]'));
		if (confirm) { realClick(confirm); await new Promise(r => setTimeout(r, 1000)); }
		return { ok: true, matched: label, score: Math.round(best.score * 100) / 100 };
	}

	let busy = false, lastPageNote = 0;
	const started = Date.now();
	async function tick() {
		if (busy) return;
		if (!productRows().length) { // only tabs that show a product list take part
			if (Date.now() - lastPageNote > 10000) { lastPageNote = Date.now(); chrome.runtime.sendMessage({ type: "page" }).catch(() => {}); }
			return;
		}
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
	setInterval(tick, 2000);

	// For testing on any page: window.postMessage({ mijTestPin: "nama produk" }, "*")
	window.addEventListener("message", async e => { if (e.data?.mijTestPin) console.log("[MIJ pin]", await pin({ name: e.data.mijTestPin })); });
	window.__mijPin = pin;
	window.__mijRows = productRows;
})();
