const manifest = chrome.runtime.getManifest();

function render(state) {
  const el = document.getElementById("status");
  const err = document.getElementById("err");
  const preview = document.getElementById("preview");
  const version = document.getElementById("version");
  const confirmBox = document.getElementById("confirmBox");
  const confirmText = document.getElementById("confirmText");

  version.textContent = `v${manifest.version} · ${(state && state.build) || "…"}`;

  if (!state) {
    el.textContent = "Sin estado";
    return;
  }
  const cur = state.current
    ? ` · actual ${state.current.gbp_code || state.current.ean || state.current.id}`
    : "";
  const pause = state.paused ? " · PAUSED" : "";
  el.textContent = `${state.status} · cola ${state.queueLen}${cur}${
    state.busy ? " · busy" : ""
  }${pause}`;

  if (state.queuePreview && state.queuePreview.length) {
    preview.textContent =
      "Cola: " +
      state.queuePreview
        .map((j) => `${j.id}:${j.gbp_code || j.ean || "?"}`)
        .join(", ") +
      (state.queueLen > state.queuePreview.length ? "…" : "");
  } else {
    preview.textContent = "";
  }

  if (state.pendingConfirm) {
    confirmBox.style.display = "block";
    confirmText.textContent =
      `Job ${state.pendingConfirm.id} (${state.pendingConfirm.gbp_code || state.pendingConfirm.ean})` +
      (state.pendingConfirm.via ? ` · submit ${state.pendingConfirm.via}` : "") +
      " — ¿está en la lista GBP?";
  } else {
    confirmBox.style.display = "none";
  }

  const bits = [];
  if (state.stopReason) bits.push(state.stopReason);
  if (state.lastError) bits.push(state.lastError);
  if (state.recentErrors && state.recentErrors.length > 1) {
    bits.push("— últimos —\n" + state.recentErrors.slice(-3).join("\n"));
  }
  err.textContent = bits.join("\n\n");
}

function refresh() {
  chrome.runtime.sendMessage({ type: "EXT_GET_STATE" }, (resp) => {
    if (chrome.runtime.lastError) {
      document.getElementById("err").textContent = chrome.runtime.lastError.message;
      return;
    }
    if (resp && resp.state) render(resp.state);
  });
}

function pollWhileBusy() {
  let n = 0;
  const tick = setInterval(() => {
    refresh();
    n += 1;
    if (n > 80) clearInterval(tick);
  }, 700);
}

document.getElementById("claim").addEventListener("click", () => {
  document.getElementById("err").textContent = "";
  chrome.runtime.sendMessage({ type: "EXT_CLAIM" }, (resp) => {
    if (chrome.runtime.lastError) {
      document.getElementById("err").textContent = chrome.runtime.lastError.message;
      return;
    }
    if (resp && !resp.ok) {
      document.getElementById("err").textContent = resp.error || "claim failed";
    }
    refresh();
  });
});

document.getElementById("process").addEventListener("click", () => {
  document.getElementById("err").textContent = "";
  chrome.runtime.sendMessage({ type: "EXT_PROCESS" }, (resp) => {
    if (chrome.runtime.lastError) {
      document.getElementById("err").textContent = chrome.runtime.lastError.message;
      return;
    }
    if (resp && !resp.ok) {
      document.getElementById("err").textContent = resp.error || "process failed";
    }
    refresh();
    pollWhileBusy();
  });
});

document.getElementById("confirmOk").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "EXT_CONFIRM_SUCCESS" }, (resp) => {
    if (resp && !resp.ok) {
      document.getElementById("err").textContent = resp.error || "confirm failed";
    }
    refresh();
  });
});

document.getElementById("confirmFail").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "EXT_CONFIRM_FAIL" }, () => refresh());
});

document.getElementById("skip").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "EXT_SKIP_FAIL" }, () => refresh());
});

document.getElementById("releaseServer").addEventListener("click", () => {
  document.getElementById("err").textContent = "";
  chrome.runtime.sendMessage({ type: "EXT_RELEASE_SERVER", scope: "mine" }, (resp) => {
    if (chrome.runtime.lastError) {
      document.getElementById("err").textContent = chrome.runtime.lastError.message;
      return;
    }
    if (resp && !resp.ok) {
      document.getElementById("err").textContent = resp.error || "release failed";
    } else if (resp) {
      document.getElementById("err").textContent = `Liberados en Publicar: ${resp.released ?? 0}`;
    }
    refresh();
  });
});

document.getElementById("clear").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "EXT_CLEAR_QUEUE" }, () => refresh());
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "EXT_STATE") render(msg.state);
});

refresh();
