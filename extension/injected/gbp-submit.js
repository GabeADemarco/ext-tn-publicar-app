(function () {
  "use strict";

  function describe(el) {
    if (!el) return null;
    return {
      tag: el.tagName,
      id: el.id || "",
      name: el.name || "",
      type: el.type || "",
      href: ((el.getAttribute && el.getAttribute("href")) || "").slice(0, 240),
      onclick: ((el.getAttribute && el.getAttribute("onclick")) || "").slice(0, 240)
    };
  }

  function findOkButton() {
    var panel = document.getElementById("btnOk_pnlI");
    var nodes = [];
    if (panel) nodes = nodes.concat(Array.prototype.slice.call(panel.querySelectorAll("input, a, button")));
    nodes = nodes.concat(Array.prototype.slice.call(document.querySelectorAll(
      '#btnOk, input[id*="btnOk"], a[id*="btnOk"], button[id*="btnOk"], input[name*="btnOk"]'
    )));
    nodes = nodes.concat(Array.prototype.filter.call(document.querySelectorAll("a, input, button"), function (el) {
      var label = (el.value || el.textContent || el.title || el.alt || "").replace(/\s+/g, " ");
      return /Agregar Registro/i.test(label);
    }));

    var unique = [];
    nodes.forEach(function (el) {
      if (!el || unique.indexOf(el) !== -1) return;
      unique.push(el);
    });

    var ranked = unique.filter(function (el) {
      var tag = el.tagName;
      if (tag === "DIV" || tag === "SPAN" || tag === "TD" || tag === "TABLE") return false;
      return true;
    });

    function score(el) {
      var s = 0;
      var type = String(el.type || "").toLowerCase();
      var href = (el.getAttribute && el.getAttribute("href")) || "";
      var onclick = (el.getAttribute && el.getAttribute("onclick")) || "";
      if (type === "image" || type === "submit") s += 5;
      if (/__doPostBack|WebForm_DoPostBack/i.test(href + onclick)) s += 6;
      if (el.id === "btnOk" || el.name === "btnOk") s += 3;
      return s;
    }

    ranked.sort(function (a, b) { return score(b) - score(a); });
    return ranked[0] || null;
  }

  function extractPostBack(el) {
    var href = (el.getAttribute && el.getAttribute("href")) || "";
    var onclick = (el.getAttribute && el.getAttribute("onclick")) || "";
    var combined = href + " " + onclick;
    var m = combined.match(/__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]/);
    if (m) return { target: m[1], argument: m[2] };
    m = combined.match(/WebForm_DoPostBackWithOptions\s*\(\s*new\s+WebForm_PostBackOptions\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]/);
    if (m) return { target: m[1], argument: m[2] };
    if (el.name) return { target: el.name, argument: "" };
    return null;
  }

  function applyIds(productId, variantId) {
    var pid = document.getElementById("tcPrincipal_tp_0_DEtnr_id") || document.querySelector('[id$="DEtnr_id"]');
    var vid = document.getElementById("tcPrincipal_tp_0_INtnr_variationID") || document.querySelector('[id$="INtnr_variationID"]');
    if (pid && productId != null) {
      pid.value = String(productId);
      pid.dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (vid && variantId != null) {
      vid.value = String(variantId);
      vid.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function ensureCoord(form, name, axis, value) {
    var full = name + "." + axis;
    var input = form.querySelector('input[name="' + full + '"]');
    if (!input) {
      input = document.createElement("input");
      input.type = "hidden";
      input.name = full;
      form.appendChild(input);
    }
    input.value = String(value);
  }

  function submitImageButton(el) {
    var form = el.form || document.getElementById("aspnetForm") || document.forms[0];
    if (!form || !el.name) return false;
    ensureCoord(form, el.name, "x", 8);
    ensureCoord(form, el.name, "y", 8);
    form.submit();
    return true;
  }

  function nativeSubmit(el, pb) {
    var form = (el && el.form) || document.getElementById("aspnetForm") || document.forms[0];
    if (!form || !pb) return false;
    var eventTarget = document.getElementById("__EVENTTARGET");
    var eventArg = document.getElementById("__EVENTARGUMENT");
    if (!eventTarget) return false;
    eventTarget.value = pb.target;
    if (eventArg) eventArg.value = pb.argument || "";
    HTMLFormElement.prototype.submit.call(form);
    return true;
  }

  window.__gaussGbpSubmit = function (productId, variantId) {
    applyIds(productId, variantId);
    var el = findOkButton();
    var info = describe(el);
    if (!el) {
      return { ok: false, error: "No encontré Agregar Registro", hasDoPostBack: typeof window.__doPostBack === "function" };
    }

    var type = String(el.type || "").toLowerCase();
    if (el.tagName === "INPUT" && type === "image") {
      var imgOk = submitImageButton(el);
      return { ok: imgOk, via: "image-xy-submit", info: info };
    }

    var pb = extractPostBack(el);

    if (typeof window.Page_ClientValidate === "function") {
      try {
        if (window.Page_ClientValidate() === false) {
          return { ok: false, error: "Validación del formulario ASP.NET falló", info: info, pb: pb };
        }
      } catch (e) {}
    }

    if (pb && typeof window.__doPostBack === "function") {
      window.__doPostBack(pb.target, pb.argument || "");
      return { ok: true, via: "doPostBack", info: info, pb: pb };
    }

    if (nativeSubmit(el, pb)) {
      return { ok: true, via: "eventtarget-submit", info: info, pb: pb };
    }

    if (el.tagName === "INPUT" && (type === "submit" || type === "button")) {
      var form = el.form || document.forms[0];
      if (form) {
        HTMLFormElement.prototype.submit.call(form);
        return { ok: true, via: "form-submit-button", info: info };
      }
    }

    return {
      ok: false,
      error: "No pude postbackear sin click() (CSP bloquea javascript:). Clic manual sí funciona.",
      info: info,
      pb: pb,
      hasDoPostBack: typeof window.__doPostBack === "function"
    };
  };

  window.addEventListener("gauss-gbp-submit", function (e) {
    var d = e.detail || {};
    var result = window.__gaussGbpSubmit(d.productId, d.variantId);
    window.dispatchEvent(new CustomEvent("gauss-gbp-submit-result", { detail: result }));
  });
})();
