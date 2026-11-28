/**
 * Claim batch (no auto-start).
 * Procesar 1 (grid-first, like original linker):
 *   wfmGeneric.aspx → Agregar Registro → EditNew fill+doPostBack →
 *   verify row in grid by productId/variantId → reportSuccess if found.
 * Never auto-chains the queue.
 */

import {
  claimBatch,
  heartbeat,
  listClaims,
  releaseClaims,
  reportFail,
  reportSuccess,
} from "./shared/api.js";
import { loadSettings } from "./shared/config.js";

const BUILD = "0.3.5-heartbeat";
const QUEUE_STORAGE_KEY = "tnExtQueueV1";
const HEARTBEAT_ALARM = "tn-heartbeat";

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

async function openSidePanelForActiveWindow() {
  try {
    const win = await chrome.windows.getCurrent();
    if (win && win.id != null) {
      await chrome.sidePanel.open({ windowId: win.id });
      return;
    }
  } catch (_) {
    /* fall through */
  }
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const tab = tabs && tabs[0];
  if (tab && tab.windowId != null) {
    await chrome.sidePanel.open({ windowId: tab.windowId });
  }
}

chrome.commands.onCommand.addListener((command) => {
  if (command === "open-side-panel") {
    openSidePanelForActiveWindow().catch(() => {});
  }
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
  pendingConfirm: null,
  lastProcessAt: 0,
  lastVerify: null,
};

function broadcast() {
  persistQueue().catch(() => {});
  chrome.runtime.sendMessage({ type: "EXT_STATE", state: publicState() }).catch(() => {});
}

async function persistQueue() {
  try {
    await chrome.storage.session.set({
      [QUEUE_STORAGE_KEY]: {
        queue: state.queue,
        pendingConfirm: state.pendingConfirm,
        status: state.status,
        stopReason: state.stopReason,
        paused: state.paused,
        lastError: state.lastError,
        recentErrors: state.recentErrors,
      },
    });
  } catch (_) {
    /* session storage unavailable */
  }
}

async function restoreQueue() {
  try {
    const data = await chrome.storage.session.get(QUEUE_STORAGE_KEY);
    const saved = data && data[QUEUE_STORAGE_KEY];
    if (!saved || !Array.isArray(saved.queue)) return;
    state.queue = saved.queue;
    state.pendingConfirm = saved.pendingConfirm || null;
    state.status =
      saved.status ||
      (state.pendingConfirm ? "awaiting_confirm" : state.queue.length ? "queued" : "idle");
    state.stopReason = saved.stopReason || "";
    state.paused = Boolean(saved.paused);
    state.lastError = saved.lastError || "";
    state.recentErrors = Array.isArray(saved.recentErrors) ? saved.recentErrors : [];
    broadcast();
  } catch (_) {
    /* ignore */
  }
}

restoreQueue();

function protectedJobIds() {
  const ids = new Set();
  if (state.pendingConfirm && state.pendingConfirm.id != null) {
    ids.add(Number(state.pendingConfirm.id));
  }
  if (state.current && state.current.id != null) {
    ids.add(Number(state.current.id));
  }
  return ids;
}

function workingJobId() {
  if (state.pendingConfirm && state.pendingConfirm.id != null) {
    return Number(state.pendingConfirm.id);
  }
  if (state.current && state.current.id != null && state.busy) {
    return Number(state.current.id);
  }
  return null;
}

async function sendHeartbeat() {
  const jobId = workingJobId();
  if (jobId == null) return { ok: true, skipped: true };
  try {
    await heartbeat(jobId);
    return { ok: true, job_id: jobId };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
      job_id: jobId,
    };
  }
}

async function syncQueueWithClaims() {
  const data = await listClaims();
  const claimed = new Set(
    (data && data.claims ? data.claims : []).map((c) => Number(c.id))
  );
  const keep = protectedJobIds();
  const before = state.queue.length;
  state.queue = state.queue.filter(
    (j) => claimed.has(Number(j.id)) || keep.has(Number(j.id))
  );
  if (!state.queue.length && !state.pendingConfirm && !state.busy) {
    state.status = "idle";
    state.current = null;
  } else if (state.pendingConfirm) {
    state.status = "awaiting_confirm";
  } else if (state.queue.length && state.status === "idle") {
    state.status = "queued";
  }
  broadcast();
  return {
    ok: true,
    removed: Math.max(0, before - state.queue.length),
    remaining: state.queue.length,
    claimed: claimed.size,
  };
}

function ensureHeartbeatAlarm() {
  chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 1 }).catch(() => {});
}
ensureHeartbeatAlarm();
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === HEARTBEAT_ALARM) {
    sendHeartbeat().catch(() => {});
  }
});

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
          verify: state.pendingConfirm.verify || null,
        }
      : null,
    lastVerify: state.lastVerify,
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

function isGridUrl(url) {
  return /wfmGeneric\.aspx/i.test(String(url || "")) && !/EditNew/i.test(String(url || ""));
}

function isEditNewUrl(url) {
  return /wfmGenericEditNew\.aspx/i.test(String(url || ""));
}

