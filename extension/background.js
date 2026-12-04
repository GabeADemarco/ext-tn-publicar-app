/**
 * Claim batch (no auto-start by default).
 * Procesar 1 (grid-first, like original linker):
 *   wfmGeneric.aspx → Agregar Registro → EditNew fill+doPostBack →
 *   verify row in grid by productId/variantId → reportSuccess if found.
 * Ctrl+Shift+S runs the local queue in a chain with a gap between jobs;
 * single «Procesar 1» still does not auto-chain.
 */

import {
  claimBatch,
  heartbeat,
  listClaims,
  previewOrphans,
  releaseClaims,
  reportFail,
  reportSuccess,
} from "./shared/api.js";
import {
  WORK_MODE_ORPHANS,
  WORK_MODE_VINCULAR,
  loadSettings,
  saveWorkMode,
} from "./shared/config.js";

const BUILD = "0.3.7-orphan-cleanup";
const QUEUE_STORAGE_KEY = "tnExtQueueV1";
const HEARTBEAT_ALARM = "tn-heartbeat";
const BATCH_GAP_MS = 10_000;
const DONE_SOUND = "sounds/windows-background.wav";
const OFFSCREEN_URL = "offscreen.html";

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
    return;
  }
  if (command === "claim-batch") {
    openSidePanelForActiveWindow()
      .catch(() => {})
      .finally(() => {
        claimOnly().catch(() => {});
      });
    return;
  }
  if (command === "process-queue") {
    openSidePanelForActiveWindow()
      .catch(() => {})
      .finally(() => {
        toggleProcessQueue().catch(() => {});
      });
  }
});

async function ensureOffscreenDocument() {
  try {
    if (chrome.runtime.getContexts) {
      const existing = await chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"],
        documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
      });
      if (existing && existing.length) return;
    }
  } catch (_) {
    /* fall through to create */
  }
  try {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ["AUDIO_PLAYBACK"],
      justification: "Play queue-done / batch-stop chime for TN Vincular operators",
    });
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (!/already|exist/i.test(msg)) {
      /* ignore; playback is best-effort */
    }
  }
}

async function playDoneSound() {
  try {
    await ensureOffscreenDocument();
    await chrome.runtime.sendMessage({
      type: "OFFSCREEN_PLAY",
      src: DONE_SOUND,
    });
  } catch (_) {
    /* side panel / offscreen may be unavailable */
  }
}

async function waitBatchGap(ms) {
  const until = Date.now() + Math.max(0, Number(ms) || 0);
  state.batchGapUntil = until;
  broadcast();
  while (Date.now() < until) {
    if (state.batchCancel) break;
    await sleep(250);
  }
  state.batchGapUntil = 0;
  broadcast();
}

/**
 * Stop an in-flight batch chain (confirm / error / cancel / empty).
 * Plays the done chime for both full completion and problem stops.
 */
async function stopBatch(reason, { playSound = true } = {}) {
  state.batchRunning = false;
  state.batchCancel = false;
  state.batchGapUntil = 0;
  if (reason) state.stopReason = reason;
  broadcast();
  if (playSound) await playDoneSound();
}

