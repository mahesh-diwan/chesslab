const FILES = {
  move: "/sounds/Move.ogg",
  capture: "/sounds/Capture.ogg",
  check: "/sounds/Check.ogg",
  error: "/sounds/Error.ogg",
};

const cache = new Map();
let ctx = null;
let unlocked = false;

function audioCtx() {
  if (typeof window === "undefined") return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!ctx) ctx = new Ctx();
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}

export function unlockAudio() {
  if (unlocked || typeof window === "undefined") return;
  unlocked = true;
  const c = audioCtx();
  try {
    if (c && c.state === "suspended") c.resume().catch(() => {});
    // tiny silent buffer to unlock webaudio on iOS/Safari
    if (c) {
      const b = c.createBuffer(1, 1, c.sampleRate);
      const src = c.createBufferSource();
      src.buffer = b;
      src.connect(c.destination);
      src.start(0);
    }
  } catch {}
  // unlock HTMLAudio
  try {
    const a = clip("move");
    if (a) {
      a.volume = 0.001;
      const p = a.play();
      if (p && typeof p.then === "function") {
        p.then(() => { try { a.pause(); a.currentTime = 0; a.volume = 0.9; } catch {} }).catch(() => {});
      }
    }
  } catch {}
}

function ensureUnlocked() {
  if (typeof window === "undefined") return;
  if (unlocked) { audioCtx(); return; }
  const once = () => {
    unlockAudio();
    window.removeEventListener("pointerdown", once, true);
    window.removeEventListener("keydown", once, true);
    window.removeEventListener("touchstart", once, true);
  };
  window.addEventListener("pointerdown", once, true);
  window.addEventListener("keydown", once, true);
  window.addEventListener("touchstart", once, true);
}
ensureUnlocked();

function clip(name) {
  if (typeof Audio === "undefined") return null;
  const src = FILES[name];
  if (!src) return null;
  if (!cache.has(src)) {
    const a = new Audio(src);
    a.preload = "auto";
    a.volume = 0.9;
    cache.set(src, a);
  }
  const base = cache.get(src);
  const node = base.cloneNode(true);
  node.volume = base.volume;
  return node;
}

function playFile(name, { volume = 0.9, rate = 1, fallback } = {}) {
  try {
    const a = clip(name);
    if (!a) { fallback?.(); return false; }
    a.volume = volume;
    a.playbackRate = rate;
    const p = a.play();
    if (p && typeof p.catch === "function") p.catch(() => { try { fallback?.(); } catch {} });
    return true;
  } catch {
    try { fallback?.(); } catch {}
    return false;
  }
}

// synth fallback (used when file play fails / unavailable)
function tone({ freq = 220, endFreq, type = "sine", gain = 0.05, dur = 0.12, when = 0, attack = 0.008, release = 0.08 }) {
  const c = audioCtx();
  if (!c) return;
  const t0 = c.currentTime + when;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur + release);
  osc.connect(g).connect(c.destination);
  osc.start(t0);
  osc.stop(t0 + dur + release + 0.02);
}
function noise({ gain = 0.05, dur = 0.08, when = 0, high = 1800, low = 80, attack = 0.002 }) {
  const c = audioCtx();
  if (!c) return;
  const t0 = c.currentTime + when;
  const size = Math.max(1, Math.floor(c.sampleRate * (dur + 0.05)));
  const buffer = c.createBuffer(1, size, c.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < size; i++) data[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource();
  src.buffer = buffer;
  const filter = c.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(high, t0);
  const hp = c.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.setValueAtTime(low, t0);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur + 0.04);
  src.connect(filter).connect(hp).connect(g).connect(c.destination);
  src.start(t0);
}
function thock(strength = 1) {
  noise({ gain: 0.09 * strength, dur: 0.05, high: 900, low: 60, attack: 0.001 });
  tone({ freq: 140, endFreq: 72, type: "sine", gain: 0.1 * strength, dur: 0.16, attack: 0.002, release: 0.1 });
}

const PIECE_RATE = { p: 1, n: 1.08, b: 1.04, r: 0.92, q: 0.96, k: 0.86 };

export function playMoveSound(move, { check = false, mate = false } = {}) {
  if (!move) return;
  audioCtx();
  const piece = (move.piece || "p").toLowerCase();
  const rate = PIECE_RATE[piece] ?? 1;
  const capture = Boolean(move.captured);
  const castle = move.flags?.includes("k") || move.flags?.includes("q") || move.san === "O-O" || move.san === "O-O-O";
  const promotion = Boolean(move.promotion || move.flags?.includes("p"));

  if (mate) {
    playFile("capture", { volume: 1, rate: 0.88 });
    setTimeout(() => playFile("check", { volume: 1, rate: 0.92 }), 70);
    thock(1.1);
    tone({ freq: 110, endFreq: 55, type: "sine", gain: 0.07, dur: 0.35, when: 0.06 });
    return;
  }

  if (castle) {
    playFile("move", { volume: 0.95, rate: 0.9 });
    setTimeout(() => playFile("move", { volume: 0.8, rate: 1.02 }), 110);
    click();
    return;
  }

  if (promotion) {
    playFile(capture ? "capture" : "move", { volume: 1, rate: capture ? 0.98 : 1.02 });
    tone({ freq: 440, endFreq: 880, type: "triangle", gain: 0.04, dur: 0.16, when: 0.05 });
    tone({ freq: 660, endFreq: 1320, type: "sine", gain: 0.025, dur: 0.18, when: 0.1 });
    return;
  }

  if (capture) {
    playFile("capture", { volume: 1, rate: Math.max(0.84, rate - 0.02), fallback: () => thock(0.7) });
    thock(0.45); // extra weight
  } else {
    playFile("move", { volume: 0.95, rate, fallback: () => thock(0.25) });
    // subtle piece color
    if (piece === "n") tone({ freq: 520, endFreq: 390, type: "triangle", gain: 0.012, dur: 0.07, when: 0.02 });
    if (piece === "b") tone({ freq: 620, endFreq: 480, type: "sine", gain: 0.01, dur: 0.09, when: 0.02 });
    if (piece === "q") tone({ freq: 260, endFreq: 180, type: "sine", gain: 0.012, dur: 0.12, when: 0.015 });
    if (piece === "k" || piece === "r") thock(0.2);
  }

  if (check) {
    setTimeout(() => playFile("check", { volume: 0.95, rate: 1 }), 40);
  }
}

function click() {
  noise({ gain: 0.03, dur: 0.015, high: 2600, low: 300, attack: 0.0008 });
}

export function playUiSound(kind = "tap") {
  audioCtx();
  if (kind === "success") {
    playFile("move", { volume: 0.7, rate: 1.3 });
    tone({ freq: 660, endFreq: 990, type: "sine", gain: 0.02, dur: 0.1, when: 0.03 });
    return;
  }
  if (kind === "error") {
    playFile("error", { volume: 0.7, rate: 0.9 });
    return;
  }
  click();
  tone({ freq: 520, endFreq: 340, type: "sine", gain: 0.01, dur: 0.04 });
}
