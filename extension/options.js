import { DEFAULTS, loadSettings } from "./shared/config.js";

async function fill() {
  const s = await loadSettings();
  document.getElementById("appBaseUrl").value = s.appBaseUrl;
  document.getElementById("batchSize").value = String(s.batchSize);
  document.getElementById("autoClaim").checked = s.autoClaim;
}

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
  document.getElementById("msg").textContent = "Saved.";
  fill();
});

fill();