// Builds a self-contained HTML report (printable to PDF) from one or more
// recorded live sessions.

const PLATFORM_LABEL = { tiktok: "TikTok", facebook: "Facebook", shopee: "Shopee" };
const QUESTION_RE = /\?|\b(harga|berapa|brp|ready|stok|stock|ongkir|cod|ukuran|size|warna|kapan|link|keranjang|promo|diskon|voucher|garansi|original|ori)\b/i;
const TOPICS = [
	["Pengiriman", /\b(ongkir|kirim|dikirim|pengiriman|sampai|nyampe|ekspedisi|jne|j&?t|sicepat|anteraja|gratis ongkir|luar kota)\b/i],
	["Pembayaran / COD", /\b(cod|bayar|transfer|tf|cicil|paylater|spaylater|gopay|dana|ovo)\b/i],
	["Kualitas & garansi", /\b(ori|original|asli|kw|garansi|kualitas|awet|kuat|bagus|rusak|patah)\b/i],
	["Cara order", /\b(checkout|co|keranjang|link|order|beli|pesan|keep|etalase)\b/i],
	["Harga & promo", /\b(harga|berapa|brp|price|murah|mahal|diskon|promo|voucher|potongan|cashback|flash ?sale)\b/i],
	["Stok & varian", /\b(ready|stok|stock|sisa|habis|warna|ukuran|size|varian|tipe|type|nomor|panjang|berat|kg|lbs|pe ?\d)\b/i]
];
const STOPWORDS = new Set(("yang dan kak kakak ini itu aja ya yg gak ga nggak ngga udah sudah bisa mau apa untuk dengan buat juga lagi min bang om bro sis gan dong deh sih nih tuh kok kan banget the and you for are ada saya aku gua gue kita kami dia mas mbak pak bu bos tolong mohon terus jadi kalo kalau atau tapi sama klo udh blm belum nya pake pakai biar".split(" ")));

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = n => String(n).padStart(2, "0");
const hms = ts => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const hm = ts => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const DAYS = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const MONTHS = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
const longDate = ts => { const d = new Date(ts); return `${DAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
function duration(ms) {
	const m = Math.max(0, Math.round(ms / 60000));
	return m >= 60 ? `${Math.floor(m / 60)} jam ${m % 60} menit` : `${m} menit`;
}
const nf = n => Number(n || 0).toLocaleString("id-ID");
const accountOf = m => m.platform === "tiktok" && m.account ? m.account : PLATFORM_LABEL[m.platform] || m.platform;

function topicOf(text) {
	for (const [name, re] of TOPICS) if (re.test(text)) return name;
	return "Lainnya";
}

function minuteChart(comments, start, end) {
	const span = Math.max(1, end - start);
	const totalMin = Math.ceil(span / 60000);
	const step = totalMin > 240 ? 10 : totalMin > 120 ? 5 : totalMin > 60 ? 2 : 1; // minutes per bar
	const n = Math.max(1, Math.ceil(totalMin / step));
	const buckets = new Array(n).fill(0);
	comments.forEach(m => { const i = Math.min(n - 1, Math.floor((m.at - start) / (step * 60000))); if (i >= 0) buckets[i]++; });
	const max = Math.max(1, ...buckets);
	const W = 960, H = 220, L = 36, B = 26, T = 10;
	const bw = (W - L) / n;
	const y = v => T + (H - T - B) * (1 - v / max);
	let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Jumlah komentar per ${step} menit">`;
	[0, 0.5, 1].forEach(f => {
		const v = Math.round(max * f);
		svg += `<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" class="ax">${v}</text>`;
	});
	let peakI = buckets.indexOf(max);
	buckets.forEach((v, i) => {
		if (!v) return;
		const x = L + i * bw + Math.min(1, bw * 0.15);
		const w = Math.max(1, bw - Math.min(2, bw * 0.3));
		svg += `<rect x="${x.toFixed(1)}" y="${y(v).toFixed(1)}" width="${w.toFixed(1)}" height="${(H - B - y(v)).toFixed(1)}" rx="1.5" class="${i === peakI ? "bar peak" : "bar"}"><title>${hm(start + i * step * 60000)} · ${v} komentar</title></rect>`;
	});
	const labelEvery = Math.max(1, Math.ceil(n / 8));
	for (let i = 0; i < n; i += labelEvery) {
		svg += `<text x="${(L + i * bw + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" class="ax">${hm(start + i * step * 60000)}</text>`;
	}
	svg += "</svg>";
	return { svg, step, peakAt: start + peakI * step * 60000, peak: max };
}

