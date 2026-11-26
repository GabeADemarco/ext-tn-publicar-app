(function () {
  "use strict";

  function textOf(el) {
    return ((el && (el.value || el.textContent || el.title || el.alt)) || "").replace(/\s+/g, " ").trim();
  }

  function visible(el) {
    if (!el) return false;
    var st = window.getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden") return false;
    return el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0;
  }

  function closestBy(el, pred) {
    var n = el;
    while (n && n !== document) {
      if (pred(n)) return n;
      n = n.parentElement;
    }
    return null;
  }

  function extractPostBack(el) {
    if (!el) return null;
    var href = (el.getAttribute && el.getAttribute("href")) || "";
    var onclick = (el.getAttribute && el.getAttribute("onclick")) || "";
    var combined = href + " " + onclick;
    var m = combined.match(/__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]/);
    if (m) return { target: m[1], argument: m[2] };
    m = combined.match(/WebForm_DoPostBackWithOptions\s*\(\s*new\s+WebForm_PostBackOptions\s*\(\s*['"]([^'"]+)['"]/);
    if (m) return { target: m[1], argument: "" };
    if (el.name) return { target: el.name, argument: "" };
    return null;
  }

  function firePostBack(el) {
    var type = String(el && el.type || "").toLowerCase();
    if (el && el.tagName === "INPUT" && type === "image") {
      var form = el.form || document.getElementById("aspnetForm") || document.forms[0];
      if (!form || !el.name) return { ok: false, error: "Botón imagen sin form/name" };
      ["x", "y"].forEach(function (axis) {
        var full = el.name + "." + axis;
        var input = form.querySelector('input[name="' + full + '"]');
        if (!input) {
          input = document.createElement("input");
          input.type = "hidden";
          input.name = full;
          form.appendChild(input);
        }
        input.value = "8";
      });
      HTMLFormElement.prototype.submit.call(form);
      return { ok: true, via: "image-xy-submit" };
    }
    if (typeof window.Page_ClientValidate === "function") {
      try { window.Page_ClientValidate(); } catch (e) {}
    }
    var pb = extractPostBack(el);
    if (pb && typeof window.__doPostBack === "function") {
      window.__doPostBack(pb.target, pb.argument || "");
      return { ok: true, via: "doPostBack", pb: pb };
    }
    if (typeof window.WebForm_DoPostBackWithOptions === "function" && pb) {
      window.WebForm_DoPostBackWithOptions(new window.WebForm_PostBackOptions(pb.target, pb.argument || "", true, "", "", false, true));
      return { ok: true, via: "DoPostBackWithOptions", pb: pb };
    }
    var form = (el && el.form) || document.getElementById("aspnetForm") || document.forms[0];
    var eventTarget = document.getElementById("__EVENTTARGET");
    if (form && eventTarget && pb) {
      eventTarget.value = pb.target;
      var eventArg = document.getElementById("__EVENTARGUMENT");
      if (eventArg) eventArg.value = pb.argument || "";
      HTMLFormElement.prototype.submit.call(form);
      return { ok: true, via: "eventtarget-submit", pb: pb };
    }
    return { ok: false, error: "No pude postbackear el control", hasDoPostBack: typeof window.__doPostBack === "function" };
  }

  function findControl(prefixes, labelRe) {
    var i;
    for (i = 0; i < prefixes.length; i++) {
      var id = prefixes[i];
      var el = document.getElementById(id);
      if (el) {
        var clickable = closestBy(el, function (n) {
          return n.tagName === "A" || (n.tagName === "INPUT" && /button|submit|image/i.test(n.type || ""));
        });
        return clickable || el;
      }
    }
    if (labelRe) {
      var nodes = document.querySelectorAll("a, input, button, span");
      for (i = 0; i < nodes.length; i++) {
        if (labelRe.test(textOf(nodes[i])) && visible(nodes[i])) {
          return closestBy(nodes[i], function (n) {
            return n.tagName === "A" || n.tagName === "INPUT" || n.tagName === "BUTTON";
          }) || nodes[i];
        }
      }
    }
    return null;
  }

  function sanitizeId(value, label, allowZero) {
    var s = String(value == null ? "" : value).trim().replace(/\s+/g, "");
    if (/e\+/i.test(s)) return { ok: false, error: label + " en notación científica (revisá Excel): " + s };
    if (!/^\d+$/.test(s)) return { ok: false, error: label + " inválido: " + value };
    if (s === "0" && !allowZero) return { ok: false, error: label + " no puede estar vacío (0)" };
    return { ok: true, value: s };
  }

  function nativeInputValue(el, value) {
    if (!el) return;
    try {
      var proto = el.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, "value");
      if (desc && desc.set) {
        desc.set.call(el, value);
        return;
      }
    } catch (e) {}
    el.value = value;
  }

  function enableFilterInput(el) {
    if (!el) return;
    el.disabled = false;
    el.removeAttribute("disabled");
    if (el.type === "number") el.type = "text";
    el.removeAttribute("max");
    el.removeAttribute("min");
  }

  function hardClearFilter(el) {
    if (!el) return;
    enableFilterInput(el);
    nativeInputValue(el, "");
  }

  function forceEmptyFilter(el) {
    if (!el) return;
    enableFilterInput(el);
    try { el.focus(); el.select(); } catch (e) {}
    var guard = 0;
    while (readFilterInput(el) && guard < 48) {
      el.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Backspace", code: "Backspace", keyCode: 8, which: 8, bubbles: true
      }));
      nativeInputValue(el, readFilterInput(el).slice(0, -1));
      el.dispatchEvent(new KeyboardEvent("keyup", {
        key: "Backspace", code: "Backspace", keyCode: 8, which: 8, bubbles: true
      }));
      guard++;
    }
    nativeInputValue(el, "");
    try { el.defaultValue = ""; } catch (e) {}
  }

  function unlockEqualsFields(ddlId, fromId, toId) {
    var from = document.getElementById(fromId);
    if (!from || !from.disabled) return;
    if (typeof window.fnjs_control_behavior === "function") {
      try { window.fnjs_control_behavior(ddlId, fromId, toId, "", ""); } catch (e) {}
    }
    enableFilterInput(from);
    var to = document.getElementById(toId);
    enableFilterInput(to);
  }

  function typeFilterInputSync(el, text) {
    enableFilterInput(el);
    try { el.focus(); } catch (e) {}
    hardClearFilter(el);
    var i, ch, code, partial;
    for (i = 0; i < text.length; i++) {
      ch = text.charAt(i);
      code = ch.charCodeAt(0);
      partial = text.substring(0, i + 1);
      el.dispatchEvent(new KeyboardEvent("keydown", {
        key: ch, charCode: code, keyCode: code, which: code, bubbles: true
      }));
      nativeInputValue(el, partial);
      el.dispatchEvent(new KeyboardEvent("keyup", {
        key: ch, charCode: code, keyCode: code, which: code, bubbles: true
      }));
    }
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function replaceFilterInput(el, value) {
    if (!el) return false;
    enableFilterInput(el);
    try { el.focus(); el.select(); } catch (e) {}
    hardClearFilter(el);
    if (document.execCommand) {
      try {
        el.focus();
        document.execCommand("selectAll", false, null);
        document.execCommand("delete", false, null);
        if (document.execCommand("insertText", false, value)) {
          el.dispatchEvent(new Event("change", { bubbles: true }));
          if (readFilterInput(el) === value) return true;
        }
      } catch (e) {}
    }
    typeFilterInputSync(el, value);
    return readFilterInput(el) === value;
  }

  function readFilterInput(el) {
    if (!el) return "";
    return String(el.value || "").trim().replace(/\s+/g, "");
  }

  function setEqualsFilter(ddlId, fromId, toId, value, allowZero) {
    var clean = sanitizeId(value, fromId, allowZero);
    if (!clean.ok) return clean;
    value = clean.value;

    var ddl = document.getElementById(ddlId);
    if (!ddl) return { ok: false, error: "No está " + ddlId + ". ¿Estás en el gestor de vinculaciones?" };

    var from = document.getElementById(fromId);
    var to = document.getElementById(toId);
    if (!from) return { ok: false, error: "No está " + fromId };

    ddl.value = "0";
    ddl.dispatchEvent(new Event("change", { bubbles: true }));
    unlockEqualsFields(ddlId, fromId, toId);

    forceEmptyFilter(from);
    if (to) forceEmptyFilter(to);

    if (!replaceFilterInput(from, value)) {
      forceEmptyFilter(from);
      replaceFilterInput(from, value);
    }
    if (to && readFilterInput(to) !== value) {
      forceEmptyFilter(to);
      replaceFilterInput(to, value);
    }

    var readFrom = readFilterInput(from);
    var readTo = to ? readFilterInput(to) : "";
    if (readFrom !== value) {
      return {
        ok: false,
        error: "Filtro " + fromId + " quedó en " + readFrom + " (esperaba " + value + "). Usá Quitar Filtros y reintentá."
      };
    }
    return { ok: true, value: value, readFrom: readFrom, readTo: readTo };
  }

  function readFilters() {
    function val(id) {
      var el = document.getElementById(id);
      return el ? String(el.value || "").trim() : "";
    }
    return {
      ok: true,
      productIdFrom: val("TBtnr_idFrom"),
      productIdTo: val("TBtnr_idTo"),
      variantFrom: val("TBtnr_variationIDFrom"),
      variantTo: val("TBtnr_variationIDTo")
    };
  }

  function clickClearFilters() {
    var el = document.getElementById("wucIB_ClearFilters_LB") ||
      document.getElementById("wucIB_ClearFilters_pnlI") ||
      document.getElementById("wucIB_ClearFilters_pnlC") ||
      document.getElementById("wucIB_ClearFilters_SP") ||
      document.querySelector('[id*="wucIB_ClearFilters"]') ||
      document.getElementById("wucIB_Clear_LB") ||
      document.getElementById("wucIB_Clear_SP") ||
      document.querySelector('[id*="wucIB_Clear"]');
    if (!el) {
      el = findControl([
        "wucIB_ClearFilters_LB",
        "wucIB_ClearFilters_pnlI",
        "wucIB_ClearFilters_pnlC",
        "wucIB_ClearFilters_SP",
        "wucIB_Clear_LB",
        "wucIB_Clear_pnlI",
        "wucIB_Clear_SP"
      ], /Quitar Filtros/i);
    }
    if (!el) {
      var nodes = document.querySelectorAll("input, a, button, span");
      var i;
      for (i = 0; i < nodes.length; i++) {
        if (/Quitar Filtros/i.test(textOf(nodes[i])) && visible(nodes[i])) {
          el = nodes[i];
          break;
        }
      }
    }
    if (!el) return { ok: false, skipped: true, error: "No encontré Quitar Filtros" };

    var clickable = closestBy(el, function (n) {
      if (n.tagName === "A") return true;
      if (n.tagName === "INPUT" && /button|submit|image/i.test(n.type || "")) return true;
      var href = (n.getAttribute && n.getAttribute("href")) || "";
      var onclick = (n.getAttribute && n.getAttribute("onclick")) || "";
      return /__doPostBack|WebForm_DoPostBack/i.test(href + " " + onclick);
    }) || document.getElementById("wucIB_ClearFilters_pnlI") || el;

    var pb = firePostBack(clickable);
    if (pb && pb.ok) return Object.assign({ ok: true, target: clickable.id || "" }, pb);
    clickable.click();
    return { ok: true, via: "click-clear-filters", target: clickable.id || el.id || "" };
  }

  function resetFilterFields() {
    ["TBtnr_idFrom", "TBtnr_idTo", "TBtnr_variationIDFrom", "TBtnr_variationIDTo"].forEach(function (id) {
      forceEmptyFilter(document.getElementById(id));
    });
    return readFilters();
  }

  function dataRows() {
    var table = document.getElementById("grdData");
    if (!table) return [];
    return Array.prototype.filter.call(table.querySelectorAll("tr"), function (tr) {
      return tr.classList.contains("rowstyle") || tr.classList.contains("rowastyle");
    });
  }

  function rowPair(tr) {
    var cells = tr.querySelectorAll("td");
    if (cells.length < 7) return null;
    return {
      productId: (cells[5].innerText || "").replace(/\s+/g, "").trim(),
      variantId: (cells[6].innerText || "").replace(/\s+/g, "").trim(),
      tr: tr
    };
  }

  function sameId(a, b) {
    return String(a == null ? "" : a).trim() === String(b == null ? "" : b).trim();
  }

  function matchingRows(productId, variantId) {
    return dataRows().map(rowPair).filter(function (row) {
      return row && sameId(row.productId, productId) && sameId(row.variantId, variantId);
    });
  }

  function pageKind() {
    var href = String(window.location.href || "");
    var borrar = document.getElementById("btnOk_SP");
    if (borrar && /Borrar Registro/i.test(textOf(borrar))) return "deletePopup";
    if (borrar && /Agregar Registro/i.test(textOf(borrar))) return "addPopup";
    if (/wfmGenericEditNew/i.test(href)) return "other";
    if (/wfmGeneric\.aspx/i.test(href) && document.getElementById("DDLtnr_id")) return "list";
    return "other";
  }

  function setFilters(args) {
    resetFilterFields();

    var pid = setEqualsFilter("DDLtnr_id", "TBtnr_idFrom", "TBtnr_idTo", args.productId);
    if (!pid.ok) return pid;
    var vid = setEqualsFilter("DDLtnr_variationID", "TBtnr_variationIDFrom", "TBtnr_variationIDTo", args.variantId, true);
    if (!vid.ok) return vid;
    var read = readFilters();
    return {
      ok: true,
      productId: pid.value,
      variantId: vid.value,
      filters: read
    };
  }

  function clickInsert() {
    var el = findControl(["wucIB_Insert_LB", "wucIB_Insert_pnlI", "wucIB_Insert_SP"], /^Agregar Registro$/i);
    if (!el) return { ok: false, error: "No encontré Agregar Registro en la grilla" };
    var combined = ((el.getAttribute && el.getAttribute("href")) || "") + " " +
      ((el.getAttribute && el.getAttribute("onclick")) || "");
    if (/jsfnShowNoModalDialog/i.test(combined) || !/__doPostBack|WebForm_DoPostBack/i.test(combined)) {
      el.click();
      return { ok: true, via: "click-insert" };
    }
    return firePostBack(el);
  }

  function clickSearch() {
    var el = document.getElementById("wucIB_Search_LB") ||
      findControl(["wucIB_Search_pnlI", "wucIB_Search_SP"], /^Buscar$/i);
    if (!el) return { ok: false, error: "No encontré el botón Buscar" };
    var clickable = closestBy(el, function (n) {
      return n.id === "wucIB_Search_LB" || n.tagName === "A" ||
        (n.tagName === "INPUT" && /button|submit|image/i.test(n.type || ""));
    }) || el;
    var pb = firePostBack(clickable);
    if (pb && pb.ok) return pb;
    clickable.click();
    return { ok: true, via: "click-search-fallback", prev: pb };
  }

  function waitSearchDone(maxMs) {
    maxMs = maxMs || 4000;
    return new Promise(function (resolve) {
      var settled = false;
      function done(via) {
        if (settled) return;
        settled = true;
        resolve({ ok: true, via: via });
      }
      var started = Date.now();
      function pollIdle() {
        if (Date.now() - started >= maxMs) {
          done("timeout");
          return;
        }
        try {
          var prm = window.Sys && window.Sys.WebForms && window.Sys.WebForms.PageRequestManager &&
            window.Sys.WebForms.PageRequestManager.getInstance();
          if (prm && typeof prm.get_isInAsyncPostBack === "function" && !prm.get_isInAsyncPostBack()) {
            setTimeout(function () { done("idle"); }, 120);
            return;
          }
        } catch (e) {}
        setTimeout(pollIdle, 120);
      }
      try {
        var prm = window.Sys && window.Sys.WebForms && window.Sys.WebForms.PageRequestManager &&
          window.Sys.WebForms.PageRequestManager.getInstance();
        if (prm && typeof prm.add_endRequest === "function") {
          var handler = function () {
            try { prm.remove_endRequest(handler); } catch (e) {}
            setTimeout(function () { done("endRequest"); }, 120);
          };
          prm.add_endRequest(handler);
          setTimeout(pollIdle, 120);
          setTimeout(function () { done("timeout"); }, maxMs);
          return;
        }
      } catch (e) {}
      setTimeout(function () { done("no-ajax"); }, Math.min(maxMs, 900));
    });
  }

  function clickRefresh() {
    var el = document.getElementById("wucRefreshGrid_LB") ||
      findControl(["wucRefreshGrid_pnlC", "wucRefreshGrid_pnlI"], null);
    if (!el) {
      el = document.querySelector('[id*="wucRefreshGrid"]');
    }
    if (!el) return { ok: false, error: "No encontré el botón Refrescar (wucRefreshGrid)" };
    var clickable = closestBy(el, function (n) {
      return n.id === "wucRefreshGrid_LB" || n.tagName === "A" ||
        (n.tagName === "INPUT" && /button|submit|image/i.test(n.type || ""));
    }) || el;
    var pb = firePostBack(clickable);
    if (pb && pb.ok) return pb;
    clickable.click();
    return { ok: true, via: "click-refresh-fallback", prev: pb };
  }

  function inspectGrid(args) {
    var table = document.getElementById("grdData");
    if (!table) {
      return {
        ok: true,
        matchCount: 0,
        dataRowCount: 0,
        productId: String(args.productId),
        variantId: String(args.variantId),
        emptyGrid: true
      };
    }
    var rows = matchingRows(args.productId, args.variantId);
    return {
      ok: true,
      matchCount: rows.length,
      dataRowCount: dataRows().length,
      productId: String(args.productId),
      variantId: String(args.variantId)
    };
  }

  function clickDelete(args) {
    var rows = matchingRows(args.productId, args.variantId);
    if (rows.length === 0) return { ok: false, error: "No hay fila con esos IDs. No borré nada." };
    if (rows.length > 1) return { ok: false, error: "Hay " + rows.length + " filas con esos IDs. No borré nada." };
    var btn = rows[0].tr.querySelector('input[title="Eliminar Registro"]');
    if (!btn) return { ok: false, error: "No encontré el botón rojo en la fila" };
    btn.click();
    return { ok: true, via: "click-eliminar" };
  }

  function clickBorrar() {
    var el = findControl(["btnOk_LB", "btnOk_pnlI", "btnOk_SP", "btnOk"], /Borrar Registro/i);
    if (!el) return { ok: false, error: "No encontré Borrar Registro" };
    return firePostBack(el);
  }

  function clickAceptar() {
    var el = findControl([
      "wucMB_wucMB_btnOk_LB",
      "wucMB_wucMB_btnOk_pnlI",
      "wucMB_wucMB_btnOk_SP"
    ], /^Aceptar$/i);
    if (!el) return { ok: false, error: "No encontré Aceptar" };
    if (typeof window.wucMB_btnOk_Click1 === "function") {
      try { window.wucMB_btnOk_Click1(); } catch (e) {}
    }
    return firePostBack(el);
  }

  function hasAceptar() {
    var el = document.getElementById("wucMB_wucMB_btnOk_LB") || document.getElementById("wucMB_wucMB_btnOk_SP");
    return !!(el && visible(el));
  }

  window.__gaussUnlink = function (cmd, args) {
    args = args || {};
    switch (cmd) {
      case "pageKind": return { ok: true, kind: pageKind() };
      case "setFilters": return setFilters(args);
      case "readFilters": return readFilters();
      case "clickClearFilters": return clickClearFilters();
      case "resetFilterFields": return resetFilterFields();
      case "clickInsert": return clickInsert();
      case "clickSearch": return clickSearch();
      case "waitSearchDone": return waitSearchDone();
      case "clickRefresh": return clickRefresh();
      case "inspectGrid": return inspectGrid(args);
      case "clickDelete": return clickDelete(args);
      case "clickBorrar": return clickBorrar();
      case "clickAceptar": return clickAceptar();
      case "hasAceptar": return { ok: true, visible: hasAceptar() };
      default: return { ok: false, error: "cmd desconocido: " + cmd };
    }
  };
})();

window.__gaussGbpGrid = window.__gaussUnlink;