async function findGridTab() {
  const tabs = await chrome.tabs.query({ url: GBP_TAB_URLS });
  const grids = tabs.filter((t) => t.id != null && isGridUrl(t.url));
  if (!grids.length) return null;
  return grids.find((t) => t.active) || grids[0];
}

async function findEditNewTab() {
  const tabs = await chrome.tabs.query({ url: GBP_TAB_URLS });
  const edits = tabs.filter((t) => t.id != null && isEditNewUrl(t.url));
  if (!edits.length) return null;
  return edits.find((t) => t.active) || edits[0];
}

async function ensureGridScript(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    world: "MAIN",
    files: ["injected/gbp-grid.js"],
  });
}

async function gridCmd(tabId, cmd, args) {
  await ensureGridScript(tabId);
  const injected = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    world: "MAIN",
    func: async (command, payload) => {
      const api = window.__gaussGbpGrid || window.__gaussUnlink;
      if (typeof api !== "function") {
        return { ok: false, error: "__gaussGbpGrid missing in frame" };
      }
      return await api(command, payload || {});
    },
    args: [cmd, args || {}],
  });
  const results = (injected || []).map((row) => row && row.result).filter(Boolean);
  const hit =
    results.find((r) => r && r.ok) ||
    results.find((r) => r && r.kind) ||
    results[0] || { ok: false, error: "gridCmd sin resultado: " + cmd };
  return hit;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForEditNew(timeoutMs) {
  const limit = timeoutMs || 20000;
  const start = Date.now();
  while (Date.now() - start < limit) {
    const tab = await findEditNewTab();
    if (tab) return tab;
    await sleep(300);
  }
  return null;
}

async function waitForEditNewGone(timeoutMs) {
  const limit = timeoutMs || 45000;
  const start = Date.now();
  while (Date.now() - start < limit) {
    const tab = await findEditNewTab();
    if (!tab) return { closed: true };
    await sleep(400);
  }
  return { closed: false, timed_out: true };
}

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
        "Content script no responde en EditNew. Recargá el popup después del reload de la extensión. " +
          raw,
      );
    }
    throw err;
  }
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
  return (
    results.find((r) => r && r.ok) ||
    results[0] || { ok: false, error: "executeScript sin resultado" }
  );
}

async function restoreGridFilters(gridTabId) {
  // Procesar applies productId/variantId filters to verify — leave the grid usable after.
  try {
    await gridCmd(gridTabId, "clickClearFilters", {});
    await sleep(400);
    await gridCmd(gridTabId, "clickSearch", {});
    await gridCmd(gridTabId, "waitSearchDone", {});
  } catch (_) {
    /* best-effort */
  }
}

async function verifyOnGrid(gridTabId, productId, variantId) {
  await gridCmd(gridTabId, "clickClearFilters", {});
  await sleep(600);
  const filters = await gridCmd(gridTabId, "setFilters", {
    productId: String(productId),
    variantId: String(variantId),
  });
  if (!filters || !filters.ok) {
    await restoreGridFilters(gridTabId);
    return {
      ok: false,
      error: (filters && filters.error) || "No pude setear filtros en la grilla",
    };
  }
  const searched = await gridCmd(gridTabId, "clickSearch", {});
  if (!searched || !searched.ok) {
    await restoreGridFilters(gridTabId);
    return {
      ok: false,
      error: (searched && searched.error) || "No pude Buscar en la grilla",
    };
  }
  await gridCmd(gridTabId, "waitSearchDone", {});
  await sleep(400);
  const inspect = await gridCmd(gridTabId, "inspectGrid", {
    productId: String(productId),
    variantId: String(variantId),
  });
  await restoreGridFilters(gridTabId);
  return inspect;
}

async function finishSuccess(job, meta) {
  await reportSuccess(job.id);
  if (state.queue.length && state.queue[0].id === job.id) {
    state.queue.shift();
  } else {
    state.queue = state.queue.filter((j) => j.id !== job.id);
  }
  state.pendingConfirm = null;
  state.paused = false;
  state.lastVerify = meta || null;
  state.status = state.queue.length ? "queued" : "idle";
  state.stopReason = state.queue.length
    ? "Verificado en grilla GBP. Pulsá Procesar 1 para el siguiente."
    : "Verificado en grilla GBP. Cola vacía.";
  broadcast();
}

/**
 * Grid-first one job:
 * list → Agregar Registro → fill EditNew → submit → verify filters on grid.
 */
