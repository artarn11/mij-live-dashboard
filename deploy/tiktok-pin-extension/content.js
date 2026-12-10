// Runs on TikTok LIVE pages (LIVE Manager / Seller Center / TikTok Studio).
// When the dashboard pins a product, find the same product in this page's product list and click its Pin button.
(() => {
	if (window.__mijTikTokPin) return;
	// Only TikTok / TikTok Shop / Tokopedia seller pages (any subdomain or country domain).
	if (!/(^|\.)(tiktok|tiktokshop|tiktokglobalshop|tokopedia|bytedance|byteoversea|tiktokv)\.[a-z.]+$/i.test(location.hostname)) return;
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
	// Model numbers decide: "X8" vs "X12" or "150m" vs "300m" are different products.
	const modelTokens = s => [...tokens(s)].filter(w => /\d/.test(w));
	function matchScore(a, b) {
		let sc = similarity(a, b);
		const A = modelTokens(a), B = new Set(modelTokens(b));
		const shared = A.filter(w => B.has(w)).length;
		const conflict = A.some(w => /^x\d+$/.test(w)) && [...B].some(w => /^x\d+$/.test(w)) && !A.some(w => /^x\d+$/.test(w) && B.has(w));
		if (conflict) sc -= 0.5;
		sc += 0.08 * shared;
		return sc;
	}

	function productRows() {
		const found = pinButtons(), btns = found.map(x => x.b);
		const rows = [];
		for (const btn of btns) {
			let row = btn.parentElement;
			for (let i = 0; i < 10 && row && row !== document.body; i++) {
				const inside = btns.filter(b => row.contains(b)).length;
				if (inside > 1) break;
				const text = ownText(row).replace(ownText(btn), " ").trim();
				if (text.length > 12) { rows.push({ btn, row, text, title: titleOf(row, btn) || text, pinned: found.find(x => x.b === btn).kind === "unpin" }); break; }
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
		let best;
		if (cmd.target) {
			// Paired in the dashboard (Shopee SKU ↔ TikTok product): pin exactly that product.
			const t = norm(cmd.target);
			best = rows.find(r => norm(r.title) === t) || rows.map(r => ({ ...r, score: similarity(cmd.target, r.title) })).sort((a, b) => b.score - a.score).find(r => r.score >= 0.7);
			if (!best) return { ok: false, error: `produk pasangan “${cmd.target.slice(0, 60)}” tidak ada di daftar produk LIVE TikTok` };
		} else {
			const scored = rows.map(r => ({ ...r, score: matchScore(cmd.name, r.title) })).sort((a, b) => b.score - a.score);
			best = scored[0];
			if (best.score < 0.45) return { ok: false, error: `produk belum dipasangkan dan nama tidak mirip (paling mirip: “${best.title.slice(0, 80)}”). Pasangkan di dashboard: Pin produk → Perbesar → 🔗 Cocokkan TikTok` };
		}
		const label = best.title.slice(0, 80);
		if (best.pinned) return { ok: true, matched: label, already: true };
		realClick(best.btn);
		await new Promise(r => setTimeout(r, 1500));
		// Pinned now? Some pages swap the button to "Unpin", others show a confirm dialog.
		const confirm = clickables().find(b => /^\s*(konfirmasi|confirm|ok|ya|pin)\s*$/i.test(ownText(b)) && b.closest('[role="dialog"], [class*="modal" i], [class*="dialog" i], [class*="popover" i]'));
		if (confirm) { realClick(confirm); await new Promise(r => setTimeout(r, 1000)); }
		return { ok: true, matched: label, score: Math.round(best.score * 100) / 100 };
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
