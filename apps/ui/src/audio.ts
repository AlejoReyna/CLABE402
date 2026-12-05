const storageKey = "refillmx-muted";
let muted = false;
let context: AudioContext | undefined;

function enableAudio() {
  if (muted || typeof AudioContext === "undefined") return;
  try {
    context ??= new AudioContext();
    if (context.state === "suspended") void context.resume().catch(() => undefined);
  } catch { /* El dispositivo puede tener el audio desactivado. */ }
}

export function initAudio(button: HTMLButtonElement) {
  try { muted = localStorage.getItem(storageKey) === "true"; } catch { /* Conserva la preferencia en memoria. */ }
  const render = () => {
    const label = muted ? "Activar sonido" : "Silenciar";
    button.setAttribute("aria-pressed", String(muted));
    button.setAttribute("aria-label", label);
    if (button.dataset.iconOnly === "true") {
      button.title = label;
      const on = button.querySelector<HTMLElement>(".audio-on");
      const off = button.querySelector<HTMLElement>(".audio-off");
      if (on) on.hidden = muted;
      if (off) off.hidden = !muted;
    } else {
      button.textContent = label;
    }
  };
  button.addEventListener("click", () => {
    muted = !muted;
    try { localStorage.setItem(storageKey, String(muted)); } catch { /* Conserva la preferencia en memoria. */ }
    render();
    if (!muted) enableAudio();
  });
  const unlockAudio = () => {
    if (context?.state !== "running") enableAudio();
  };
  document.addEventListener("click", unlockAudio);
  document.addEventListener("keydown", unlockAudio);
  render();
}

export function playTone(tone: "ping" | "chime") {
  if (muted || context?.state !== "running") return;
  const audio = context;
  const notes = tone === "ping" ? [440, 554.37] : [659.25, 783.99];
  try {
    for (const [index, frequency] of notes.entries()) {
      const time = audio.currentTime + index * (tone === "ping" ? 0.045 : 0.085);
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(tone === "ping" ? 0.045 : 0.03, time + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.24);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.addEventListener("ended", () => {
        try {
          oscillator.disconnect();
          gain.disconnect();
        } catch { /* El contexto de audio ya se cerró. */ }
      }, { once: true });
      oscillator.start(time);
      oscillator.stop(time + 0.25);
    }
  } catch { /* El audio puede dejar de estar disponible durante la reproducción. */ }
}