async function processOne() {
  if (state.busy) return { ok: false, error: "busy" };
  if (state.pendingConfirm) {
    return {
      ok: false,
      error:
        "Hay un job esperando confirmación manual. Confirmá o marcá fallo antes del siguiente.",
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
  sendHeartbeat().catch(() => {});

  try {
    const grid = await findGridTab();
    if (!grid) {
      throw new Error(
        "Abrí la grilla GBP: …/pastoriza/wfmGeneric.aspx (no el popup EditNew).",
      );
    }

    state.stopReason = "Grilla: Abriendo Agregar Registro…";
    broadcast();
    const kind = await gridCmd(grid.id, "pageKind", {});
    if (kind && kind.kind && kind.kind !== "list") {
      throw new Error(
        "La ventana activa no es la grilla (kind=" +
          kind.kind +
          "). Cerrá el popup y quedate en wfmGeneric.aspx.",
      );
    }

    const inserted = await gridCmd(grid.id, "clickInsert", {});
    if (!inserted || !inserted.ok) {
      throw new Error(
        (inserted && inserted.error) || "No pude clickear Agregar Registro en la grilla",
      );
    }

    state.stopReason = "Esperando popup EditNew…";
    broadcast();
    const edit = await waitForEditNew(20000);
    if (!edit) {
      throw new Error(
        "No apareció wfmGenericEditNew.aspx después de Agregar Registro.",
      );
    }
    await sleep(800);

    state.stopReason = "Completando formulario en popup…";
    broadcast();
    const frameId = await findSkuFrameId(edit.id);
    const filled = await sendFillToGbp(edit.id, frameId, job);
    if (!filled || !filled.ok) {
      throw new Error((filled && filled.error) || "No se pudo completar el formulario GBP");
    }

    const submitted = await runMainSubmit(edit.id, job.tn_product_id, job.tn_variant_id);
    if (!submitted || !submitted.ok) {
      throw new Error(
        (submitted && submitted.error) ||
          "Postback GBP falló (hace falta __doPostBack en MAIN)",
      );
    }

    state.status = "waiting_gbp";
    state.stopReason =
      "Submit OK (" + (submitted.via || "?") + "). Esperando cierre del popup…";
    broadcast();
    const gone = await waitForEditNewGone(45000);
    if (!gone.closed) {
      state.stopReason =
        "El popup no se cerró solo; verifico igual en la grilla…";
      broadcast();
    }

    await sleep(700);
    // Grid tab may have refreshed; re-resolve.
    const gridAfter = (await findGridTab()) || grid;
    state.stopReason = "Verificando en grilla (filtros productId/variantId)…";
    broadcast();
    const inspect = await verifyOnGrid(
      gridAfter.id,
      job.tn_product_id,
      job.tn_variant_id,
    );
    state.lastVerify = inspect;

    if (inspect && inspect.ok && Number(inspect.matchCount) >= 1) {
      await finishSuccess(job, {
        matchCount: inspect.matchCount,
        via: submitted.via || "",
        productId: job.tn_product_id,
        variantId: job.tn_variant_id,
      });
      return {
        ok: true,
        verified: true,
        matchCount: inspect.matchCount,
        via: submitted.via,
      };
    }

    // Not found — ask operator (manual confirm still available).
    state.pendingConfirm = {
      id: job.id,
      gbp_code: job.gbp_code,
      ean: job.ean,
      tn_product_id: job.tn_product_id,
      tn_variant_id: job.tn_variant_id,
      via: submitted.via || "",
      verify: inspect || { ok: false },
    };
    state.status = "awaiting_confirm";
    sendHeartbeat().catch(() => {});
    state.stopReason =
      "Submit OK pero la grilla no muestra productId " +
      job.tn_product_id +
      " / variantId " +
      job.tn_variant_id +
      " (matchCount=" +
      ((inspect && inspect.matchCount) || 0) +
      "). Revisá a mano y confirmá o marcá fallo.";
    return { ok: true, verified: false, inspect, awaiting_confirm: true };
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
  const full = state.queue.find((j) => j.id === job.id) || job;
  try {
    await finishSuccess(full, { manual: true, via: job.via || "" });
  } catch (err) {
    pushError(String(err && err.message ? err.message : err));
    return { ok: false, error: state.lastError };
  }
  return { ok: true, remaining: state.queue.length };
}

async function confirmFail() {
  if (state.busy) return { ok: false, error: "busy" };
  const job = state.pendingConfirm;
  if (!job) return { ok: false, error: "Nada para marcar fallido" };
  const msg = "Operator/grid: no se verificó el vínculo en GBP";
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
  state.stopReason = "No marcado vinculado. Claim liberado.";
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
    if (!jobs.length) pushError("Claim OK pero 0 jobs.");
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
      .then(async (data) => {
        let sync = null;
        try {
          sync = await syncQueueWithClaims();
        } catch (_) {
          /* keep local queue if sync fails */
        }
        sendResponse({
          ok: true,
          released: (data && data.released) || 0,
          skipped_working: (data && data.skipped_working) || 0,
          skipped_ids: (data && data.skipped_ids) || [],
          scope: (data && data.scope) || scope,
          sync,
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

  if (msg.type === "EXT_HEARTBEAT") {
    sendHeartbeat().then(sendResponse);
    return true;
  }

  if (msg.type === "EXT_SYNC_CLAIMS") {
    syncQueueWithClaims()
      .then(sendResponse)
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
    const keep = protectedJobIds();
    if (keep.size && state.pendingConfirm) {
      state.queue = state.queue.filter((j) => keep.has(Number(j.id)));
      state.status = "awaiting_confirm";
      state.stopReason = "Cola vaciada; se conservó el job en confirmación.";
      broadcast();
      sendResponse({ ok: true, kept_confirm: true });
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
