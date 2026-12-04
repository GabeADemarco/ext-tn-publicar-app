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

function applyModeUi(state) {
  const orphanMode = state && state.workMode === "orphans";
  const title = document.getElementById("title");
  const orphanBox = document.getElementById("orphanBox");
  const processBtn = document.getElementById("process");
  const claimBtn = document.getElementById("claim");
  const radios = document.querySelectorAll('input[name="workMode"]');
  radios.forEach((el) => {
    el.checked = el.value === (orphanMode ? "orphans" : "vincular");
  });
  if (title) {
    title.textContent = orphanMode ? "TN → Limpiar huérfanos GBP" : "TN → GBP vincular";
  }
  if (orphanBox) orphanBox.style.display = orphanMode ? "block" : "none";
  if (processBtn) {
    processBtn.textContent = orphanMode
      ? "2. Procesar 1 (filtrar → borrar → verificar)"
      : "2. Procesar 1 (grilla → popup → verificar)";
  }
  if (claimBtn) {
    claimBtn.textContent = orphanMode
      ? "1. Claim lote huérfanos · Ctrl+Shift+Q"
      : "1. Claim lote (no procesa) · Ctrl+Shift+Q";
  }
  const qInput = document.getElementById("orphanQ");
  if (qInput && state && typeof state.orphanQ === "string" && document.activeElement !== qInput) {
    qInput.value = state.orphanQ;
  }
  const meta = document.getElementById("orphanMeta");
  if (meta) {
    if (orphanMode && state && state.orphanPreview) {
      const p = state.orphanPreview;
      meta.textContent =
        `Preview: ${p.total ?? "?"} · fuente ${p.source || "—"}` +
        (p.q ? ` · q="${p.q}"` : "");
    } else {
      meta.textContent = "";
    }
  }
}

function render(state) {
  const el = document.getElementById("status");
  const err = document.getElementById("err");
  const preview = document.getElementById("preview");
  const version = document.getElementById("version");
  const confirmBox = document.getElementById("confirmBox");
  const confirmText = document.getElementById("confirmText");
  const confirmOk = document.getElementById("confirmOk");
  const confirmFail = document.getElementById("confirmFail");

  version.textContent = `v${manifest.version} · ${(state && state.build) || "…"}`;
  refreshBaseUrlBanner();
  applyModeUi(state);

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
  const modeLabel = state.workMode === "orphans" ? "huérfanos" : "vincular";
  el.textContent = `${modeLabel} · ${state.status} · cola ${state.queueLen}${cur}${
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
  const orphanMode = state.workMode === "orphans";
  const list =
    orphanMode &&
    (!state.queuePreview || !state.queuePreview.length) &&
    state.orphanPreview &&
    state.orphanPreview.orphans
      ? state.orphanPreview.orphans.map((o) => ({
          id: "preview",
          gbp_code: o.gbp_code,
          gbp_description: o.gbp_description,
          tn_product_id: o.tn_product_id,
          tn_variant_id: o.tn_variant_id,
        }))
      : state.queuePreview || [];

  list.forEach((j, idx) => {
    const li = document.createElement("li");
    const code = j.gbp_code || j.ean || "?";
    const ids = `${j.tn_product_id ?? "—"}/${j.tn_variant_id ?? "—"}`;
    const desc = j.gbp_description ? ` · ${j.gbp_description}` : "";
    const line =
      j.id === "preview"
        ? `#${idx + 1} · ${code}${desc} · ${ids}`
        : `#${idx + 1} · ${code}${desc} · ${ids} · job ${j.id}`;
    li.textContent = line;
    li.title = line;
    preview.appendChild(li);
  });
  if (state.queueLen > (state.queuePreview || []).length && state.queuePreview && state.queuePreview.length) {
    const more = document.createElement("li");
    more.className = "meta";
    more.textContent = `… y ${state.queueLen - state.queuePreview.length} más`;
    preview.appendChild(more);
  }

  if (state.pendingConfirm) {
    confirmBox.style.display = "block";
    const orphanConfirm = state.pendingConfirm.kind === "orphans" || orphanMode;
    confirmText.textContent =
      `Job ${state.pendingConfirm.id} (${state.pendingConfirm.gbp_code || state.pendingConfirm.ean})` +
      (state.pendingConfirm.via ? ` · ${state.pendingConfirm.via}` : "") +
      (orphanConfirm
        ? " — ¿ya no está el vínculo en GBP?"
        : " — ¿está en la lista GBP?");
    if (confirmOk) {
      confirmOk.textContent = orphanConfirm
        ? "Sí — confirmar borrado en Publicar"
        : "Sí — confirmar vinculado en Publicar";
    }
    if (confirmFail) {
      confirmFail.textContent = orphanConfirm
        ? "No — no se borró (liberar claim)"
        : "No — no se vinculó (liberar claim)";
    }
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

function setMode(workMode) {
  const orphanQ = document.getElementById("orphanQ")?.value || "";
  document.getElementById("err").textContent = "";
  chrome.runtime.sendMessage({ type: "EXT_SET_MODE", workMode, orphanQ }, (resp) => {
    if (chrome.runtime.lastError) {
      document.getElementById("err").textContent = chrome.runtime.lastError.message;
      return;
    }
    if (resp && !resp.ok) {
      document.getElementById("err").textContent = resp.error || "no se pudo cambiar modo";
    }
    refresh();
  });
}

document.querySelectorAll('input[name="workMode"]').forEach((el) => {
  el.addEventListener("change", () => {
    if (el.checked) setMode(el.value);
  });
});

document.getElementById("orphanQ").addEventListener("change", () => {
  const mode = document.querySelector('input[name="workMode"]:checked')?.value || "vincular";
  if (mode === "orphans") setMode("orphans");
});

document.getElementById("previewOrphans").addEventListener("click", () => {
  document.getElementById("err").textContent = "";
  // Persist current q first.
  setMode("orphans");
  setTimeout(() => {
    chrome.runtime.sendMessage({ type: "EXT_PREVIEW_ORPHANS" }, (resp) => {
      if (chrome.runtime.lastError) {
        document.getElementById("err").textContent = chrome.runtime.lastError.message;
        return;
      }
      if (resp && !resp.ok) {
        document.getElementById("err").textContent = resp.error || "preview failed";
      }
      refresh();
    });
  }, 50);
});

document.getElementById("claim").addEventListener("click", () => {
  document.getElementById("err").textContent = "";
  const mode = document.querySelector('input[name="workMode"]:checked')?.value || "vincular";
  if (mode === "orphans") {
    // Ensure orphanQ is saved before claim.
    setMode("orphans");
  }
  setTimeout(() => {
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
  }, mode === "orphans" ? 50 : 0);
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
