/** Default settings (no secrets). */

/** Production Publicar (Traefik strips /publicar). */
export const PROD_APP_BASE_URL = "https://apps.gaussonline.com.ar/publicar";

export const WORK_MODE_VINCULAR = "vincular";
export const WORK_MODE_ORPHANS = "orphans";

export const DEFAULTS = {
  /** ML-Publicar origin (no trailing slash). Default = prod; local via Options. */
  appBaseUrl: PROD_APP_BASE_URL,
  /** How many pending jobs to claim per request. */
  batchSize: 10,
  /** Max batch size allowed in options. */
  batchSizeMax: 20,
  /** Auto-claim when idle and GBP page is ready. */
  autoClaim: false,
  /**
   * Extension mode: ``vincular`` (Agregar Registro) or ``orphans``
   * (Limpiar huérfanos GBP sin TN).
   */
  workMode: WORK_MODE_VINCULAR,
  /** Optional q filter when claiming orphan-delete jobs. */
  orphanQ: "",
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
  const rawMode = String(stored.workMode || DEFAULTS.workMode).trim().toLowerCase();
  const workMode =
    rawMode === WORK_MODE_ORPHANS ? WORK_MODE_ORPHANS : WORK_MODE_VINCULAR;
  return {
    appBaseUrl,
    batchSize,
    batchSizeMax: DEFAULTS.batchSizeMax,
    autoClaim: Boolean(stored.autoClaim),
    workMode,
    orphanQ: String(stored.orphanQ || "").trim(),
    isLocal: isLocalAppBaseUrl(appBaseUrl),
  };
}

export async function saveWorkMode(workMode, orphanQ) {
  const mode =
    String(workMode || "").trim().toLowerCase() === WORK_MODE_ORPHANS
      ? WORK_MODE_ORPHANS
      : WORK_MODE_VINCULAR;
  await chrome.storage.sync.set({
    workMode: mode,
    orphanQ: String(orphanQ || "").trim(),
  });
  return loadSettings();
}
