function render(state) {
  const el = document.getElementById("status");
  const err = document.getElementById("err");
  if (!state) {
    el.textContent = "Sin estado";
    return;
  }
  const cur = state.current
    ? ` · actual ${state.current.gbp_code || state.current.ean || state.current.id}`
    : "";
  el.textContent = `${state.status} · cola ${state.queueLen}${cur}${state.busy ? " · busy" : ""}`;
  const bits = [];
  if (state.stopReason) bits.push("STOP: " + state.stopReason);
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
    // Keep refreshing while linking so cola/status stay visible.
    let n = 0;
    const tick = setInterval(() => {
      refresh();
      n += 1;
      if (n > 40) clearInterval(tick);
    }, 700);
  });
});

document.getElementById("clear").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "EXT_CLEAR_QUEUE" }, () => refresh());
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "EXT_STATE") render(msg.state);
});

refresh();