/**
 * sessions: [{ platform, label, startedAt, endedAt, viewersPeak, messages: [...] }]
 * opts: { reason, generatedAt }
 */
export function buildReport(sessions, opts = {}) {
	const generatedAt = opts.generatedAt || Date.now();
	const all = sessions.flatMap(s => s.messages).sort((a, b) => a.at - b.at);
	const start = Math.min(...sessions.map(s => s.startedAt), ...(all.length ? [all[0].at] : []));
	const end = Math.max(...sessions.map(s => s.endedAt || generatedAt), ...(all.length ? [all[all.length - 1].at] : []));
	const comments = all.filter(m => !m.event && m.text);
	const gifts = all.filter(m => m.gift);
	const events = all.filter(m => m.event);
	const questions = comments.filter(m => QUESTION_RE.test(m.text));
	const multi = sessions.length > 1;
	const accounts = [...new Set(sessions.map(s => s.label))];
	const title = multi ? `Laporan Live — ${accounts.join(", ")}` : `Laporan Live — ${sessions[0].label} (${PLATFORM_LABEL[sessions[0].platform]})`;

	const people = new Map();
	all.filter(m => !m.event).forEach(m => {
		const k = accountOf(m) + "|" + m.name;
		const p = people.get(k) || { name: m.name, account: accountOf(m), comments: 0, questions: 0, gifts: 0, first: m.at, last: m.at };
		if (m.gift) p.gifts++; else p.comments++;
		if (!m.gift && QUESTION_RE.test(m.text)) p.questions++;
		p.last = m.at;
		people.set(k, p);
	});
	const top = [...people.values()].sort((a, b) => b.comments + b.gifts - (a.comments + a.gifts)).slice(0, 15);

	const byTopic = new Map();
	questions.forEach(m => { const t = topicOf(m.text); byTopic.set(t, [...(byTopic.get(t) || []), m]); });
	const topicOrder = [...byTopic.entries()].sort((a, b) => b[1].length - a[1].length);

	const words = new Map();
	comments.forEach(m => {
		new Set(m.text.toLowerCase().match(/[a-z0-9]{3,}/g) || []).forEach(w => {
			if (!STOPWORDS.has(w) && !/^\d+$/.test(w)) words.set(w, (words.get(w) || 0) + 1);
		});
	});
	const topWords = [...words.entries()].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, 24);

	// Keranjang kuning: which product was pinned when, and how many comments/questions came in while it was pinned
	const pins = all.filter(m => m.event === "pinned").map((m, i, arr) => {
		const next = arr.slice(i + 1).find(x => x.source === m.source);
		const until = next ? next.at : end;
		const during = comments.filter(c => c.source === m.source && c.at >= m.at && c.at < until);
		return { at: m.at, until, account: accountOf(m), title: m.product?.title || m.text, price: m.product?.price || "", comments: during.length, questions: during.filter(c => QUESTION_RE.test(c.text)).length };
	});
	const ev = { joined: 0, followed: 0, shared: 0 };
	events.forEach(m => { if (m.event in ev) ev[m.event]++; });
	const viewersPeak = Math.max(0, ...sessions.map(s => s.viewersPeak || 0));
	const mins = Math.max(1, (end - start) / 60000);
	const chart = minuteChart(comments, start, end);

	const tile = (label, value, note = "") => `<div class="tile"><div class="tl">${label}</div><div class="tv">${value}</div>${note ? `<div class="tn">${note}</div>` : ""}</div>`;

	const perAccount = multi ? `<section><h2>Per akun</h2><table><thead><tr><th>Akun</th><th>Platform</th><th>Mulai</th><th>Selesai</th><th class="r">Komentar</th><th class="r">Pertanyaan</th><th class="r">Gift</th><th class="r">Puncak penonton</th></tr></thead><tbody>${
		sessions.map(s => {
			const c = s.messages.filter(m => !m.event && m.text);
			return `<tr><td><b>${esc(s.label)}</b></td><td>${PLATFORM_LABEL[s.platform]}</td><td class="nw">${hm(s.startedAt)}</td><td class="nw">${s.endedAt ? hm(s.endedAt) : "masih live"}</td><td class="r">${nf(c.length)}</td><td class="r">${nf(c.filter(m => QUESTION_RE.test(m.text)).length)}</td><td class="r">${nf(s.messages.filter(m => m.gift).length)}</td><td class="r">${s.viewersPeak ? nf(s.viewersPeak) : "–"}</td></tr>`;
		}).join("")}</tbody></table></section>` : "";

	const rows = all.filter(m => !m.event).map(m => {
		const isQ = !m.gift && QUESTION_RE.test(m.text);
		const kind = m.gift ? `<span class="k gift">Gift</span>` : isQ ? `<span class="k q">${esc(topicOf(m.text))}</span>` : "";
		return `<tr${isQ ? ' class="isq"' : ""}><td class="time">${hms(m.at)}</td>${multi ? `<td>${esc(accountOf(m))}</td>` : ""}<td class="nm">${esc(m.name)}</td><td>${m.gift ? "🎁 " + esc(m.gift) : esc(m.text)}</td><td>${kind}</td></tr>`;
	}).join("");

	const csvData = all.filter(m => !m.event).map(m => [new Date(m.at).toISOString(), hms(m.at), accountOf(m), PLATFORM_LABEL[m.platform], m.name, m.gift ? "" : m.text, m.gift || "", !m.gift && QUESTION_RE.test(m.text) ? topicOf(m.text) : ""]);

	return `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(longDate(start))}</title>
<style>
:root{--text:#1d1b18;--muted:#6f6a62;--line:#e6e3de;--bg:#f7f6f3;--panel:#fff;--accent:#2457c5;--accent-bg:#eaf0fc;--warn:#a15c00;--warn-bg:#fdf1de}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
.wrap{max-width:1040px;margin:0 auto;padding:28px 24px 60px}
header{display:flex;gap:16px;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;border-bottom:2px solid var(--text);padding-bottom:16px;margin-bottom:20px}
h1{font-size:24px;margin:0 0 4px;letter-spacing:-.01em}
.sub{color:var(--muted)}
.actions{display:flex;gap:8px}
.actions button{font:inherit;border:1px solid var(--line);background:var(--panel);padding:8px 14px;border-radius:8px;cursor:pointer}
.actions button.primary{background:var(--text);color:#fff;border-color:var(--text)}
.note{background:var(--warn-bg);color:var(--warn);padding:8px 12px;border-radius:8px;margin-bottom:16px;font-size:13px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:22px}
.tile{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px 14px}
.tl{font-size:12px;color:var(--muted)}
.tv{font-size:26px;font-weight:650;font-variant-numeric:tabular-nums;line-height:1.2}
.tn{font-size:12px;color:var(--muted)}
section{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin-bottom:16px;break-inside:avoid-page}
h2{font-size:16px;margin:0 0 12px}
h2 small{font-weight:400;color:var(--muted);font-size:13px}
svg{width:100%;height:auto;display:block}
svg .bar{fill:#7a9be0}svg .bar.peak{fill:var(--accent)}
svg .grid{stroke:var(--line)}svg .ax{fill:var(--muted);font-size:11px}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.cols section{margin-bottom:0}
.topic{margin-bottom:12px}
.topic h3{font-size:13.5px;margin:0 0 4px;display:flex;justify-content:space-between}
.topic h3 span{color:var(--muted);font-weight:400}
.topic ul{margin:0;padding-left:18px;font-size:13px}
.topic li{margin:2px 0}
.topic li .t{color:var(--muted);font-variant-numeric:tabular-nums}
.words{display:flex;flex-wrap:wrap;gap:6px}
.word{background:var(--bg);border:1px solid var(--line);border-radius:999px;padding:3px 10px;font-size:13px}
.word b{font-weight:600;color:var(--accent);margin-left:4px}
table{width:100%;border-collapse:collapse;font-size:13px}
th{text-align:left;font-weight:600;color:var(--muted);font-size:12px;border-bottom:1px solid var(--line);padding:6px 8px}
td{border-bottom:1px solid var(--line);padding:6px 8px;vertical-align:top;overflow-wrap:anywhere}
.nw{white-space:nowrap}
.r{text-align:right;font-variant-numeric:tabular-nums}
td.time{font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--muted);width:76px}
td.nm{font-weight:600;white-space:nowrap;max-width:180px;overflow:hidden;text-overflow:ellipsis}
tr.isq td{background:var(--accent-bg)}
.k{font-size:11px;font-weight:600;padding:1px 7px;border-radius:999px;white-space:nowrap}
.k.q{background:var(--accent);color:#fff}.k.gift{background:var(--warn);color:#fff}
.muted{color:var(--muted)}
footer{color:var(--muted);font-size:12px;margin-top:24px;text-align:center}
@media (max-width:760px){.cols{grid-template-columns:1fr}}
@media print{
	body{background:#fff;font-size:11.5px}
	.wrap{padding:0;max-width:none}
	.actions{display:none}
	section,.tile{border-color:#ccc}
	section{padding:10px 12px}
	thead{display:table-header-group}
	tr{break-inside:avoid}
	@page{size:A4;margin:14mm 12mm}
}
</style></head><body><div class="wrap">
<header>
	<div>
		<h1>${esc(title)}</h1>
		<div class="sub">${esc(longDate(start))} · ${hm(start)}–${hm(end)} WIB · durasi ${duration(end - start)}</div>
	</div>
	<div class="actions"><button onclick="downloadCsv()">Unduh CSV</button><button class="primary" onclick="window.print()">Simpan sebagai PDF</button></div>
</header>
${opts.reason ? `<div class="note">${esc(opts.reason)}</div>` : ""}
<div class="tiles">
	${tile("Total komentar", nf(comments.length), `${(comments.length / mins).toFixed(1).replace(".", ",")} per menit`)}
	${tile("Orang yang komen", nf(new Set(comments.map(m => accountOf(m) + "|" + m.name)).size))}
	${tile("Pertanyaan pembeli", nf(questions.length), comments.length ? Math.round(questions.length / comments.length * 100) + "% dari komentar" : "")}
	${tile("Gift", nf(gifts.length))}
	${tile("Puncak penonton", viewersPeak ? nf(viewersPeak) : "–", viewersPeak ? "" : "tidak tersedia")}
	${tile("Paling ramai", comments.length ? hm(chart.peakAt) : "–", comments.length ? `${chart.peak} komentar / ${chart.step} menit` : "")}
</div>
${perAccount}
${pins.length ? `<section><h2>Produk di keranjang kuning <small>· produk yang di-pin & respon penonton selama di-pin</small></h2><table><thead><tr><th>Di-pin</th><th>Sampai</th>${multi ? "<th>Akun</th>" : ""}<th>Produk</th><th>Harga</th><th class="r">Komentar</th><th class="r">Pertanyaan</th></tr></thead><tbody>${
	pins.map(p => `<tr><td class="nw">${hm(p.at)}</td><td class="nw">${hm(p.until)}</td>${multi ? `<td>${esc(p.account)}</td>` : ""}<td>${esc(p.title)}</td><td class="nw">${esc(p.price)}</td><td class="r">${p.comments}</td><td class="r">${p.questions}</td></tr>`).join("")
}</tbody></table></section>` : ""}
<section><h2>Komentar per ${chart.step} menit <small>· batang gelap = waktu paling ramai</small></h2>${comments.length ? chart.svg : '<div class="muted">Tidak ada komentar.</div>'}</section>
<div class="cols">
<section><h2>Pertanyaan per topik <small>· ${nf(questions.length)} pertanyaan</small></h2>${
	topicOrder.length ? topicOrder.map(([t, list]) => `<div class="topic"><h3>${esc(t)} <span>${list.length}</span></h3><ul>${
		list.slice(0, 8).map(m => `<li><span class="t">${hm(m.at)}</span> <b>${esc(m.name)}</b>${multi ? ` <span class="t">(${esc(accountOf(m))})</span>` : ""}: ${esc(m.text)}</li>`).join("")
	}${list.length > 8 ? `<li class="muted">+${list.length - 8} lainnya (lihat tabel lengkap)</li>` : ""}</ul></div>`).join("") : '<div class="muted">Tidak ada pertanyaan.</div>'
}</section>
<section><h2>Paling aktif</h2>${top.length ? `<table><thead><tr><th>Nama</th>${multi ? "<th>Akun</th>" : ""}<th class="r">Komen</th><th class="r">Tanya</th><th class="r">Gift</th><th class="r">Pertama</th></tr></thead><tbody>${
	top.map(p => `<tr><td class="nm">${esc(p.name)}</td>${multi ? `<td>${esc(p.account)}</td>` : ""}<td class="r">${p.comments}</td><td class="r">${p.questions}</td><td class="r">${p.gifts}</td><td class="r">${hm(p.first)}</td></tr>`).join("")
}</tbody></table>` : '<div class="muted">Belum ada.</div>'}
<h2 style="margin-top:18px">Kata yang sering muncul</h2>${topWords.length ? `<div class="words">${topWords.map(([w, c]) => `<span class="word">${esc(w)}<b>${c}</b></span>`).join("")}</div>` : '<div class="muted">Belum cukup data.</div>'}
${ev.joined + ev.followed + ev.shared ? `<p class="muted" style="margin:14px 0 0">Aktivitas lain: ${nf(ev.joined)} masuk live · ${nf(ev.followed)} follow · ${nf(ev.shared)} share</p>` : ""}
</section>
</div>
<section style="margin-top:16px"><h2>Semua komentar <small>· ${nf(comments.length + gifts.length)} baris, urut waktu</small></h2>
${rows ? `<table><thead><tr><th>Jam</th>${multi ? "<th>Akun</th>" : ""}<th>Nama</th><th>Komentar</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="muted">Tidak ada komentar.</div>'}
</section>
<footer>Dibuat otomatis oleh Dashboard Live Chat MIJ · ${esc(longDate(generatedAt))} ${hms(generatedAt)}</footer>
</div>
<script>
const CSV=${JSON.stringify([["waktu_iso", "jam", "akun", "platform", "nama", "komentar", "gift", "topik_pertanyaan"], ...csvData]).replace(/</g, "\\u003c")};
function downloadCsv(){
	const q=v=>'"'+String(v).replace(/"/g,'""')+'"';
	const blob=new Blob(["\\ufeff"+CSV.map(r=>r.map(q).join(",")).join("\\n")],{type:"text/csv;charset=utf-8"});
	const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=document.title.replace(/[^\\w\\- ]+/g,"").trim()+".csv";a.click();
}
</script>
</body></html>`;
}
