/** Default settings (no secrets). */

export const DEFAULTS = {
  /** ML-Publicar origin (no trailing slash). Local or prod with /publicar. */
  appBaseUrl: "http://127.0.0.1:8000",
  /** How many pending jobs to claim per request. */
  batchSize: 10,
  /** Max batch size allowed in options. */
  batchSizeMax: 20,
  /** Auto-claim when idle and GBP page is ready. */
  autoClaim: false,
};

export async function loadSettings() {
  const stored = await chrome.storage.sync.get(DEFAULTS);
  const batchSize = Math.min(
    DEFAULTS.batchSizeMax,
    Math.max(1, Number(stored.batchSize) || DEFAULTS.batchSize),
  );
  return {
    appBaseUrl: String(stored.appBaseUrl || DEFAULTS.appBaseUrl).replace(/\/$/, ""),
    batchSize,
    batchSizeMax: DEFAULTS.batchSizeMax,
    autoClaim: Boolean(stored.autoClaim),
  };
}
