/**
 * GBP vinculación pages: fill one job (code + optional description check + TN ids).
 * Typing/autocomplete aligned with Publicador-vinculador-TN (prefix ** + human key events).
 */
(function () {
  "use strict";

  const AUTOCOMPLETE_SETTLE_MS = 600;

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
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

  /** Codes to try in GBP SKU autocomplete (item_code first, then EAN if different). */
  function searchCodesFor(job) {
    const codes = [];
    const gbp = String(job.gbp_code || "").trim();
    const ean = String(job.ean || "").trim();
    if (gbp) codes.push(gbp);
    if (ean && ean !== gbp) codes.push(ean);
    return codes;
  }

  async function typeTextLikeHuman(input, text, keyDelay) {
    const delay = keyDelay == null ? 40 : keyDelay;
    input.focus();
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));

    for (const ch of text) {
      const code = ch.length === 1 ? ch.charCodeAt(0) : 0;
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: ch,
          code: "",
          charCode: code,
          keyCode: code,
          which: code,
          bubbles: true,
        }),
      );
      input.dispatchEvent(
        new KeyboardEvent("keypress", {
          key: ch,
          code: "",
          charCode: code,
          keyCode: code,
          which: code,
          bubbles: true,
        }),
      );
      input.value = input.value + ch;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent("keyup", {
          key: ch,
          code: "",
          charCode: code,
          keyCode: code,
          which: code,
          bubbles: true,
        }),
      );
      await sleep(delay);
    }
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function waitForAutocompleteVisible(timeout) {
    const limit = timeout || 12000;
    const list = document.getElementById("ACitem_id_behavior_completionListElem");
    if (!list) throw new Error("Autocomplete list not found (¿popup Agregar Registro abierto?)");

    const start = performance.now();
    while (performance.now() - start < limit) {
      const style = window.getComputedStyle(list);
      const visible =
        style.display !== "none" && style.visibility !== "hidden" && list.offsetHeight > 0;
      if (visible && list.querySelectorAll("li").length) return list;
      await sleep(50);
    }
    throw new Error(
      "Dropdown autocomplete no apareció (GBP suele requerir prefijo ** + código). " +
        "Confirmá que el campo SKU es el del alta.",
    );
  }

  function findExactAutocompleteItem(list, wantedSku, wantDesc) {
    const wanted = String(wantedSku || "").trim();
    const items = Array.prototype.slice.call(list.querySelectorAll("li"));
    const seen = [];
    let matches = items.filter((li) => {
      const label = String(li.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      if (!label) return false;
      const code = skuFromAutocompleteLabel(label);
      seen.push(code);
      return code === wanted;
    });

    if (matches.length === 0) {
      const sample = seen.slice(0, 8).join(" | ") || "(vacío)";
      throw new Error(
        "No autocomplete hit for code " + wanted + ". Sugerencias GBP: " + sample,
      );
    }

    if (wantDesc && matches.length > 1) {
      const desc = normalizeText(wantDesc);
      const byDesc = matches.filter((li) => normalizeText(li.textContent).includes(desc));
      if (byDesc.length === 1) matches = byDesc;
      else if (byDesc.length > 1) {
        throw new Error("Multiple autocomplete hits for code+description: " + wanted);
      }
    }

    if (matches.length !== 1) {
      throw new Error(
        "Ambiguous autocomplete (" + matches.length + ") for " + wanted,
      );
    }
    return matches[0];
  }

  function selectAutocompleteItem(item) {
    item.scrollIntoView({ block: "nearest" });
    item.dispatchEvent(
      new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window }),
    );
    item.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }),
    );
    item.dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }),
    );
    item.click();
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
    pid.dispatchEvent(new Event("input", { bubbles: true }));
    pid.dispatchEvent(new Event("change", { bubbles: true }));
    vid.dispatchEvent(new Event("input", { bubbles: true }));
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
    return (
      document.querySelector("#btnOk_pnlI, #btnOk") ||
      ranked[0] ||
      document.getElementById("btnOk")
    );
  }

  async function tryPickCode(skuInput, code, wantDesc) {
    // GBP item autocomplete: "**" + code (same as legacy linker).
    const typed = "**" + code;
    await typeTextLikeHuman(skuInput, typed);
    const list = await waitForAutocompleteVisible();
    await sleep(AUTOCOMPLETE_SETTLE_MS);
    const item = findExactAutocompleteItem(list, code, wantDesc);
    selectAutocompleteItem(item);
    await sleep(300);
  }

  async function linkOne(job) {
    const codes = searchCodesFor(job);
    if (!codes.length) throw new Error("Job missing gbp_code/ean");
    if (job.tn_product_id == null || job.tn_variant_id == null) {
      throw new Error("Job missing tn_product_id / tn_variant_id");
    }

    const skuInput =
      document.querySelector("#tcPrincipal_tp_0_ACitem_id_act_txt") ||
      document.querySelector('[id$="ACitem_id_act_txt"]');
    if (!skuInput) {
      throw new Error("SKU field not found — open Agregar Registro / alta popup");
    }

    const wantDesc = job.gbp_description || "";
    let lastErr = null;
    for (const code of codes) {
      try {
        await tryPickCode(skuInput, code, wantDesc);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastErr) throw lastErr;

    applyIds(job.tn_product_id, job.tn_variant_id);

    const ok = findOkButton();
    if (!ok) throw new Error("Agregar Registro button not found");
    ok.click();
    await sleep(500);
    return { ok: true, used_code: codes[0] };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== "GBP_LINK_ONE") return;
    linkOne(msg.job || {})
      .then((r) => sendResponse(r))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: String(err && err.message ? err.message : err),
        }),
      );
    return true;
  });
})();
