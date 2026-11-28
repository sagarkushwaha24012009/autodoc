import fs from 'node:fs';
import path from 'node:path';
import type { EmotionMode } from '@shared/pipeline';
export { enhanceVoiceoverAudio } from './ffmpegRunner';

function writeStereoWav(filePath: string, sampleRate: number, left: Float32Array, right: Float32Array): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const numSamples = left.length;
  const dataSize = numSamples * 4; // 2 channels * 2 bytes
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(2, 22); // stereo
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28); // byte rate
  buf.writeUInt16LE(4, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buf.writeInt16LE(Math.round(l * 32767), offset);
    buf.writeInt16LE(Math.round(r * 32767), offset + 2);
    offset += 4;
  }

  fs.writeFileSync(filePath, buf);
}

export type BuiltinSfxKind =
  | 'soft_whoosh'
  | 'reverse_whoosh'
  | 'swipe'
  | 'pop'
  | 'notification'
  | 'soft_click'
  | 'impact'
  | 'subtle_riser';

export function ensureBuiltinSfxLibrary(sfxDir: string): Record<BuiltinSfxKind, string> {
  const sr = 44100;
  const defs: Record<BuiltinSfxKind, () => { l: Float32Array; r: Float32Array }> = {
    soft_whoosh: () => {
      const len = Math.floor(sr * 0.45);
      const l = new Float32Array(len);
      const r = new Float32Array(len);
      let lpL = 0;
      let lpR = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const env = Math.sin(Math.PI * t) ** 1.6;
        const cutoff = 0.04 + 0.22 * Math.sin(Math.PI * t);
        const nL = Math.random() * 2 - 1;
        const nR = Math.random() * 2 - 1;
        lpL += cutoff * (nL - lpL);
        lpR += cutoff * (nR - lpR);
        l[i] = lpL * env * 0.45;
        r[i] = lpR * env * 0.45;
      }
      return { l, r };
    },
    reverse_whoosh: () => {
      const len = Math.floor(sr * 0.42);
      const l = new Float32Array(len);
      const r = new Float32Array(len);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const env = t ** 2.4 * (1 - Math.max(0, t - 0.92) * 12);
        const cutoff = 0.02 + 0.35 * t;
        lp += cutoff * ((Math.random() * 2 - 1) - lp);
        l[i] = lp * env * 0.42;
        r[i] = lp * env * 0.42;
      }
      return { l, r };
    },
    swipe: () => {
      const len = Math.floor(sr * 0.28);
      const l = new Float32Array(len);
      const r = new Float32Array(len);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const env = Math.sin(Math.PI * t) * Math.exp(-t * 2.5);
        lp += 0.28 * ((Math.random() * 2 - 1) - lp);
        l[i] = lp * env * (1 - t * 0.3) * 0.45;
        r[i] = lp * env * (0.7 + t * 0.3) * 0.45;
      }
      return { l, r };
    },
    pop: () => {
      const len = Math.floor(sr * 0.14);
      const l = new Float32Array(len);
      const r = new Float32Array(len);
      let phase = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const freq = 140 + 460 * Math.exp(-t * 48);
        phase += (2 * Math.PI * freq) / sr;
        const env = Math.exp(-t * 32) * Math.min(1, i / 120);
        const s = Math.sin(phase) * env * 0.55;
        l[i] = s;
        r[i] = s;
      }
      return { l, r };
    },
    notification: () => {
      const len = Math.floor(sr * 0.55);
      const l = new Float32Array(len);
      const r = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const note1 = Math.sin(2 * Math.PI * 659.25 * t) * Math.exp(-t * 9);
        const note2 =
          t > 0.09
            ? Math.sin(2 * Math.PI * 987.77 * (t - 0.09)) * Math.exp(-(t - 0.09) * 7)
            : 0;
        const s = (note1 * 0.35 + note2 * 0.38) * Math.min(1, i / 150);
        l[i] = s;
        r[i] = s;
      }
      return { l, r };
    },
    soft_click: () => {
      const len = Math.floor(sr * 0.08);
      const l = new Float32Array(len);
      const r = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const env = Math.exp(-t * 85);
        const s = (Math.sin(2 * Math.PI * 1100 * t) * 0.4 + (Math.random() * 2 - 1) * 0.15) * env;
        l[i] = s;
        r[i] = s;
      }
      return { l, r };
    },
    impact: () => {
      const len = Math.floor(sr * 0.55);
      const l = new Float32Array(len);
      const r = new Float32Array(len);
      let phase = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const freq = 48 + 110 * Math.exp(-t * 18);
        phase += (2 * Math.PI * freq) / sr;
        const env = Math.exp(-t * 6.5) * Math.min(1, i / 90);
        const s = Math.sin(phase) * env * 0.65;
        l[i] = s;
        r[i] = s;
      }
      return { l, r };
    },
    subtle_riser: () => {
      const len = Math.floor(sr * 1.8);
      const l = new Float32Array(len);
      const r = new Float32Array(len);
      let phase = 0;
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const p = i / len;
        const freq = 160 + 380 * p * p;
        phase += (2 * Math.PI * freq) / sr;
        lp += (0.02 + 0.18 * p) * ((Math.random() * 2 - 1) - lp);
        const env = p ** 2 * Math.min(1, (1 - p) * 18);
        l[i] = (Math.sin(phase) * 0.25 + lp * 0.4) * env;
        r[i] = (Math.sin(phase * 1.003) * 0.25 + lp * 0.4) * env;
      }
      return { l, r };
    },
  };

  const out: Record<string, string> = {};
  for (const [kind, gen] of Object.entries(defs)) {
    const target = path.join(sfxDir, `${kind}.wav`);
    if (!fs.existsSync(target)) {
      const { l, r } = gen();
      writeStereoWav(target, sr, l, r);
    }
    out[kind] = target;
  }
  return out as Record<BuiltinSfxKind, string>;
}

