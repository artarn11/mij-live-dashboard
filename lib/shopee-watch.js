import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

// Finds the Shopee live session on THIS computer, so nobody has to paste a link:
//   1. clipboard: a copied Shopee live link (Share → Copy link)
//   2. files: Shopee Live Studio logs/caches that changed recently and mention a session id
// Used by server.js when the dashboard runs on the same Mac/PC as the live,
// and runnable on its own:  node lib/shopee-watch.js --scan

const SESSION_RE = /(?:session(?:_id|id)?|sessionid)["' ]?[=:/]\s*"?(\d{6,12})/gi;
const LINK_RE = /https?:\/\/\S*(?:shopee\.co\.id|shp\.ee|shope\.ee)\S*/i;
const FILE_EXT = /^(\.(log|txt|json|ldb|xml|ini|cfg|plist)|)$/i;

export function roots() {
	const h = os.homedir();
	const list = process.platform === "darwin"
		? [path.join(h, "Library/Application Support"), path.join(h, "Library/Logs"), path.join(h, "Library/Caches")]
		: process.platform === "win32"
			? [process.env.APPDATA, process.env.LOCALAPPDATA, process.env.ProgramData, path.join(h, "Documents")]
			: [path.join(h, ".config"), path.join(h, ".cache")];
	return list.filter(d => d && fs.existsSync(d));
}

export function shopeeDirs() {
	const out = [];
	for (const r of roots()) {
		let names = [];
		try { names = fs.readdirSync(r, { withFileTypes: true }); } catch {}
		for (const d of names) if (d.isDirectory() && /shopee/i.test(d.name)) out.push(path.join(r, d.name));
	}
	return out;
}

function recentFiles(dir, since, out = [], depth = 0) {
	if (depth > 6 || out.length > 400) return out;
	let entries = [];
	try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
	for (const e of entries) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) { recentFiles(p, since, out, depth + 1); continue; }
		if (!e.isFile() || !FILE_EXT.test(path.extname(e.name))) continue;
		try { const st = fs.statSync(p); if (st.mtimeMs > since && st.size < 200e6) out.push({ file: p, mtime: st.mtimeMs }); } catch {}
	}
	return out;
}

function tail(file, bytes = 262144) {
	try {
		const fd = fs.openSync(file, "r");
		try {
			const size = fs.fstatSync(fd).size, start = Math.max(0, size - bytes);
			const buf = Buffer.alloc(size - start);
			fs.readSync(fd, buf, 0, buf.length, start);
			return buf.toString("utf8");
		} finally { fs.closeSync(fd); }
	} catch { return ""; }
}

const lastSession = text => { const m = [...text.matchAll(SESSION_RE)]; return m.length ? m[m.length - 1][1] : ""; };

export function findSessionInFiles(minutes = 20) {
	const since = Date.now() - minutes * 60000;
	const files = shopeeDirs().flatMap(d => recentFiles(d, since)).sort((a, b) => b.mtime - a.mtime).slice(0, 25);
	for (const f of files) { const s = lastSession(tail(f.file)); if (s) return { session: s, file: f.file }; }
	return null;
}

export function readClipboard() {
	const [cmd, args] = process.platform === "darwin" ? ["pbpaste", []]
		: process.platform === "win32" ? ["powershell", ["-NoProfile", "-Command", "Get-Clipboard -Raw"]]
			: [null, []];
	if (!cmd) return Promise.resolve("");
	return new Promise(resolve => execFile(cmd, args, { timeout: 4000, maxBuffer: 1e6 }, (err, out) => resolve(err ? "" : String(out || ""))));
}

export async function findInClipboard() {
	const link = (await readClipboard()).slice(0, 2000).match(LINK_RE)?.[0];
	if (!link) return null;
	const s = link.match(/session(?:_id)?[=/](\d+)/i)?.[1];
	if (s) return { session: s, link, file: "clipboard" };
	if (/shp\.ee|shope\.ee/i.test(link)) return { link, file: "clipboard" };
	return null; // a Shopee link, but not a live
}

// Calls onFound({session|link, file}) whenever something new shows up.
export function startWatch(onFound) {
	let lastClip = "", lastFile = "", stopped = false;
	const clipTimer = setInterval(async () => {
		const r = await findInClipboard();
		const key = r ? r.session || r.link : "";
		if (key === lastClip || stopped) return;
		lastClip = key; // copying something else in between, then the same link again, counts as new
		if (key) onFound(r);
	}, 3000);
	const fileTimer = setInterval(() => {
		const r = findSessionInFiles();
		if (r && r.session !== lastFile && !stopped) { lastFile = r.session; onFound(r); }
	}, 10000);
	return () => { stopped = true; clearInterval(clipTimer); clearInterval(fileTimer); };
}

// ---------- CLI: node lib/shopee-watch.js --scan ----------
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
	const dirs = shopeeDirs();
	console.log("Folder Shopee di komputer ini:");
	console.log(dirs.length ? dirs.map(d => "  " + d).join("\n") : "  (tidak ada — Shopee Live Studio belum terpasang di sini?)");
	const since = Date.now() - 3 * 3600e3;
	const files = dirs.flatMap(d => recentFiles(d, since)).sort((a, b) => b.mtime - a.mtime).slice(0, 15);
	if (files.length) {
		console.log("\nFile yang berubah 3 jam terakhir:");
		for (const f of files) { const s = lastSession(tail(f.file)); console.log(`  ${new Date(f.mtime).toLocaleTimeString("id-ID")}  ${f.file}${s ? "  <-- session " + s : ""}`); }
	}
	const c = await findInClipboard();
	console.log("\nClipboard:", c ? (c.session ? "link live Shopee, session " + c.session : "link pendek Shopee " + c.link) : "tidak ada link live Shopee");
	const f = findSessionInFiles(180);
	console.log("File    :", f ? `session ${f.session} dari ${f.file}` : "belum ketemu (jalankan lagi saat sedang live)");
}
