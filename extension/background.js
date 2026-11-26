/**
 * Queue: claim batch (default 10) from Publicar, process GBP one-by-one,
 * report success/fail per job.
 */

import { claimBatch, reportFail, reportSuccess } from "./shared/api.js";
import { loadSettings } from "./shared/config.js";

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
};

function broadcast() {
  chrome.runtime.sendMessage({ type: "EXT_STATE", state: publicState() }).catch(() => {});
}

function publicState() {
  return {
    status: state.status,
    busy: state.busy,
    queueLen: state.queue.length,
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
  // Prefer the active GBP tab in the focused window, else first match.
  const active = usable.find((t) => t.active) || usable[0];
  return active;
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
  if (state.busy) return;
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
          "y dejá el popup/alta de Agregar Registro listo.",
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
    pushError(
      `job ${job.id} (${job.gbp_code || job.ean || "?"}): ${msg}`,
    );
    state.status = "error";
    if (fatalStop) {
      // Keep remaining jobs local; do not release claims — operator can retry.
      state.stopReason = msg;
      state.busy = false;
      state.current = null;
      broadcast();
      return;
    }
    try {
      await reportFail(job.id, msg);
    } catch (failErr) {
      pushError(
        `reportFail ${job.id}: ${String(failErr && failErr.message ? failErr.message : failErr)}`,
      );
    }
    state.queue.shift();
  } finally {
    if (!fatalStop) {
      state.busy = false;
      state.current = null;
      broadcast();
    }
  }

  if (fatalStop) return;

  if (state.queue.length) {
    setTimeout(() => {
      processNext().catch(() => {});
    }, 800);
  } else {
    state.status = state.lastError ? "error" : "idle";
    broadcast();
  }
}

async function claimAndRun() {
  if (state.busy) return { ok: false, error: "busy" };
  if (state.queue.length) {
    processNext();
    return { ok: true, queued: state.queue.length };
  }
  state.status = "claiming";
  state.lastError = "";
  state.recentErrors = [];
  state.stopReason = "";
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
    if (jobs.length) processNext();
    return { ok: true, claimed: jobs.length };
  } catch (err) {
    pushError(String(err && err.message ? err.message : err));
    state.status = "error";
    broadcast();
    return { ok: false, error: state.lastError };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === "EXT_GET_STATE") {
    sendResponse({ ok: true, state: publicState() });
    return;
  }

  if (msg.type === "EXT_CLAIM") {
    claimAndRun().then(sendResponse);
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
    broadcast();
    sendResponse({ ok: true });
  }
});