async function processQueueBatch() {
  if (state.batchRunning) {
    return { ok: false, error: "batch already running" };
  }
  if (state.busy) return { ok: false, error: "busy" };
  if (state.pendingConfirm) {
    return {
      ok: false,
      error:
        "Hay un job esperando confirmación manual. Confirmá o marcá fallo antes de la cadena.",
    };
  }
  if (!state.queue.length) {
    return { ok: false, error: "Cola vacía — primero Claim lote (Ctrl+Shift+Q)." };
  }

  state.batchRunning = true;
  state.batchCancel = false;
  state.paused = false;
  state.stopReason = "Cadena: procesando cola…";
  broadcast();

  let finishedCleanly = false;
  try {
    while (state.queue.length) {
      if (state.batchCancel) {
        await stopBatch("Cadena detenida (Ctrl+Shift+S).", { playSound: true });
        finishedCleanly = true;
        return { ok: true, stopped: "cancel", remaining: state.queue.length };
      }
      if (state.pendingConfirm) {
        await stopBatch(
          "Cadena pausada: confirmación manual requerida.",
          { playSound: true },
        );
        finishedCleanly = true;
        return {
          ok: true,
          stopped: "awaiting_confirm",
          remaining: state.queue.length,
        };
      }

      const result = await processOne({ fromBatch: true });
      if (state.batchCancel) {
        await stopBatch("Cadena detenida (Ctrl+Shift+S).", { playSound: true });
        finishedCleanly = true;
        return { ok: true, stopped: "cancel", remaining: state.queue.length };
      }
      if (!result || !result.ok) {
        await stopBatch(
          (result && result.error) || state.stopReason || "Cadena detenida por error.",
          { playSound: true },
        );
        finishedCleanly = true;
        return {
          ok: false,
          error: (result && result.error) || state.lastError || "batch failed",
          remaining: state.queue.length,
        };
      }
      if (result.awaiting_confirm || state.pendingConfirm) {
        await stopBatch(
          state.stopReason || "Cadena pausada: confirmación manual requerida.",
          { playSound: true },
        );
        finishedCleanly = true;
        return {
          ok: true,
          stopped: "awaiting_confirm",
          remaining: state.queue.length,
        };
      }
      if (!state.queue.length) {
        await stopBatch("Cola completa. Cadena finalizada.", { playSound: true });
        finishedCleanly = true;
        return { ok: true, stopped: "empty", remaining: 0 };
      }

      state.stopReason = `Cadena: espera ${BATCH_GAP_MS / 1000}s antes del siguiente…`;
      broadcast();
      await waitBatchGap(BATCH_GAP_MS);
      if (state.batchCancel) {
        await stopBatch("Cadena detenida durante la espera.", { playSound: true });
        finishedCleanly = true;
        return { ok: true, stopped: "cancel", remaining: state.queue.length };
      }
    }

    await stopBatch("Cola completa. Cadena finalizada.", { playSound: true });
    finishedCleanly = true;
    return { ok: true, stopped: "empty", remaining: 0 };
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    pushError(`cadena: ${msg}`);
    await stopBatch(msg || "Cadena detenida por error inesperado.", {
      playSound: true,
    });
    finishedCleanly = true;
    return { ok: false, error: msg };
  } finally {
    if (!finishedCleanly) {
      state.batchRunning = false;
      state.batchCancel = false;
      state.batchGapUntil = 0;
      broadcast();
    }
  }
}

async function toggleProcessQueue() {
  if (state.batchRunning) {
    state.batchCancel = true;
    state.stopReason = "Deteniendo cadena…";
    broadcast();
    return { ok: true, stopping: true };
  }
  return processQueueBatch();
}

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
  batchRunning: false,
  batchCancel: false,
  batchGapUntil: 0,
  workMode: WORK_MODE_VINCULAR,
  orphanQ: "",
  orphanPreview: null,
};

async function refreshModeFromSettings() {
  const settings = await loadSettings();
  state.workMode =
    settings.workMode === WORK_MODE_ORPHANS ? WORK_MODE_ORPHANS : WORK_MODE_VINCULAR;
  state.orphanQ = settings.orphanQ || "";
  return settings;
}

function currentMode() {
  return state.workMode === WORK_MODE_ORPHANS ? WORK_MODE_ORPHANS : WORK_MODE_VINCULAR;
}

function isOrphanMode() {
  return currentMode() === WORK_MODE_ORPHANS;
}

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
        workMode: state.workMode,
        orphanQ: state.orphanQ,
      },
    });
  } catch (_) {
    /* session storage unavailable */
  }
}

