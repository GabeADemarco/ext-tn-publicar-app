/**
 * Queue: claim batch (default 10) from Publicar, process GBP one-by-one,
 * report success/fail per job.
 */

import { claimBatch, reportFail, reportSuccess } from "./shared/api.js";
import { loadSettings } from "./shared/config.js";

const state = {
  queue: [],
  current: null,
  busy: false,
  lastError: "",
  status: "idle",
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
  };
}

async function findGbpTab() {
  const tabs = await chrome.tabs.query({
    url: [
      "*://gbp83.globalbluepoint.com/pastoriza/wfmGeneric*",
      "*://gbp83.globalbluepoint.com.ar/pastoriza/wfmGeneric*",
    ],
  });
  return tabs.find((t) => t.id != null) || null;
}

async function sendToGbp(tabId, payload) {
  return chrome.tabs.sendMessage(tabId, { type: "GBP_LINK_ONE", job: payload });
}

async function processNext() {
  if (state.busy) return;
  if (!state.queue.length) {
    state.current = null;
    state.status = "idle";
    broadcast();
    return;
  }

  const job = state.queue[0];
  state.busy = true;
  state.current = job;
  state.status = "linking";
  state.lastError = "";
  broadcast();

  try {
    const tab = await findGbpTab();
    if (!tab) {
      throw new Error("Abrí la grilla o el popup de vinculaciones GBP en esta Chrome.");
    }
    const result = await sendToGbp(tab.id, job);
    if (!result || !result.ok) {
      throw new Error((result && result.error) || "GBP link failed");
    }
    await reportSuccess(job.id);
    state.queue.shift();
    state.status = "ok";
  } catch (err) {
    state.lastError = String(err && err.message ? err.message : err);
    state.status = "error";
    try {
      await reportFail(job.id, state.lastError);
    } catch (_) {
      /* still drop local so operator can re-claim */
    }
    state.queue.shift();
  } finally {
    state.busy = false;
    state.current = null;
    broadcast();
  }

  if (state.queue.length) {
    // Small gap between GBP postbacks
    setTimeout(() => {
      processNext().catch(() => {});
    }, 800);
  } else {
    state.status = "idle";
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
  broadcast();
  try {
    const settings = await loadSettings();
    const data = await claimBatch(settings.batchSize);
    const jobs = (data && data.jobs) || [];
    state.queue = jobs;
    state.status = jobs.length ? "queued" : "idle";
    broadcast();
    if (jobs.length) processNext();
    return { ok: true, claimed: jobs.length };
  } catch (err) {
    state.lastError = String(err && err.message ? err.message : err);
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
    broadcast();
    sendResponse({ ok: true });
  }
});
