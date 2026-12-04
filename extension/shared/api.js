/** Talk to ML-Publicar with the operator browser session (cookies). */

import { loadSettings } from "./config.js";

const VINCULAR_PREFIX = "/tiendanube/vincular/extension";
const ORPHANS_PREFIX = "/tiendanube/gestion/extension/orphans";

async function request(path, { method = "GET", body } = {}) {
  const { appBaseUrl } = await loadSettings();
  const url = `${appBaseUrl}${path}`;
  const init = {
    method,
    credentials: "include",
    headers: { Accept: "application/json" },
  };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const msg = (data && (data.error || data.detail)) || res.statusText || "request failed";
    const err = new Error(String(msg));
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function prefixFor(mode) {
  return mode === "orphans" ? ORPHANS_PREFIX : VINCULAR_PREFIX;
}

/** Claim up to `limit` pending jobs (server lease). */
export async function claimBatch(limit, { mode = "vincular", q = "" } = {}) {
  const settings = await loadSettings();
  const size = Math.min(settings.batchSizeMax, Math.max(1, limit ?? settings.batchSize));
  const body = { limit: size };
  if (mode === "orphans" && q) body.q = String(q);
  return request(`${prefixFor(mode)}/claim`, {
    method: "POST",
    body,
  });
}

/** Read-only orphan preview (managers). */
export async function previewOrphans({ q = "", limit = 200 } = {}) {
  const params = new URLSearchParams();
  if (q) params.set("q", String(q));
  if (limit) params.set("limit", String(limit));
  const qs = params.toString();
  return request(`${ORPHANS_PREFIX}${qs ? `?${qs}` : ""}`);
}

export async function reportSuccess(jobId, { mode = "vincular" } = {}) {
  return request(`${prefixFor(mode)}/${jobId}/success`, { method: "POST", body: {} });
}

export async function reportFail(jobId, error, { mode = "vincular" } = {}) {
  return request(`${prefixFor(mode)}/${jobId}/fail`, {
    method: "POST",
    body: { error: String(error || "failed") },
  });
}

/** Mark job in-progress so Publicar Liberar skips it (~90s TTL on server). */
export async function heartbeat(jobId, { mode = "vincular" } = {}) {
  return request(`${prefixFor(mode)}/${jobId}/heartbeat`, {
    method: "POST",
    body: {},
  });
}

/** Active claims for this operator (sync local queue after Liberar in the app). */
export async function listClaims({ mode = "vincular" } = {}) {
  return request(`${prefixFor(mode)}/claims`);
}

/** Release server-side claim leases (after Vaciar cola local without Skip). */
export async function releaseClaims(scope = "mine", { mode = "vincular" } = {}) {
  return request(`${prefixFor(mode)}/release-claims`, {
    method: "POST",
    body: { scope: scope === "all" ? "all" : "mine" },
  });
}
