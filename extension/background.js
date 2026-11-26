/**
 * Claim batch (no auto-start). Procesar 1 = fill + real ASP.NET postback (MAIN world).
 * Does NOT mark Publicar vinculado until operator confirms in the side panel.
 * Never auto-chains the queue.
 */

import { claimBatch, releaseClaims, reportFail, reportSuccess } from "./shared/api.js";
import { loadSettings } from "./shared/config.js";

const BUILD = "0.2.1-chkSupport-queue-list";

async function enableSidePanel() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (_) {
    /* older Chrome */
  }
}
enableSidePanel();
chrome.runtime.onInstalled.addListener(() => {
  enableSidePanel();
});

const GBP_TAB_URLS = [
  "*://*.globalbluepoint.com/pastoriza/wfmGeneric*",
  "*://*.globalbluepoint.com.ar/pastoriza/wfmGeneric*",
];

const state = {
  queue: [],
  current: null,
  busy: false,
  lastError: "",
  recentErrors: [],
  status: "idle",
  stopReason: "",
  paused: false,
  /** Job waiting for operator confirm after GBP submit attempt */
  pendingConfirm: null,
  lastProcessAt: 0,
};

function broadcast() {
  chrome.runtime.sendMessage({ type: "EXT_STATE", state: publicState() }).catch(() => {});
}

function publicState() {
  return {
    build: BUILD,
    version: chrome.runtime.getManifest().version,
    status: state.status,
    busy: state.busy,
    paused: state.paused,
    queueLen: state.queue.length,
    queuePreview: state.queue.slice(0, 30).map((j) => ({
      id: j.id,
      gbp_code: j.gbp_code,
      ean: j.ean,
      tn_product_id: j.tn_product_id,
      tn_variant_id: j.tn_variant_id,
    })),
    pendingConfirm: state.pendingConfirm
      ? {
          id: state.pendingConfirm.id,
          gbp_code: state.pendingConfirm.gbp_code,
          ean: state.pendingConfirm.ean,
          via: state.pendingConfirm.via || "",
        }
      : null,
    current: state.current
      ? {
          id: state.current.id,
          ean: state.current.ean,
          gbp_code: state.current.gbp_code,
        }
      : null,
    lastError: state.lastError,
    recentErrors: state.recentErrors.slice(-5),
    stopReason: state.stopReason,
  };
}

function pushError(msg) {
  const text = String(msg || "").trim();
  if (!text) return;
  state.lastError = text;
  state.recentErrors.push(text);
  if (state.recentErrors.length > 8) state.recentErrors.shift();
}

async function findGbpTab() {
  const tabs = await chrome.tabs.query({ url: GBP_TAB_URLS });
  const usable = tabs.filter((t) => t.id != null && t.url);
  if (!usable.length) return null;
  return usable.find((t) => t.active) || usable[0];
}

/** Prefer the frame that has the Agregar Registro SKU field (avoid multi-frame double-run). */
async function findSkuFrameId(tabId) {
  const injected = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    world: "MAIN",
    func: () => {
      const el =
        document.getElementById("tcPrincipal_tp_0_ACitem_id_act_txt") ||
        document.querySelector('[id$="ACitem_id_act_txt"]');
      const pid =
        document.getElementById("tcPrincipal_tp_0_DEtnr_id") ||
        document.querySelector('[id$="DEtnr_id"]');
      return !!(el && pid);
    },
  });
  const hit = (injected || []).find((row) => row && row.result);
  return hit && hit.frameId != null ? hit.frameId : 0;
}

async function sendFillToGbp(tabId, frameId, job) {
  try {
    return await chrome.tabs.sendMessage(
      tabId,
      { type: "GBP_FILL_ONE", job },
      { frameId },
    );
  } catch (err) {
    const raw = String(err && err.message ? err.message : err);
    if (/Receiving end does not exist|Could not establish connection/i.test(raw)) {
      throw new Error(
        "Content script no responde en la frame GBP. Recargá wfmGenericEditNew " +
          "después de reload de la extensión. Detalle: " +
          raw,
      );
    }
    throw err;
  }
}

/** Turn on chkSupport in any frame so the GBP popup stays open (carga secuencial). */
async function ensureChkSupportOn(tabId) {
  const injected = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    world: "MAIN",
    func: () => {
      const chk = document.getElementById("chkSupport");
      if (!chk) return { found: false };
      if (chk.checked) return { found: true, already: true, checked: true };
      chk.checked = true;
      try {
        chk.click();
      } catch (_) {
        /* ignore */
      }
      chk.dispatchEvent(new Event("change", { bubbles: true }));
      return { found: true, enabled: true, checked: !!chk.checked };
    },
  });
  const results = (injected || []).map((row) => row && row.result).filter(Boolean);
  return results.find((r) => r && r.found) || { found: false };
}

