import { loadSettings } from "./shared/config.js";

const manifest = chrome.runtime.getManifest();
const TICK_MS = 12000;

async function refreshBaseUrlBanner() {
  const settings = await loadSettings();
  const baseEl = document.getElementById("baseUrl");
  const warn = document.getElementById("localWarn");
  if (baseEl) baseEl.textContent = `Publicar: ${settings.appBaseUrl}`;
  if (warn) warn.style.display = settings.isLocal ? "block" : "none";
}

function render(state) {
  const el = document.getElementById("status");
  const err = document.getElementById("err");
  const preview = document.getElementById("preview");
  const version = document.getElementById("version");
  const confirmBox = document.getElementById("confirmBox");
  const confirmText = document.getElementById("confirmText");

  version.textContent = `v${manifest.version} · ${(state && state.build) || "…"}`;
  refreshBaseUrlBanner();

  if (!state) {
    el.textContent = "Sin estado";
    return;
  }
  const cur = state.current
    ? ` · actual ${state.current.gbp_code || state.current.ean || state.current.id}`
    : "";
  const pause = state.paused ? " · PAUSED" : "";
  const batch = state.batchRunning
    ? state.batchGapUntil
      ? " · CADENA (espera)"
      : " · CADENA"
    : "";
  el.textContent = `${state.status} · cola ${state.queueLen}${cur}${
    state.busy ? " · busy" : ""
  }${pause}${batch}`;

  const queueBtn = document.getElementById("processQueue");
  if (queueBtn) {
    queueBtn.textContent = state.batchRunning
      ? "3. Detener cadena · Ctrl+Shift+S"
      : "3. Procesar cola en cadena · Ctrl+Shift+S";
    queueBtn.classList.toggle("warn", Boolean(state.batchRunning));
  }

  preview.replaceChildren();
  if (state.queuePreview && state.queuePreview.length) {
    state.queuePreview.forEach((j, idx) => {
      const li = document.createElement("li");
      const code = j.gbp_code || j.ean || "?";
      const ean = j.ean || "—";
      const ids = `${j.tn_product_id ?? "—"}/${j.tn_variant_id ?? "—"}`;
      const line = `#${idx + 1} · ${code} · EAN ${ean} · ${ids} · job ${j.id}`;
      li.textContent = line;
      li.title = line;
      preview.appendChild(li);
    });
    if (state.queueLen > state.queuePreview.length) {
      const more = document.createElement("li");
      more.className = "meta";
      more.textContent = `… y ${state.queueLen - state.queuePreview.length} más`;
      preview.appendChild(more);
    }
  }

  if (state.pendingConfirm) {
    confirmBox.style.display = "block";
    confirmText.textContent =
      `Job ${state.pendingConfirm.id} (${state.pendingConfirm.gbp_code || state.pendingConfirm.ean})` +
      (state.pendingConfirm.via ? ` · submit ${state.pendingConfirm.via}` : "") +
      " — ¿está en la lista GBP?";
  } else {
    confirmBox.style.display = "none";
  }

  const bits = [];
  if (state.stopReason) bits.push(state.stopReason);
  if (state.lastError) bits.push(state.lastError);
  if (state.recentErrors && state.recentErrors.length > 1) {
    bits.push("— últimos —\n" + state.recentErrors.slice(-3).join("\n"));
  }
  err.textContent = bits.join("\n\n");
}

function refresh() {
  chrome.runtime.sendMessage({ type: "EXT_GET_STATE" }, (resp) => {
    if (chrome.runtime.lastError) {
      document.getElementById("err").textContent = chrome.runtime.lastError.message;
      return;
    }
    if (resp && resp.state) render(resp.state);
  });
}

function pollWhileBusy() {
  let n = 0;
  const tick = setInterval(() => {
    refresh();
    n += 1;
    if (n > 80) clearInterval(tick);
  }, 700);
}

function tickHeartbeatAndSync() {
  chrome.runtime.sendMessage({ type: "EXT_HEARTBEAT" }, () => {
    chrome.runtime.lastError;
  });
  chrome.runtime.sendMessage({ type: "EXT_SYNC_CLAIMS" }, (resp) => {
    if (chrome.runtime.lastError) return;
    if (resp && resp.ok && resp.removed > 0) refresh();
  });
}

document.getElementById("claim").addEventListener("click", () => {
  document.getElementById("err").textContent = "";
  chrome.runtime.sendMessage({ type: "EXT_CLAIM" }, (resp) => {
    if (chrome.runtime.lastError) {
      document.getElementById("err").textContent = chrome.runtime.lastError.message;
      return;
    }
    if (resp && !resp.ok) {
      document.getElementById("err").textContent = resp.error || "claim failed";
    }
    refresh();
  });
});

document.getElementById("process").addEventListener("click", () => {
  document.getElementById("err").textContent = "";
  chrome.runtime.sendMessage({ type: "EXT_PROCESS" }, (resp) => {
    if (chrome.runtime.lastError) {
      document.getElementById("err").textContent = chrome.runtime.lastError.message;
      return;
    }
    if (resp && !resp.ok) {
      document.getElementById("err").textContent = resp.error || "process failed";
    }
    refresh();
    pollWhileBusy();
  });
});

document.getElementById("processQueue").addEventListener("click", () => {
  document.getElementById("err").textContent = "";
  chrome.runtime.sendMessage({ type: "EXT_PROCESS_QUEUE" }, (resp) => {
    if (chrome.runtime.lastError) {
      document.getElementById("err").textContent = chrome.runtime.lastError.message;
      return;
    }
    if (resp && !resp.ok) {
      document.getElementById("err").textContent = resp.error || "process queue failed";
    }
    refresh();
    pollWhileBusy();
  });
});

document.getElementById("confirmOk").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "EXT_CONFIRM_SUCCESS" }, (resp) => {
    if (resp && !resp.ok) {
      document.getElementById("err").textContent = resp.error || "confirm failed";
    }
    refresh();
  });
});

document.getElementById("confirmFail").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "EXT_CONFIRM_FAIL" }, () => refresh());
});

document.getElementById("skip").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "EXT_SKIP_FAIL" }, () => refresh());
});

document.getElementById("releaseServer").addEventListener("click", () => {
  document.getElementById("err").textContent = "";
  chrome.runtime.sendMessage({ type: "EXT_RELEASE_SERVER", scope: "mine" }, (resp) => {
    if (chrome.runtime.lastError) {
      document.getElementById("err").textContent = chrome.runtime.lastError.message;
      return;
    }
    if (resp && !resp.ok) {
      document.getElementById("err").textContent = resp.error || "release failed";
    } else if (resp) {
      const skipped = resp.skipped_working
        ? ` · en proceso conservados: ${resp.skipped_working}`
        : "";
      document.getElementById("err").textContent =
        `Liberados en Publicar: ${resp.released ?? 0}${skipped}`;
    }
    refresh();
  });
});

document.getElementById("clear").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "EXT_CLEAR_QUEUE" }, () => refresh());
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "EXT_STATE") render(msg.state);
});

refresh();
setInterval(tickHeartbeatAndSync, TICK_MS);
tickHeartbeatAndSync();
