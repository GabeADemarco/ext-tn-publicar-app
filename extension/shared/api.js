/** Talk to ML-Publicar with the operator browser session (cookies). */

import { loadSettings } from "./config.js";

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

/** Claim up to `limit` pending jobs (server lease). */
export async function claimBatch(limit) {
  const settings = await loadSettings();
  const size = Math.min(settings.batchSizeMax, Math.max(1, limit ?? settings.batchSize));
  return request("/tiendanube/vincular/extension/claim", {
    method: "POST",
    body: { limit: size },
  });
}

export async function reportSuccess(jobId) {
  return request(`/tiendanube/vincular/extension/${jobId}/success`, { method: "POST", body: {} });
}

export async function reportFail(jobId, error) {
  return request(`/tiendanube/vincular/extension/${jobId}/fail`, {
    method: "POST",
    body: { error: String(error || "failed") },
  });
}

/** Mark job in-progress so Publicar Liberar skips it (~90s TTL on server). */
export async function heartbeat(jobId) {
  return request(`/tiendanube/vincular/extension/${jobId}/heartbeat`, {
    method: "POST",
    body: {},
  });
}

/** Active claims for this operator (sync local queue after Liberar in the app). */
export async function listClaims() {
  return request("/tiendanube/vincular/extension/claims");
}

/** Release server-side claim leases (after Vaciar cola local without Skip). */
export async function releaseClaims(scope = "mine") {
  return request("/tiendanube/vincular/extension/release-claims", {
    method: "POST",
    body: { scope: scope === "all" ? "all" : "mine" },
  });
}