async function runMainSubmit(tabId, productId, variantId) {
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    world: "MAIN",
    files: ["injected/gbp-submit.js"],
  });
  const injected = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    world: "MAIN",
    func: (pid, vid) => {
      if (typeof window.__gaussGbpSubmit !== "function") {
        return { ok: false, error: "__gaussGbpSubmit missing in frame" };
      }
      return window.__gaussGbpSubmit(pid, vid);
    },
    args: [productId, variantId],
  });
  const results = (injected || []).map((row) => row && row.result).filter(Boolean);
  const hit = results.find((r) => r && r.ok) || results[0] || {
    ok: false,
    error: "executeScript sin resultado",
  };
  return hit;
}

function waitTabComplete(tabId, timeoutMs) {
  const limit = timeoutMs || 30000;
  return new Promise((resolve) => {
    let done = false;
    const finish = (info) => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve(info);
    };
    const timer = setTimeout(() => finish({ timed_out: true }), limit);
    function onUpdated(id, changeInfo) {
      if (id !== tabId) return;
      if (changeInfo.status === "complete") {
        clearTimeout(timer);
        // Small settle after complete
        setTimeout(() => finish({ timed_out: false }), 800);
      }
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
    // Already complete?
    chrome.tabs.get(tabId).then((tab) => {
      if (tab && tab.status === "complete") {
        // Still wait a bit for async postback
        setTimeout(() => {
          clearTimeout(timer);
          finish({ timed_out: false, already: true });
        }, 2500);
      }
    }).catch(() => {});
  });
}

/**
 * One job only: fill fields → MAIN doPostBack → wait → STOP for manual confirm.
 * Never reportSuccess here.
 */
async function processOne() {
  if (state.busy) return { ok: false, error: "busy" };
  if (state.pendingConfirm) {
    return {
      ok: false,
      error:
        "Hay un job esperando confirmación. Confirmá vinculado o marcá fallo antes del siguiente.",
    };
  }
  const now = Date.now();
  if (now - state.lastProcessAt < 1500) {
    return { ok: false, error: "Debounce: esperá 1.5s entre clicks de Procesar 1." };
  }
  state.lastProcessAt = now;

  if (!state.queue.length) {
    state.current = null;
    state.status = "idle";
    broadcast();
    return { ok: false, error: "Cola vacía — primero Claim lote." };
  }

  const job = state.queue[0];
  state.busy = true;
  state.paused = false;
  state.current = job;
  state.status = "linking";
  state.stopReason = "";
  state.lastError = "";
  broadcast();

  try {
    const tab = await findGbpTab();
    if (!tab) {
      throw new Error(
        "No hay pestaña GBP abierta (wfmGeneric*). Abrí EditNew con Agregar Registro.",
      );
    }
    const sequential = await ensureChkSupportOn(tab.id);
    if (!sequential.found) {
      pushError(
        "No encontré #chkSupport (carga secuencial). El popup puede cerrarse al guardar.",
      );
    } else if (!sequential.already && sequential.checked) {
      state.stopReason = "Carga secuencial ON — el popup no debería cerrarse.";
      broadcast();
    }

    const frameId = await findSkuFrameId(tab.id);
    const filled = await sendFillToGbp(tab.id, frameId, job);
    if (!filled || !filled.ok) {
      throw new Error((filled && filled.error) || "No se pudo completar el formulario GBP");
    }

    const submitted = await runMainSubmit(tab.id, job.tn_product_id, job.tn_variant_id);
    if (!submitted || !submitted.ok) {
      throw new Error(
        (submitted && submitted.error) ||
          "Postback GBP falló (hace falta __doPostBack en MAIN, no click aislado)",
      );
    }

    state.status = "waiting_gbp";
    state.stopReason = "Esperando refresh GBP (submit via " + (submitted.via || "?") + ")…";
    broadcast();
    await waitTabComplete(tab.id, 35000);

    // Keep job at head until operator confirms it appears in GBP list.
    state.pendingConfirm = {
      id: job.id,
      gbp_code: job.gbp_code,
      ean: job.ean,
      tn_product_id: job.tn_product_id,
      tn_variant_id: job.tn_variant_id,
      via: submitted.via || "",
    };
    state.status = "awaiting_confirm";
    state.stopReason =
      "Submit enviado (" +
      (submitted.via || "?") +
      "). Revisá GBP: si el vínculo está, pulsá «Confirmar vinculado». " +
      "Si no, «No se vinculó». No marco Publicar solo.";
    return { ok: true, awaiting_confirm: true, via: submitted.via };
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    pushError(`job ${job.id} (${job.gbp_code || job.ean || "?"}): ${msg}`);
    state.stopReason = msg;
    state.paused = true;
    state.status = "paused";
    return { ok: false, error: msg };
  } finally {
    state.busy = false;
    state.current = null;
    broadcast();
  }
}

