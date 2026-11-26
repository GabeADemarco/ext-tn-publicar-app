/**
 * Queue: claim batch from Publicar (does NOT auto-start).
 * Operator clicks Procesar to link GBP one-by-one and report success/fail.
 */

import { claimBatch, releaseClaims, reportFail, reportSuccess } from "./shared/api.js";
import { loadSettings } from "./shared/config.js";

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
};

function broadcast() {
  chrome.runtime.sendMessage({ type: "EXT_STATE", state: publicState() }).catch(() => {});
}

function publicState() {
  return {
    status: state.status,
    busy: state.busy,
    paused: state.paused,
    queueLen: state.queue.length,
    queuePreview: state.queue.slice(0, 5).map((j) => ({
      id: j.id,
      gbp_code: j.gbp_code,
      ean: j.ean,
    })),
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

async function sendToGbp(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: "GBP_LINK_ONE", job: payload });
  } catch (err) {
    const raw = String(err && err.message ? err.message : err);
    if (/Receiving end does not exist|Could not establish connection/i.test(raw)) {
      throw new Error(
        "Content script no responde en la pestaña GBP. Recargá la página de vinculación " +
          "después de (re)cargar la extensión (host gbp83/gbp101/…). Detalle: " +
          raw,
      );
    }
    throw err;
  }
}

async function processNext() {
  if (state.busy || state.paused) return;
  if (!state.queue.length) {
    state.current = null;
    state.status = state.lastError ? "error" : "idle";
    broadcast();
    return;
  }

  const job = state.queue[0];
  state.busy = true;
  state.current = job;
  state.status = "linking";
  state.stopReason = "";
  broadcast();

  let fatalStop = false;
  try {
    const tab = await findGbpTab();
    if (!tab) {
      fatalStop = true;
      throw new Error(
        "No hay pestaña GBP de vinculación abierta (wfmGeneric*). " +
          "Abrí p.ej. http://gbp101.globalbluepoint.com/pastoriza/wfmGenericEditNew.aspx " +
          "con el popup Agregar Registro listo, y pulsá Procesar de nuevo.",
      );
    }
    const result = await sendToGbp(tab.id, job);
    if (!result || !result.ok) {
      throw new Error((result && result.error) || "GBP link failed");
    }
    await reportSuccess(job.id);
    state.queue.shift();
    state.status = "ok";
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    pushError(`job ${job.id} (${job.gbp_code || job.ean || "?"}): ${msg}`);
    state.status = "error";
    if (fatalStop) {
      state.stopReason = msg;
      state.busy = false;
      state.current = null;
      state.paused = true;
      state.status = "paused";
      broadcast();
      return;
    }
    // Pause on link failure so the operator can fix GBP UI; keep job + claim.
    state.stopReason = msg;
    state.busy = false;
    state.current = null;
    state.paused = true;
    state.status = "paused";
    broadcast();
    return;
  } finally {
    if (!fatalStop && state.status !== "paused") {
      state.busy = false;
      state.current = null;
      broadcast();
    }
  }

  if (state.queue.length) {
    setTimeout(() => {
      processNext().catch(() => {});
    }, 800);
  } else {
    state.status = state.lastError ? "error" : "idle";
    broadcast();
  }
}

/** Claim only — does not start linking until EXT_PROCESS. */
async function claimOnly() {
  if (state.busy) return { ok: false, error: "busy" };
  if (state.queue.length) {
    return {
      ok: true,
      claimed: 0,
      queued: state.queue.length,
      note: "Ya hay cola local; usá Procesar o Vaciar.",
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
      pushError("Claim OK pero 0 jobs (¿no hay pendientes live sin vincular, o todos leased?).");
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

async function startProcess() {
  if (state.busy) return { ok: false, error: "busy" };
  if (!state.queue.length) {
    return { ok: false, error: "Cola vacía — primero Claim lote." };
  }
  state.paused = false;
  state.stopReason = "";
  state.status = "queued";
  broadcast();
  processNext();
  return { ok: true, queued: state.queue.length };
}

async function skipCurrentFail() {
  if (state.busy) return { ok: false, error: "busy" };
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
    startProcess().then(sendResponse);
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
    state.status = "idle";
    state.lastError = "";
    state.recentErrors = [];
    state.stopReason = "";
    state.paused = false;
    broadcast();
    sendResponse({ ok: true });
  }
});
