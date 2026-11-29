// Intruder "voices": natural-sounding mumbling (not words) matched to each speech bubble.
// Length follows the text, pitch follows the character (male/female/old/deep), loudness follows intensity.
import { mumble } from './audio.js';

let volume = 0.7;
let busyUntil = 0;
let lastWeight = 0;

const PROFILE = {
  grandpa: { pitch: 108, rate: 4.6, breath: 0.25, shake: 0.25, fScale: 0.95, rasp: 0.35 },
  grandma: { pitch: 215, rate: 4.2, breath: 0.2, shake: 0.6, fScale: 1.15, rasp: 0.1 },
  hider: { pitch: 78, rate: 3.6, breath: 0.45, shake: 0.05, fScale: 0.88, rasp: 0.5 },
  squatterM: { pitch: 128, rate: 6.2, breath: 0.15, shake: 0.05, fScale: 1.0, rasp: 0.15 },
  squatterF: { pitch: 205, rate: 6.0, breath: 0.15, shake: 0.05, fScale: 1.17, rasp: 0.05 },
};

function hash(str) {
  let h = 0;
  for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) | 0;
  return h;
}

export function unlockVoice() { /* nothing needed: uses the game's audio */ }
export function setVoiceVolume(v) { volume = v; }

/** Mumble a speech bubble's line. */
export function speak(type, id, text, dist = 0, female = false) {
  if (volume <= 0.01) return;
  const line = String(text).replace(/\*[^*]*\*/g, ' ').trim();
  const words = line.split(/\s+/).filter((w) => /[a-z]/i.test(w));
  if (!words.length) return;
  const key = type === 'squatter' ? (female ? 'squatterF' : 'squatterM') : type;
  const prof = PROFILE[key] || PROFILE.squatterM;
  // intensity: caps and exclamation = louder, "..." and questions = softer
  const letters = line.replace(/[^a-z]/gi, '');
  const caps = letters.length ? letters.replace(/[^A-Z]/g, '').length / letters.length : 0;
  const bangs = (line.match(/!/g) || []).length;
  let loud = 0.4 + Math.min(0.5, bangs * 0.15 + (caps > 0.6 ? 0.3 : 0));
  if (/\.\.\.|…/.test(line)) loud -= 0.2;
  loud = Math.max(0.15, Math.min(1, loud)) * volume;
  // roughly 1.4 syllables per word
  const syllables = Math.max(2, Math.min(16, Math.round(letters.length / 3.2)));
  const weight = loud * Math.max(0, 1 - dist / 20);
  const now = performance.now();
  if (now < busyUntil && weight <= lastWeight + 0.1) return; // don't stack voices on top of each other
  const h = hash(id);
  const dur = mumble({
    ...prof,
    pitch: prof.pitch * (1 + ((h % 9) - 4) * 0.025) * (1 + loud * 0.18),
    rate: prof.rate * (1 + loud * 0.15),
    loud,
    syllables,
    dist,
  });
  busyUntil = now + dur * 1000;
  lastWeight = weight;
}

export function stopVoices() { busyUntil = 0; }