const MOOD_SCALES: Record<EmotionMode, { baseHz: number; intervals: number[]; tempoSec: number; brightness: number }> = {
  curiosity: { baseHz: 220, intervals: [0, 3, 7, 10, 14], tempoSec: 0.75, brightness: 0.35 },
  comedy: { baseHz: 261.63, intervals: [0, 4, 7, 9, 12], tempoSec: 0.42, brightness: 0.52 },
  surprise: { baseHz: 246.94, intervals: [0, 5, 7, 11, 14], tempoSec: 0.55, brightness: 0.45 },
  tension: { baseHz: 146.83, intervals: [0, 1, 6, 7, 13], tempoSec: 0.65, brightness: 0.28 },
  emotional_moment: { baseHz: 196, intervals: [0, 4, 7, 11, 14], tempoSec: 1.15, brightness: 0.32 },
  crowded_scene: { baseHz: 233.08, intervals: [0, 2, 5, 7, 10], tempoSec: 0.5, brightness: 0.42 },
  explanation: { baseHz: 220, intervals: [0, 2, 7, 9, 12], tempoSec: 0.68, brightness: 0.36 },
  philosophical_ending: { baseHz: 174.61, intervals: [0, 4, 7, 11, 16], tempoSec: 1.35, brightness: 0.28 },
  call_to_action: { baseHz: 261.63, intervals: [0, 4, 7, 12, 16], tempoSec: 0.55, brightness: 0.46 },
};

export function generateAmbientMusicBed(
  musicDir: string,
  mood: EmotionMode,
  durationSec = 24
): string {
  const target = path.join(musicDir, `ambient_${mood}.wav`);
  if (fs.existsSync(target) && fs.statSync(target).size > 10000) {
    return target;
  }

  const sr = 44100;
  const totalSamples = Math.max(sr * 6, Math.floor(sr * durationSec));
  const l = new Float32Array(totalSamples);
  const r = new Float32Array(totalSamples);
  const cfg = MOOD_SCALES[mood] ?? MOOD_SCALES.explanation;

  const padFreqs = [
    cfg.baseHz * 0.5,
    cfg.baseHz,
    cfg.baseHz * Math.pow(2, cfg.intervals[2] / 12),
    cfg.baseHz * Math.pow(2, cfg.intervals[3] / 12),
  ];

  // Warm ambient stereo pad + gentle harmonic pulse
  const stepSamples = Math.floor(sr * cfg.tempoSec);
  const loopFadeSamples = Math.floor(sr * 1.5);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sr;
    const swell = 0.72 + 0.28 * Math.sin((2 * Math.PI * t) / 8);

    let padL = 0;
    let padR = 0;
    for (let k = 0; k < padFreqs.length; k++) {
      const f = padFreqs[k];
      const detune = (k % 2 === 0 ? 1 : -1) * 0.0025;
      const harmonic = Math.sin(2 * Math.PI * f * (1 + detune) * t);
      const second = Math.sin(2 * Math.PI * f * 2 * (1 - detune) * t) * 0.22 * cfg.brightness;
      const weight = 0.14 / (1 + k * 0.25);
      padL += (harmonic + second) * weight * (k % 2 === 0 ? 1.05 : 0.85);
      padR += (harmonic + second) * weight * (k % 2 === 0 ? 0.85 : 1.05);
    }

    // Gentle plucked motif note per beat step
    const stepIdx = Math.floor(i / stepSamples);
    const stepPos = (i % stepSamples) / sr;
    const interval = cfg.intervals[(stepIdx * 3 + (stepIdx % 2)) % cfg.intervals.length];
    const pluckFreq = cfg.baseHz * 2 * Math.pow(2, interval / 12);
    const pluckEnv = Math.exp(-stepPos * 4.5) * Math.min(1, stepPos * 45);
    const pluck =
      (Math.sin(2 * Math.PI * pluckFreq * stepPos) +
        Math.sin(2 * Math.PI * pluckFreq * 2 * stepPos) * 0.2) *
      pluckEnv *
      0.16;

    const pan = stepIdx % 2 === 0 ? 0.65 : 0.35;
    let fade = 1;
    if (i < loopFadeSamples) fade = i / loopFadeSamples;
    else if (i > totalSamples - loopFadeSamples) fade = (totalSamples - i) / loopFadeSamples;

    l[i] = (padL * swell + pluck * (1 - pan)) * fade;
    r[i] = (padR * swell + pluck * pan) * fade;
  }

  writeStereoWav(target, sr, l, r);
  return target;
}
