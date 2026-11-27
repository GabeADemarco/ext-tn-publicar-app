import { DEFAULTS, isLocalAppBaseUrl, loadSettings } from "./shared/config.js";

function syncLocalWarn(url) {
  const warn = document.getElementById("localWarn");
  if (warn) warn.style.display = isLocalAppBaseUrl(url) ? "block" : "none";
}

async function fill() {
  const s = await loadSettings();
  document.getElementById("appBaseUrl").value = s.appBaseUrl;
  document.getElementById("batchSize").value = String(s.batchSize);
  document.getElementById("autoClaim").checked = s.autoClaim;
  syncLocalWarn(s.appBaseUrl);
}

document.getElementById("appBaseUrl").addEventListener("input", (event) => {
  syncLocalWarn(event.target.value);
});

document.getElementById("save").addEventListener("click", async () => {
  let batchSize = Number(document.getElementById("batchSize").value);
  if (!Number.isFinite(batchSize)) batchSize = DEFAULTS.batchSize;
  batchSize = Math.min(DEFAULTS.batchSizeMax, Math.max(1, Math.round(batchSize)));
  const appBaseUrl = String(document.getElementById("appBaseUrl").value || "")
    .trim()
    .replace(/\/$/, "");
  await chrome.storage.sync.set({
    appBaseUrl: appBaseUrl || DEFAULTS.appBaseUrl,
    batchSize,
    autoClaim: document.getElementById("autoClaim").checked,
  });
  document.getElementById("msg").textContent = isLocalAppBaseUrl(appBaseUrl)
    ? "Saved (LOCAL — claim no apunta a prod)."
    : "Saved.";
  fill();
});

fill();