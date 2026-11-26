/**
 * GBP vinculación: fill one job into the Agregar Registro SKU autocomplete.
 * Prefix ** + code (legacy linker). Clears ASP.NET TextBoxWatermark before typing.
 */
(function () {
  "use strict";

  const AUTOCOMPLETE_SETTLE_MS = 600;
  const WATERMARK_RE = /ingrese\s+texto|parciales|\*\*\s*c[oó]digo|\+\s*parciales/i;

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

  function searchCodesFor(job) {
    const codes = [];
    const gbp = String(job.gbp_code || "").trim();
    const ean = String(job.ean || "").trim();
    if (gbp) codes.push(gbp);
    if (ean && ean !== gbp) codes.push(ean);
    return codes;
  }

  function setNativeValue(input, value) {
    const proto = window.HTMLInputElement && window.HTMLInputElement.prototype;
    const desc = proto && Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) desc.set.call(input, value);
    else input.value = value;
  }

  function isVisible(el) {
    if (!el || !el.getClientRects) return false;
    const r = el.getClientRects();
    if (!r.length) return false;
    const style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
  }

  function isWatermarkValue(value) {
    return WATERMARK_RE.test(String(value || ""));
  }

  function stripWatermarkClasses(input) {
    [
      "TextBoxWatermark",
      "ajax__textbox_watermark",
      "Watermark",
      "watermark",
      "txtWatermark",
    ].forEach((c) => input.classList.remove(c));
  }

  /** SKU field next to TN ids in Agregar Registro — not a random grid search box. */
  function findSkuInput() {
    const pid =
      document.getElementById("tcPrincipal_tp_0_DEtnr_id") ||
      document.querySelector('[id$="DEtnr_id"]');
    const preferred = document.getElementById("tcPrincipal_tp_0_ACitem_id_act_txt");
    if (preferred && isVisible(preferred)) return preferred;

    const root = pid
      ? pid.closest("table") ||
        pid.closest("[id*='tcPrincipal']") ||
        pid.closest("form") ||
        document
      : document;
    const candidates = Array.prototype.slice.call(
      root.querySelectorAll('input[type="text"], input:not([type])'),
    );
    const scored = [];
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      const id = String(el.id || "");
      const name = String(el.name || "");
      const tip = String(el.title || el.placeholder || el.value || "");
      let score = 0;
      if (/ACitem_id_act_txt$/i.test(id)) score += 50;
      if (/ACitem_id/i.test(id) || /ACitem_id/i.test(name)) score += 30;
      if (WATERMARK_RE.test(tip) || WATERMARK_RE.test(el.value || "")) score += 20;
      if (pid && (el.compareDocumentPosition(pid) & Node.DOCUMENT_POSITION_FOLLOWING)) {
        score += 5;
      }
      if (score) scored.push({ el, score, id });
    }
    scored.sort((a, b) => b.score - a.score);
    if (scored[0]) return scored[0].el;
    return null;
  }

  async function clearSkuInput(input) {
    input.focus();
    input.click();
    await sleep(80);
    stripWatermarkClasses(input);
    setNativeValue(input, "");
    input.dispatchEvent(new Event("focus", { bubbles: true }));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(80);
    // Watermark extender often restores hint on blur/change — force empty again.
    if (isWatermarkValue(input.value) || input.value) {
      stripWatermarkClasses(input);
      setNativeValue(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await sleep(40);
    if (isWatermarkValue(input.value)) {
      throw new Error(
        "No pude limpiar el watermark del SKU («Ingrese texto a buscar…»). " +
          "Hacé click manual en el campo Item y reintentá Procesar. id=" +
          (input.id || "?"),
      );
    }
  }

  async function typeTextLikeHuman(input, text, keyDelay) {
    const delay = keyDelay == null ? 40 : keyDelay;
    await clearSkuInput(input);

    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      const soFar = text.slice(0, i + 1);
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
      // Always set the intended prefix (never append onto leftover watermark).
      setNativeValue(input, soFar);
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

    if (isWatermarkValue(input.value) || input.value !== text) {
      stripWatermarkClasses(input);
      setNativeValue(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    input.dispatchEvent(new Event("change", { bubbles: true }));

    if (input.value !== text) {
      throw new Error(
        "SKU field value mismatch after type. expected=[" +
          text +
          "] got=[" +
          input.value +
          "] id=" +
          (input.id || "?"),
      );
    }
  }

  async function waitForAutocompleteVisible(timeout) {
    const limit = timeout || 12000;
    const list =
      document.getElementById("ACitem_id_behavior_completionListElem") ||
      document.querySelector('[id$="ACitem_id_behavior_completionListElem"]');
    if (!list) {
      throw new Error(
        "Autocomplete list not found (¿popup Agregar Registro / campo Item abierto?)",
      );
    }

    const start = performance.now();
    while (performance.now() - start < limit) {
      const style = window.getComputedStyle(list);
      const visible =
        style.display !== "none" && style.visibility !== "hidden" && list.offsetHeight > 0;
      if (visible && list.querySelectorAll("li").length) return list;
      await sleep(50);
    }
    throw new Error(
      "Dropdown autocomplete no apareció tras tipear **+código. " +
        "Confirmá el campo Item del alta (no el buscador de la grilla).",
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
      throw new Error("Ambiguous autocomplete (" + matches.length + ") for " + wanted);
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
    setNativeValue(pid, String(productId));
    setNativeValue(vid, String(variantId));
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

  /** Wait until GBP finishes postback/refresh enough to type the next item. */
  async function waitForGbpReadyAfterSubmit(skuInput, timeoutMs) {
    const limit = timeoutMs || 45000;
    const start = performance.now();
    // Let the click start the postback.
    await sleep(800);

    while (performance.now() - start < limit) {
      const busy =
        document.readyState !== "complete" ||
        !!document.querySelector(
          ".UpdateProgress, [id*='UpdateProgress'], .aspNetAjaxBusy, #PageLoading",
        );

      const list =
        document.getElementById("ACitem_id_behavior_completionListElem") ||
        document.querySelector('[id$="ACitem_id_behavior_completionListElem"]');
      const listOpen =
        list &&
        (() => {
          const style = window.getComputedStyle(list);
          return (
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            list.offsetHeight > 0
          );
        })();

      const field =
        (skuInput && document.getElementById(skuInput.id)) || findSkuInput();
      const fieldReady =
        field &&
        isVisible(field) &&
        !field.disabled &&
        (!field.value || isWatermarkValue(field.value) || !String(field.value).trim());

      // Prefer: page quiet + SKU field back (watermark/empty) + dropdown closed.
      if (!busy && fieldReady && !listOpen && document.readyState === "complete") {
        await sleep(500);
        return { waited_ms: Math.round(performance.now() - start) };
      }
      await sleep(250);
    }

    // Soft OK: don't fail the job if GBP is slow — operator controls next click.
    return { waited_ms: limit, timed_out: true };
  }

  async function tryPickCode(skuInput, code, wantDesc) {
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

    const skuInput = findSkuInput();
    if (!skuInput) {
      throw new Error(
        "SKU/Item field not found — abrí Agregar Registro en wfmGenericEditNew " +
          "hasta ver el campo con watermark «Ingrese texto a buscar / ** Código».",
      );
    }

    const wantDesc = job.gbp_description || "";
    let lastErr = null;
    let used = codes[0];
    for (const code of codes) {
      try {
        await tryPickCode(skuInput, code, wantDesc);
        used = code;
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
    const settle = await waitForGbpReadyAfterSubmit(skuInput, 45000);
    return {
      ok: true,
      used_code: used,
      field_id: skuInput.id || "",
      gbp_wait: settle,
    };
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
