chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.type !== "OFFSCREEN_PLAY") return;
  const src = msg.src || "sounds/windows-background.wav";
  try {
    const audio = new Audio(chrome.runtime.getURL(src));
    audio.play().catch(() => {});
  } catch (_) {
    /* ignore playback errors */
  }
});
