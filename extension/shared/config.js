/** Default settings (no secrets). */

/** Production Publicar (Traefik strips /publicar). */
export const PROD_APP_BASE_URL = "https://apps.gaussonline.com.ar/publicar";

export const DEFAULTS = {
  /** ML-Publicar origin (no trailing slash). Default = prod; local via Options. */
  appBaseUrl: PROD_APP_BASE_URL,
  /** How many pending jobs to claim per request. */
  batchSize: 10,
  /** Max batch size allowed in options. */
  batchSizeMax: 20,
  /** Auto-claim when idle and GBP page is ready. */
  autoClaim: false,
};

export function isLocalAppBaseUrl(url) {
  const raw = String(url || "")
    .trim()
    .toLowerCase()
    .replace(/\/$/, "");
  if (!raw) return false;
  try {
    const host = new URL(raw).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
  } catch {
    return /127\.0\.0\.1|localhost/.test(raw);
  }
}

export async function loadSettings() {
  const stored = await chrome.storage.sync.get(DEFAULTS);
  const batchSize = Math.min(
    DEFAULTS.batchSizeMax,
    Math.max(1, Number(stored.batchSize) || DEFAULTS.batchSize),
  );
  const appBaseUrl = String(stored.appBaseUrl || DEFAULTS.appBaseUrl).replace(/\/$/, "");
  return {
    appBaseUrl,
    batchSize,
    batchSizeMax: DEFAULTS.batchSizeMax,
    autoClaim: Boolean(stored.autoClaim),
    isLocal: isLocalAppBaseUrl(appBaseUrl),
  };
}
