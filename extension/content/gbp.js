/**
 * GBP vinculación pages: fill one job (code + optional description check + TN ids).
 * Selectors aligned with the previous Gauss TN+GBP extension.
 */
(function () {
  "use strict";

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function waitForSelector(sel, timeout) {
    const limit = timeout || 15000;
    const start = performance.now();
    return new Promise((resolve, reject) => {
      const tick = () => {
        const el = document.querySelector(sel);
        if (el) return resolve(el);
        if (performance.now() - start > limit) return reject(new Error("Timeout: " + sel));
        requestAnimationFrame(tick);
      };
      tick();
    });
  }

  function normalizeText(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function skuFromAutocompleteLabel(label) {
    const text = String(label || "");
    const parts = text.split("|");
    return parts[parts.length - 1].trim();
  }

  async function pickAutocompleteExact(job) {
    const list = document.getElementById("ACitem_id_behavior_completionListElem");
    if (!list) throw new Error("Autocomplete list not found");

    const start = performance.now();
    while (performance.now() - start < 10000) {
      const style = window.getComputedStyle(list);
      const visible =
        style.display !== "none" && style.visibility !== "hidden" && list.offsetHeight > 0;
      if (visible && list.children.length) break;
      await sleep(50);
    }

    const wantCode = String(job.ean || job.gbp_code || "").trim();
    const wantDesc = normalizeText(job.gbp_description);
    const items = Array.prototype.slice.call(list.querySelectorAll("li, div, span"));
    const candidates = [];
    for (const el of items) {
      const label = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (!label) continue;
      const code = skuFromAutocompleteLabel(label);
      if (code !== wantCode) continue;
      candidates.push({ el, label });
    }

    if (candidates.length === 0) {
      throw new Error("No autocomplete hit for code " + wantCode);
    }

    let chosen = candidates;
    if (wantDesc && candidates.length > 1) {
      const byDesc = candidates.filter((c) => normalizeText(c.label).includes(wantDesc));
      if (byDesc.length === 1) chosen = byDesc;
      else if (byDesc.length === 0) {
        /* keep code-only candidates */
      } else {
        throw new Error("Multiple autocomplete hits for code+description");
      }
    }

    if (chosen.length !== 1) {
      throw new Error("Ambiguous autocomplete (" + chosen.length + ") for " + wantCode);
    }

    chosen[0].el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    chosen[0].el.click();
    await sleep(200);
  }

  function applyIds(productId, variantId) {
    const pid =
      document.getElementById("tcPrincipal_tp_0_DEtnr_id") ||
      document.querySelector('[id$="DEtnr_id"]');
    const vid =
      document.getElementById("tcPrincipal_tp_0_INtnr_variationID") ||
      document.querySelector('[id$="INtnr_variationID"]');
    if (!pid || !vid) throw new Error("TN id fields not found (open alta popup)");
    pid.value = String(productId);
    vid.value = String(variantId);
    pid.dispatchEvent(new Event("change", { bubbles: true }));
    vid.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function findOkButton() {
    const nodes = Array.prototype.slice.call(
      document.querySelectorAll('input, a, button, [id*="btnOk"]'),
    );
    const ranked = nodes.filter((el) => {
      const label = (el.value || el.textContent || el.title || "").replace(/\s+/g, " ");
      return /Agregar Registro|btnOk/i.test(label + " " + (el.id || ""));
    });
    return ranked[0] || document.getElementById("btnOk");
  }

  async function linkOne(job) {
    const code = String(job.ean || job.gbp_code || "").trim();
    if (!code) throw new Error("Job missing ean/gbp_code");
    if (job.tn_product_id == null || job.tn_variant_id == null) {
      throw new Error("Job missing tn_product_id / tn_variant_id");
    }

    const skuInput =
      document.querySelector("#tcPrincipal_tp_0_ACitem_id_act_txt") ||
      document.querySelector('[id$="ACitem_id_act_txt"]');
    if (!skuInput) {
      throw new Error("SKU field not found — open Agregar Registro / alta popup");
    }

    skuInput.focus();
    skuInput.value = "";
    skuInput.dispatchEvent(new Event("input", { bubbles: true }));
    for (const ch of code) {
      skuInput.value += ch;
      skuInput.dispatchEvent(new Event("input", { bubbles: true }));
      skuInput.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: ch }));
      await sleep(40);
    }

    await pickAutocompleteExact(job);
    applyIds(job.tn_product_id, job.tn_variant_id);

    const ok = findOkButton();
    if (!ok) throw new Error("Agregar Registro button not found");
    ok.click();
    await sleep(500);
    return { ok: true };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== "GBP_LINK_ONE") return;
    linkOne(msg.job || {})
      .then((r) => sendResponse(r))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
    return true;
  });
})();
