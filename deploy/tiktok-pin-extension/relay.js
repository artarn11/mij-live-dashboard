// Runs on the dashboard page: when someone clicks Pin there, hand the command to the
// extension right away (the TikTok tab may be in the background, where Chrome slows its timers).
(async () => {
	const { url } = await chrome.storage.local.get({ url: "https://live.moncerindonesiajaya.com" });
	let origin = "";
	try { origin = new URL(url).origin; } catch { return; }
	if (location.origin !== origin) return;
	window.addEventListener("message", e => {
		if (e.source !== window || !e.data?.mijPinCmd) return;
		chrome.runtime.sendMessage({ type: "relay", cmd: e.data.mijPinCmd }).catch(() => {});
	});
})();