async function restoreQueue() {
  try {
    await refreshModeFromSettings();
    const data = await chrome.storage.session.get(QUEUE_STORAGE_KEY);
    const saved = data && data[QUEUE_STORAGE_KEY];
    if (!saved || !Array.isArray(saved.queue)) {
      broadcast();
      return;
    }
    // Drop a restored queue if mode changed since last session write.
    if (saved.workMode && saved.workMode !== state.workMode) {
      state.queue = [];
      state.pendingConfirm = null;
      state.status = "idle";
      broadcast();
      return;
    }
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
    await heartbeat(jobId, { mode: currentMode() });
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
  const data = await listClaims({ mode: currentMode() });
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
    workMode: currentMode(),
    orphanQ: state.orphanQ || "",
    orphanPreview: state.orphanPreview,
    status: state.status,
    busy: state.busy,
    paused: state.paused,
    queueLen: state.queue.length,
    queuePreview: state.queue.slice(0, 30).map((j) => ({
      id: j.id,
      gbp_code: j.gbp_code,
      ean: j.ean,
      gbp_description: j.gbp_description,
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
          kind: state.pendingConfirm.kind || currentMode(),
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
    batchRunning: state.batchRunning,
    batchCancel: state.batchCancel,
    batchGapUntil: state.batchGapUntil,
    batchGapSec: BATCH_GAP_MS / 1000,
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
  await reportSuccess(job.id, { mode: currentMode() });
  if (state.queue.length && state.queue[0].id === job.id) {
    state.queue.shift();
  } else {
    state.queue = state.queue.filter((j) => j.id !== job.id);
  }
  state.pendingConfirm = null;
  state.paused = false;
  state.lastVerify = meta || null;
  state.status = state.queue.length ? "queued" : "idle";
  const doneLabel = isOrphanMode()
    ? "Huérfano borrado en GBP"
    : "Verificado en grilla GBP";
  if (state.batchRunning) {
    state.stopReason = state.queue.length
      ? `${doneLabel}. Cadena continúa…`
      : `${doneLabel}. Cola vacía.`;
  } else {
    state.stopReason = state.queue.length
      ? `${doneLabel}. Pulsá Procesar 1 / Ctrl+Shift+S para el siguiente.`
      : `${doneLabel}. Cola vacía.`;
  }
  broadcast();
}

async function findDeletePopupTab() {
  const tabs = await chrome.tabs.query({ url: GBP_TAB_URLS });
  for (const tab of tabs) {
    if (tab.id == null) continue;
    try {
      const kind = await gridCmd(tab.id, "pageKind", {});
      if (kind && kind.kind === "deletePopup") return tab;
    } catch (_) {
      /* try next tab */
    }
  }
  return null;
}

async function waitForDeletePopup(timeoutMs) {
  const limit = timeoutMs || 20000;
  const start = Date.now();
  while (Date.now() - start < limit) {
    const tab = await findDeletePopupTab();
    if (tab) return tab;
    await sleep(300);
  }
  return null;
}

async function waitForDeletePopupGone(timeoutMs) {
  const limit = timeoutMs || 45000;
  const start = Date.now();
  while (Date.now() - start < limit) {
    const tab = await findDeletePopupTab();
    if (!tab) return { closed: true };
    await sleep(400);
  }
  return { closed: false, timed_out: true };
}

async function confirmDeletePopup(popupTabId) {
  // Borrar Registro → wait for Aceptar → Aceptar (same sequence as vinculador unlink).
  let has = await gridCmd(popupTabId, "hasAceptar", {});
  if (has && has.visible) {
    const acc = await gridCmd(popupTabId, "clickAceptar", {});
    if (!acc || !acc.ok) {
      throw new Error((acc && acc.error) || "No pude Aceptar el borrado");
    }
    return { via: "aceptar-directo" };
  }
  const bor = await gridCmd(popupTabId, "clickBorrar", {});
  if (!bor || !bor.ok) {
    throw new Error((bor && bor.error) || "No pude Borrar Registro");
  }
  const start = Date.now();
  while (Date.now() - start < 12000) {
    has = await gridCmd(popupTabId, "hasAceptar", {});
    if (has && has.visible) break;
    await sleep(250);
  }
  has = await gridCmd(popupTabId, "hasAceptar", {});
  if (!has || !has.visible) {
    throw new Error("No apareció el cartel Aceptar después de Borrar Registro");
  }
  const acc = await gridCmd(popupTabId, "clickAceptar", {});
  if (!acc || !acc.ok) {
    throw new Error((acc && acc.error) || "No pude Aceptar el borrado");
  }
  return { via: "borrar+aceptar" };
}

/**
 * Orphan cleanup one job:
 * filter grid → Eliminar Registro → Borrar → Aceptar → verify gone.
 */
async function processOneOrphan({ fromBatch = false } = {}) {
  if (state.busy) return { ok: false, error: "busy" };
  if (state.pendingConfirm) {
    return {
      ok: false,
      error:
        "Hay un job esperando confirmación manual. Confirmá o marcá fallo antes del siguiente.",
    };
  }
  const now = Date.now();
  if (!fromBatch && now - state.lastProcessAt < 1500) {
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
  state.status = "deleting";
  state.stopReason = "";
  state.lastError = "";
  broadcast();
  sendHeartbeat().catch(() => {});

  try {
    const grid = await findGridTab();
    if (!grid) {
      throw new Error(
        "Abrí la grilla GBP: …/pastoriza/wfmGeneric.aspx (no el popup).",
      );
    }

    const kind = await gridCmd(grid.id, "pageKind", {});
    if (kind && kind.kind && kind.kind !== "list") {
      throw new Error(
        "La ventana activa no es la grilla (kind=" +
          kind.kind +
          "). Cerrá el popup y quedate en wfmGeneric.aspx.",
      );
    }

    state.stopReason = "Buscando vínculo huérfano en grilla…";
    broadcast();
    const inspectBefore = await verifyOnGrid(
      grid.id,
      job.tn_product_id,
      job.tn_variant_id,
    );
    if (inspectBefore && inspectBefore.ok && Number(inspectBefore.matchCount) === 0) {
      await finishSuccess(job, {
        matchCount: 0,
        via: "already-gone",
        productId: job.tn_product_id,
        variantId: job.tn_variant_id,
      });
      return { ok: true, verified: true, matchCount: 0, via: "already-gone" };
    }
    if (!inspectBefore || !inspectBefore.ok || Number(inspectBefore.matchCount) !== 1) {
      throw new Error(
        (inspectBefore && inspectBefore.error) ||
          `Esperaba 1 fila; matchCount=${(inspectBefore && inspectBefore.matchCount) ?? "?"}`,
      );
    }

    // Re-apply filters so clickDelete sees the row (verifyOnGrid restores filters).
    state.stopReason = "Filtrando grilla para borrar…";
    broadcast();
    await gridCmd(grid.id, "clickClearFilters", {});
    await sleep(400);
    const filters = await gridCmd(grid.id, "setFilters", {
      productId: String(job.tn_product_id),
      variantId: String(job.tn_variant_id),
    });
    if (!filters || !filters.ok) {
      throw new Error((filters && filters.error) || "No pude setear filtros");
    }
    const searched = await gridCmd(grid.id, "clickSearch", {});
    if (!searched || !searched.ok) {
      throw new Error((searched && searched.error) || "No pude Buscar");
    }
    await gridCmd(grid.id, "waitSearchDone", {});
    await sleep(400);

    state.stopReason = "Abriendo Eliminar Registro…";
    broadcast();
    const deleted = await gridCmd(grid.id, "clickDelete", {
      productId: String(job.tn_product_id),
      variantId: String(job.tn_variant_id),
    });
    if (!deleted || !deleted.ok) {
      throw new Error((deleted && deleted.error) || "No pude clickear Eliminar Registro");
    }

    state.stopReason = "Esperando popup Borrar Registro…";
    broadcast();
    const popup = await waitForDeletePopup(20000);
    if (!popup) {
      throw new Error("No apareció el popup de Borrar Registro");
    }

    state.stopReason = "Confirmando borrado en popup…";
    broadcast();
    const confirmed = await confirmDeletePopup(popup.id);
    await waitForDeletePopupGone(45000);
    await sleep(700);

    const gridAfter = (await findGridTab()) || grid;
    state.stopReason = "Verificando que el vínculo ya no esté…";
    broadcast();
    const inspect = await verifyOnGrid(
      gridAfter.id,
      job.tn_product_id,
      job.tn_variant_id,
    );
    state.lastVerify = inspect;

    if (inspect && inspect.ok && Number(inspect.matchCount) === 0) {
      await finishSuccess(job, {
        matchCount: 0,
        via: confirmed.via || "delete",
        productId: job.tn_product_id,
        variantId: job.tn_variant_id,
      });
      return {
        ok: true,
        verified: true,
        matchCount: 0,
        via: confirmed.via,
      };
    }

    state.pendingConfirm = {
      id: job.id,
      gbp_code: job.gbp_code,
      ean: job.ean,
      tn_product_id: job.tn_product_id,
      tn_variant_id: job.tn_variant_id,
      via: confirmed.via || "",
      verify: inspect || { ok: false },
      kind: WORK_MODE_ORPHANS,
    };
    state.status = "awaiting_confirm";
    sendHeartbeat().catch(() => {});
    state.stopReason =
      "Borrado enviado pero la grilla aún muestra productId " +
      job.tn_product_id +
      " / variantId " +
      job.tn_variant_id +
      " (matchCount=" +
      ((inspect && inspect.matchCount) || 0) +
      "). Revisá a mano y confirmá o marcá fallo.";
    return { ok: true, verified: false, inspect, awaiting_confirm: true };
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    pushError(`job ${job.id} (${job.gbp_code || "?"}): ${msg}`);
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

/**
 * Grid-first one job:
 * Vincular: list → Agregar Registro → fill EditNew → submit → verify present.
 * Orphans: filter → Eliminar → Borrar → Aceptar → verify gone.
 */
async function processOne({ fromBatch = false } = {}) {
  await refreshModeFromSettings();
  if (isOrphanMode()) {
    return processOneOrphan({ fromBatch });
  }
  if (state.busy) return { ok: false, error: "busy" };
  if (state.pendingConfirm) {
    return {
      ok: false,
      error:
        "Hay un job esperando confirmación manual. Confirmá o marcá fallo antes del siguiente.",
    };
  }
  const now = Date.now();
  if (!fromBatch && now - state.lastProcessAt < 1500) {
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
      kind: WORK_MODE_VINCULAR,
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
  const msg = isOrphanMode()
    ? "Operator/grid: no se verificó el borrado del huérfano en GBP"
    : "Operator/grid: no se verificó el vínculo en GBP";
  try {
    await reportFail(job.id, msg, { mode: currentMode() });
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
  state.stopReason = isOrphanMode()
    ? "No confirmado el borrado. Claim liberado."
    : "No marcado vinculado. Claim liberado.";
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
    const settings = await refreshModeFromSettings();
    const data = await claimBatch(settings.batchSize, {
      mode: currentMode(),
      q: isOrphanMode() ? settings.orphanQ : "",
    });
    const jobs = (data && data.jobs) || [];
    state.queue = jobs;
    state.status = jobs.length ? "queued" : "idle";
    if (!jobs.length) {
      pushError(
        isOrphanMode()
          ? "Claim OK pero 0 huérfanos (¿catálogo sync / filtro q / ya tombstone?)."
          : "Claim OK pero 0 jobs.",
      );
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

async function setWorkMode(workMode, orphanQ) {
  if (state.busy) return { ok: false, error: "busy" };
  if (state.batchRunning) return { ok: false, error: "Detené la cadena antes de cambiar modo." };
  if (state.pendingConfirm) {
    return { ok: false, error: "Confirmá o rechazá el job pendiente antes de cambiar modo." };
  }
  const settings = await saveWorkMode(workMode, orphanQ);
  state.workMode = settings.workMode;
  state.orphanQ = settings.orphanQ;
  state.queue = [];
  state.current = null;
  state.pendingConfirm = null;
  state.orphanPreview = null;
  state.status = "idle";
  state.lastError = "";
  state.recentErrors = [];
  state.stopReason =
    settings.workMode === WORK_MODE_ORPHANS
      ? "Modo Limpiar huérfanos. Preview o Claim lote."
      : "Modo Vincular.";
  state.paused = false;
  broadcast();
  return { ok: true, workMode: state.workMode, orphanQ: state.orphanQ };
}

async function loadOrphanPreview() {
  await refreshModeFromSettings();
  if (!isOrphanMode()) {
    return { ok: false, error: "Cambiá a Limpiar huérfanos para el preview." };
  }
  try {
    const data = await previewOrphans({ q: state.orphanQ, limit: 200 });
    state.orphanPreview = {
      total: data.total,
      source: data.source,
      catalog_synced_at: data.catalog_synced_at,
      orphans: (data.orphans || []).slice(0, 30),
      q: state.orphanQ,
    };
    broadcast();
    return { ok: true, preview: state.orphanPreview };
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    pushError(msg);
    broadcast();
    return { ok: false, error: msg };
  }
}

async function skipCurrentFail() {
  if (state.busy) return { ok: false, error: "busy" };
  if (state.pendingConfirm) return confirmFail();
  if (!state.queue.length) return { ok: false, error: "Cola vacía" };
  const job = state.queue[0];
  const msg = state.lastError || "skipped by operator";
  try {
    await reportFail(job.id, msg, { mode: currentMode() });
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

  if (msg.type === "EXT_SET_MODE") {
    setWorkMode(msg.workMode, msg.orphanQ).then(sendResponse);
    return true;
  }

  if (msg.type === "EXT_PREVIEW_ORPHANS") {
    loadOrphanPreview().then(sendResponse);
    return true;
  }

  if (msg.type === "EXT_PROCESS") {
    processOne().then(sendResponse);
    return true;
  }

  if (msg.type === "EXT_PROCESS_QUEUE") {
    toggleProcessQueue().then(sendResponse);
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
    releaseClaims(scope, { mode: currentMode() })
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
