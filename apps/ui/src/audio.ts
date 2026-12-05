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
  muted = localStorage.getItem(storageKey) === "true";
  const render = () => {
    button.setAttribute("aria-pressed", String(muted));
    button.textContent = muted ? "Activar sonido" : "Silenciar";
  };
  button.addEventListener("click", () => {
    muted = !muted;
    localStorage.setItem(storageKey, String(muted));
    render();
    if (!muted) enableAudio();
  });
  document.addEventListener("click", () => {
    if (context?.state !== "running") enableAudio();
  });
  render();
}

export function playTone(tone: "ping" | "chime") {
  if (muted || context?.state !== "running") return;
  const audio = context;
  const notes = tone === "ping" ? [440, 554.37] : [659.25, 783.99];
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
      oscillator.disconnect();
      gain.disconnect();
    }, { once: true });
    oscillator.start(time);
    oscillator.stop(time + 0.25);
  }
}
