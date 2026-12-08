import crypto from "node:crypto";

// Password protection for when the dashboard runs online (VPS).
// Off when DASHBOARD_PASSWORD is empty (local use on the laptop).
// A signed cookie keeps the browser logged in for a year: one shared password, typed once per device.

const COOKIE = "mij_live";
const MAX_AGE = 365 * 86400;
const password = () => (process.env.DASHBOARD_PASSWORD || "").trim();
const secret = () => crypto.createHash("sha256").update("mij-live|" + password() + "|" + (process.env.SESSION_SECRET || "")).digest();

export const authEnabled = () => !!password();

const signTs = ts => crypto.createHmac("sha256", secret()).update(String(ts)).digest("hex");

function cookieValue(req) {
	const m = String(req.headers.cookie || "").match(new RegExp("(?:^|;\\s*)" + COOKIE + "=([^;]+)"));
	return m ? decodeURIComponent(m[1]) : "";
}

export function isLoggedIn(req) {
	if (!authEnabled()) return true;
	const [ts, sig] = cookieValue(req).split(".");
	if (!ts || !sig || Date.now() / 1000 - Number(ts) > MAX_AGE) return false;
	const want = signTs(ts);
	return sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}

export function checkPassword(input) {
	const a = crypto.createHash("sha256").update(String(input || "")).digest();
	const b = crypto.createHash("sha256").update(password()).digest();
	return authEnabled() && crypto.timingSafeEqual(a, b);
}

export function loginCookie(secure) {
	const ts = Math.floor(Date.now() / 1000);
	return `${COOKIE}=${ts}.${signTs(ts)}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}
export const logoutCookie = () => `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`;

// Slow down password guessing: 5 wrong tries per IP per 10 minutes.
const fails = new Map();
export function tooManyTries(ip) {
	const f = fails.get(ip);
	return f && f.n >= 5 && Date.now() - f.at < 600000;
}
export function noteFail(ip) {
	const f = fails.get(ip);
	fails.set(ip, f && Date.now() - f.at < 600000 ? { n: f.n + 1, at: f.at } : { n: 1, at: Date.now() });
}

export function loginPage(error = "") {
	const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
	return `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Masuk — Live Chat MIJ</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e0f11;color:#eceae6;font:15px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
form{background:#16181b;border:1px solid #2a2e34;border-radius:14px;padding:26px;width:min(340px,90vw);display:flex;flex-direction:column;gap:12px}
.logo{width:40px;height:40px;border-radius:10px;background:#f5c542;color:#1a1a1a;display:grid;place-items:center;font-weight:800;font-size:13px}
h1{font-size:17px;margin:4px 0 0}
p{margin:0;color:#9a978f;font-size:13px}
input{border:1px solid #2a2e34;background:#1c1f23;border-radius:10px;padding:10px 12px;color:#eceae6;font:inherit}
input:focus{outline:none;border-color:#5b6470}
button{border:0;background:#f5c542;color:#1a1a1a;border-radius:10px;padding:10px;font:inherit;font-weight:650;cursor:pointer}
.err{color:#fbbf24;font-size:13px}
</style></head><body>
<form method="post" action="/login">
<div class="logo">MIJ</div>
<h1>Live Chat MIJ</h1>
<p>Masukkan password dashboard.</p>
${error ? `<div class="err">${esc(error)}</div>` : ""}
<input type="password" name="password" placeholder="Password" autofocus required autocomplete="current-password">
<button type="submit">Masuk</button>
</form></body></html>`;
}