async function confirmSuccess() {
  if (state.busy) return { ok: false, error: "busy" };
  const job = state.pendingConfirm;
  if (!job) return { ok: false, error: "Nada para confirmar" };
  try {
    await reportSuccess(job.id);
  } catch (err) {
    pushError(String(err && err.message ? err.message : err));
    return { ok: false, error: state.lastError };
  }
  // Drop from local queue if still at head
  if (state.queue.length && state.queue[0].id === job.id) {
    state.queue.shift();
  } else {
    state.queue = state.queue.filter((j) => j.id !== job.id);
  }
  state.pendingConfirm = null;
  state.paused = false;
  state.status = state.queue.length ? "queued" : "idle";
  state.stopReason = state.queue.length
    ? "Confirmado en Publicar. Pulsá Procesar 1 para el siguiente."
    : "Confirmado. Cola vacía.";
  broadcast();
  return { ok: true, remaining: state.queue.length };
}

async function confirmFail() {
  if (state.busy) return { ok: false, error: "busy" };
  const job = state.pendingConfirm;
  if (!job) return { ok: false, error: "Nada para marcar fallido" };
  const msg = "Operator: no se vinculó en GBP tras submit";
  try {
    await reportFail(job.id, msg);
  } catch (err) {
    pushError(String(err && err.message ? err.message : err));
  }
  if (state.queue.length && state.queue[0].id === job.id) {
    state.queue.shift();
  } else {
    state.queue = state.queue.filter((j) => j.id !== job.id);
  }
  state.pendingConfirm = null;
  state.paused = false;
  state.status = state.queue.length ? "queued" : "idle";
  state.stopReason = "No marcado vinculado. Claim liberado. Pulsá Procesar 1 si queda cola.";
  pushError(`job ${job.id}: ${msg}`);
  broadcast();
  return { ok: true, remaining: state.queue.length };
}

async function claimOnly() {
  if (state.busy) return { ok: false, error: "busy" };
  if (state.pendingConfirm) {
    return { ok: false, error: "Confirmá o rechazá el job pendiente antes de claim." };
  }
  if (state.queue.length) {
    return {
      ok: true,
      claimed: 0,
      queued: state.queue.length,
      note: "Ya hay cola local; usá Procesar 1 o Vaciar.",
    };
  }
  state.status = "claiming";
  state.lastError = "";
  state.recentErrors = [];
  state.stopReason = "";
  state.paused = false;
  broadcast();
  try {
    const settings = await loadSettings();
    const data = await claimBatch(settings.batchSize);
    const jobs = (data && data.jobs) || [];
    state.queue = jobs;
    state.status = jobs.length ? "queued" : "idle";
    if (!jobs.length) {
      pushError("Claim OK pero 0 jobs.");
    }
    broadcast();
    return { ok: true, claimed: jobs.length, queued: jobs.length };
  } catch (err) {
    pushError(String(err && err.message ? err.message : err));
    state.status = "error";
    broadcast();
    return { ok: false, error: state.lastError };
  }
}

async function skipCurrentFail() {
  if (state.busy) return { ok: false, error: "busy" };
  if (state.pendingConfirm) return confirmFail();
  if (!state.queue.length) return { ok: false, error: "Cola vacía" };
  const job = state.queue[0];
  const msg = state.lastError || "skipped by operator";
  try {
    await reportFail(job.id, msg);
  } catch (err) {
    pushError(`reportFail ${job.id}: ${String(err && err.message ? err.message : err)}`);
  }
  state.queue.shift();
  state.paused = false;
  state.stopReason = "";
  state.status = state.queue.length ? "queued" : "idle";
  broadcast();
  return { ok: true, queued: state.queue.length };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === "EXT_GET_STATE") {
    sendResponse({ ok: true, state: publicState() });
    return;
  }

  if (msg.type === "EXT_CLAIM") {
    claimOnly().then(sendResponse);
    return true;
  }

  if (msg.type === "EXT_PROCESS") {
    processOne().then(sendResponse);
    return true;
  }

  if (msg.type === "EXT_CONFIRM_SUCCESS") {
    confirmSuccess().then(sendResponse);
    return true;
  }

  if (msg.type === "EXT_CONFIRM_FAIL") {
    confirmFail().then(sendResponse);
    return true;
  }

  if (msg.type === "EXT_SKIP_FAIL") {
    skipCurrentFail().then(sendResponse);
    return true;
  }

  if (msg.type === "EXT_RELEASE_SERVER") {
    const scope = msg.scope === "all" ? "all" : "mine";
    releaseClaims(scope)
      .then((data) => {
        sendResponse({
          ok: true,
          released: (data && data.released) || 0,
          scope: (data && data.scope) || scope,
        });
      })
      .catch((err) => {
        sendResponse({
          ok: false,
          error: String(err && err.message ? err.message : err),
        });
      });
    return true;
  }

  if (msg.type === "EXT_CLEAR_QUEUE") {
    if (state.busy) {
      sendResponse({ ok: false, error: "busy" });
      return;
    }
    state.queue = [];
    state.current = null;
    state.pendingConfirm = null;
    state.status = "idle";
    state.lastError = "";
    state.recentErrors = [];
    state.stopReason = "";
    state.paused = false;
    broadcast();
    sendResponse({ ok: true });
  }
});
