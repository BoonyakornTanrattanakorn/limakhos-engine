/**
 * Tiny synthesized sound effects (no audio assets): a wooden "clack" for moves,
 * a heavier double clack for captures, a rising chirp for kings and a chord at game end.
 * Everything goes through one lazily created AudioContext, which browsers only
 * allow to start after a user gesture; before that, sounds are silently skipped.
 */

export type SoundKind = "move" | "capture" | "king" | "start" | "end" | "lowTime";

type AudioCtor = typeof AudioContext;

let ctx: AudioContext | null = null;
let enabled = true;

export function setSoundEnabled(on: boolean): void {
  enabled = on;
}

export function isSoundEnabled(): boolean {
  return enabled;
}

function getContext(): AudioContext | null {
  if (ctx) return ctx;
  if (typeof window === "undefined") return null;
  const Ctor: AudioCtor | undefined =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    ctx = null;
  }
  return ctx;
}

/** Wake the audio context on a user gesture so later (engine / opponent) moves can be heard. */
export function unlockAudio(): void {
  const c = getContext();
  if (c && c.state === "suspended") {
    void c.resume().catch(() => undefined);
  }
}

function noiseBuffer(c: AudioContext, seconds: number): AudioBuffer {
  const length = Math.max(1, Math.floor(c.sampleRate * seconds));
  const buffer = c.createBuffer(1, length, c.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = (Math.random() * 2 - 1) * (1 - i / length);
  }
  return buffer;
}

function clack(c: AudioContext, at: number, gain: number, pitch: number): void {
  const noise = c.createBufferSource();
  noise.buffer = noiseBuffer(c, 0.06);
  const filter = c.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = pitch * 2.2;
  filter.Q.value = 1.1;
  const noiseGain = c.createGain();
  noiseGain.gain.setValueAtTime(gain, at);
  noiseGain.gain.exponentialRampToValueAtTime(0.0008, at + 0.06);
  noise.connect(filter).connect(noiseGain).connect(c.destination);
  noise.start(at);

  const osc = c.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime(pitch, at);
  osc.frequency.exponentialRampToValueAtTime(pitch * 0.55, at + 0.09);
  const oscGain = c.createGain();
  oscGain.gain.setValueAtTime(gain * 0.9, at);
  oscGain.gain.exponentialRampToValueAtTime(0.0008, at + 0.11);
  osc.connect(oscGain).connect(c.destination);
  osc.start(at);
  osc.stop(at + 0.12);
}

function tone(c: AudioContext, at: number, freq: number, dur: number, gain: number): void {
  const osc = c.createOscillator();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(freq, at);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(gain, at + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0008, at + dur);
  osc.connect(g).connect(c.destination);
  osc.start(at);
  osc.stop(at + dur + 0.02);
}

export function playSound(kind: SoundKind): void {
  if (!enabled) return;
  const c = getContext();
  if (!c || c.state !== "running") return;
  const t = c.currentTime + 0.005;
  switch (kind) {
    case "move":
      clack(c, t, 0.34, 260);
      break;
    case "capture":
      clack(c, t, 0.46, 210);
      clack(c, t + 0.075, 0.38, 180);
      break;
    case "king":
      clack(c, t, 0.3, 260);
      tone(c, t + 0.06, 523.25, 0.16, 0.12);
      tone(c, t + 0.14, 783.99, 0.2, 0.12);
      break;
    case "start":
      tone(c, t, 440, 0.14, 0.1);
      tone(c, t + 0.09, 660, 0.18, 0.1);
      break;
    case "end":
      tone(c, t, 392, 0.45, 0.12);
      tone(c, t, 493.88, 0.45, 0.1);
      tone(c, t, 587.33, 0.45, 0.1);
      break;
    case "lowTime":
      tone(c, t, 880, 0.08, 0.1);
      break;
  }
}
