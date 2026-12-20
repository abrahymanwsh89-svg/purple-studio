/* PURPLE STUDIO AUTO - browser engine: analysis, compositing, encoding.
   Everything here runs on the device. No server, no upload, no paid API. */

import { OUT_W, OUT_H, FPS, clamp, clipDuration, clipStartTimes, seek, loadMediaElement } from './core.js';

export const LOOKS = {
  none: 'none',
  vivid: 'saturate(1.35) contrast(1.08)',
  warm: 'sepia(0.16) saturate(1.15)',
  cool: 'hue-rotate(-10deg) saturate(1.12)',
  noir: 'grayscale(1) contrast(1.2)',
  film: 'contrast(1.12) saturate(0.9) sepia(0.08)',
  teal: 'hue-rotate(-14deg) saturate(1.22) contrast(1.1)',
  dream: 'blur(1.4px) saturate(1.2) brightness(1.05)',
};

export const TRANSITIONS = ['none', 'fade', 'dissolve', 'slide', 'wipe', 'circle'];

export const TEMPLATES = {
  tiktok: {
    label: 'TikTok', ratio: '9:16',
    frame: { w: 1080, h: 1920 },
    safe: { top: 0.06, bottom: 0.24 },      // bottom UI bar + caption stays above it
    targetDuration: 21,
    caption: { font: 'kufi', anim: 'pop', position: 'center', size: 1.15, mode: 'word' },
    note: 'كابشن كبير في النص، كلمة كلمة — ستايل تيك توك',
  },
  shorts: {
    label: 'YouTube Shorts', ratio: '9:16',
    frame: { w: 1080, h: 1920 },
    safe: { top: 0.05, bottom: 0.18 },
    targetDuration: 30,
    caption: { font: 'kufi', anim: 'bounce', position: 'bottom', size: 1.0, mode: 'line' },
    note: 'كابشن أسفل الشاشة بسطر كامل',
  },
  reels: {
    label: 'Instagram Reels', ratio: '9:16',
    frame: { w: 1080, h: 1920 },
    safe: { top: 0.08, bottom: 0.26 },
    targetDuration: 25,
    caption: { font: 'kufi', anim: 'glow', position: 'center', size: 1.05, mode: 'word' },
    note: 'تأثير Glow مع كلمة كلمة',
  },
  light: {
    label: 'نسخة خفيفة (موبايل ضعيف)', ratio: '9:16',
    frame: { w: 720, h: 1280 },
    safe: { top: 0.06, bottom: 0.22 },
    targetDuration: 20,
    caption: { font: 'kufi', anim: 'pop', position: 'center', size: 1.1, mode: 'word' },
    note: 'دقة أقل = ذاكرة أقل ووقت تصدير أقصر',
  },
};

/* ------------------------------------------------------------- analysis --- */

function smallCanvas(w = 96, h = 54) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

function frameSignature(ctx, w, h) {
  const data = ctx.getImageData(0, 0, w, h).data;
  const n = data.length / 4;
  const gray = new Float32Array(n);
  const hist = new Float32Array(32);      // luma histogram
  const color = new Float32Array(64);     // RGB 4x4x4 histogram, catches hue-only cuts
  let luma = 0, sr = 0, sg = 0, sb = 0;
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    gray[p] = y;
    hist[Math.min(31, Math.floor(y / 8))] += 1;
    color[((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6)] += 1;
    luma += y; sr += r; sg += g; sb += b;
  }
  for (let i = 0; i < 32; i++) hist[i] /= n;
  for (let i = 0; i < 64; i++) color[i] /= n;
  return { gray, hist, color, luma: luma / n, meanRGB: [sr / n, sg / n, sb / n] };
}

function histDistance(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d / 2; // 0..1
}

/**
 * Local analysis: scene detection from real frame histograms sampled on a canvas,
 * plus per-shot motion, sharpness (variance of Laplacian) and audio level.
 * Nothing leaves the device and nothing here is a model - it is plain signal math.
 */
export async function analyzeAsset(asset, { sampleFps = 2.5, onProgress, onNote } = {}) {
  const started = performance.now();
  const el = await loadMediaElement(asset);
  const duration = asset.kind === 'image' ? 0 : (el.duration || asset.duration || 0);
  const W = 96, H = 54;
  const c = smallCanvas(W, H);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const lapCanvas = smallCanvas(160, 90);
  const lapCtx = lapCanvas.getContext('2d', { willReadFrequently: true });

  const step = 1 / sampleFps;
  const samples = [];
  const total = Math.max(1, Math.ceil(duration / step));
  for (let i = 0; i < total; i++) {
    const t = Math.min(duration - 0.02, i * step);
    if (t < 0) break;
    await seek(el, t);
    ctx.drawImage(el, 0, 0, W, H);
    const sig = frameSignature(ctx, W, H);
    samples.push({ t, gray: sig.gray, hist: sig.hist, color: sig.color, luma: sig.luma, meanRGB: sig.meanRGB });
    if (onProgress && i % 6 === 0) onProgress(0.05 + 0.75 * (i / total));
    if (i % 12 === 11) await new Promise((r) => setTimeout(r, 0));   // keep the UI responsive
  }
  if (!samples.length) return { duration, cuts: [], shots: [], sampledFrames: 0, threshold: 0, ms: 0 };

  // frame-to-frame distance (histogram) and pixel motion
  const diffs = [];
  for (let i = 1; i < samples.length; i++) {
    const a0 = samples[i - 1].meanRGB, a1 = samples[i].meanRGB;
    const rgbDist = (Math.abs(a0[0] - a1[0]) + Math.abs(a0[1] - a1[1]) + Math.abs(a0[2] - a1[2])) / 765;
    const hd = Math.max(
      histDistance(samples[i - 1].hist, samples[i].hist),
      0.8 * histDistance(samples[i - 1].color, samples[i].color),
      1.5 * rgbDist,
    );
    let px = 0;
    const a = samples[i - 1].gray, b = samples[i].gray;
    for (let k = 0; k < a.length; k++) px += Math.abs(a[k] - b[k]);
    diffs.push({ t: samples[i].t, hd, motion: px / (a.length * 255) });
  }

  // adaptive threshold: mean + k * std of the histogram distances
  const hds = diffs.map((d) => d.hd);
  const mean = hds.reduce((a, b) => a + b, 0) / Math.max(1, hds.length);
  const std = Math.sqrt(hds.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, hds.length));
  // adaptive: relative to this clip's own frame-to-frame distances
  const sorted = [...hds].sort((a, b) => a - b);
  const p90 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))] || 0;
  const threshold = Math.max(0.075, Math.min(mean + 1.6 * std, Math.max(0.075, p90)));
  const minGap = 0.5;
  const cuts = [];
  for (let i = 1; i < diffs.length - 1; i++) {
    const d = diffs[i];
    const isPeak = d.hd >= diffs[i - 1].hd && d.hd >= diffs[i + 1].hd;
    if (d.hd >= threshold && isPeak && (!cuts.length || d.t - cuts[cuts.length - 1] > minGap)) cuts.push(+d.t.toFixed(2));
  }

  // audio level per shot (RMS), decoded once
  let audioBuf = null;
  try {
    audioBuf = asset.hasAudio === false ? null : await decodeAudio(asset);
  } catch (e) { audioBuf = null; }

  const bounds = [0, ...cuts, duration];
  const shots = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const start = bounds[i], end = bounds[i + 1];
    if (end - start < 0.4) continue;
    const inShot = diffs.filter((d) => d.t > start && d.t <= end);
    const motion = inShot.length ? inShot.reduce((a, b) => a + b.motion, 0) / inShot.length : 0;

    // sharpness: variance of the Laplacian on a sampled frame from the middle of the shot
    let sharpness = 0;
    const mid = samples.find((smp) => smp.t >= start + (end - start) / 2) || samples.find((smp) => smp.t >= start);
    if (mid) sharpness = laplacianVarianceGray(mid.gray, W, H);

    // audio level: RMS over the shot window
    let audio = 0;
    if (audioBuf) {
      const a0 = Math.floor(start * audioBuf.sampleRate);
      const a1 = Math.min(audioBuf.length, Math.floor(end * audioBuf.sampleRate));
      const ch = audioBuf.getChannelData(0);
      let sum = 0, n = 0;
      for (let k = a0; k < a1; k += 8) { sum += ch[k] * ch[k]; n++; }
      audio = n ? Math.sqrt(sum / n) : 0;
    }
    shots.push({
      start: +start.toFixed(2), end: +end.toFixed(2), duration: +(end - start).toFixed(2),
      motion: +motion.toFixed(4), sharpness: +sharpness.toFixed(1), audio: +audio.toFixed(4),
    });
    if (onProgress) onProgress(0.8 + 0.15 * (i / Math.max(1, bounds.length - 2)));
  }

  // score 0..1 from motion, sharpness, audio and a short-form friendly length
  const maxMotion = Math.max(0.0001, ...shots.map((s) => s.motion));
  const maxSharp = Math.max(0.0001, ...shots.map((s) => s.sharpness));
  const maxAudio = Math.max(0.0001, ...shots.map((s) => s.audio));
  shots.forEach((s) => {
    const m = Math.min(1, s.motion / maxMotion);
    const sh = Math.min(1, s.sharpness / maxSharp);
    const au = Math.min(1, s.audio / maxAudio);
    const len = s.duration >= 1.5 && s.duration <= 6 ? 1 : s.duration < 1 ? 0.25 : 0.65;
    s.score = +(0.40 * m + 0.30 * sh + 0.15 * au + 0.15 * len).toFixed(3);
  });

  if (onProgress) onProgress(1);
  return {
    duration, cuts, shots, threshold: +threshold.toFixed(3),
    sampledFrames: samples.length, sampleFps,
    meanDiff: +mean.toFixed(3), stdDiff: +std.toFixed(3),
    ms: Math.round(performance.now() - started),
    hasAudio: !!audioBuf,
  };
}

function laplacianVarianceGray(gray, w, h) {
  let sum = 0, sumSq = 0, n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
      sum += lap; sumSq += lap * lap; n++;
    }
  }
  if (!n) return 0;
  const m = sum / n;
  return Math.max(0, sumSq / n - m * m);
}

function laplacianVariance(ctx, w, h) {
  const data = ctx.getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  let sum = 0, sumSq = 0, n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
      sum += lap; sumSq += lap * lap; n++;
    }
  }
  if (!n) return 0;
  const mean = sum / n;
  return Math.max(0, sumSq / n - mean * mean);
}

/** Pick the strongest shots and drop the weak ones, keeping chronological order. */
export function bestShots(analysis, targetSeconds = 20) {
  const ranked = [...analysis.shots].sort((a, b) => b.score - a.score);
  const chosen = [];
  let total = 0;
  for (const s of ranked) {
    if (total >= targetSeconds) break;
    chosen.push(s);
    total += s.duration;
  }
  return chosen.sort((a, b) => a.start - b.start);
}

/** Propose 15-30s cuts built from the highest scoring contiguous shots. */
export function buildShorts(analysis, { min = 15, max = 30 } = {}) {
  const shots = analysis.shots || [];
  const windows = [];
  for (let i = 0; i < shots.length; i++) {
    let dur = 0;
    let score = 0;
    for (let j = i; j < shots.length; j++) {
      dur += shots[j].duration;
      score += shots[j].score;
      if (dur >= min && dur <= max) {
        windows.push({
          from: i, to: j,
          start: shots[i].start, end: shots[j].end,
          duration: +dur.toFixed(2),
          avg: +(score / (j - i + 1)).toFixed(3),
        });
      }
      if (dur > max) break;
    }
  }
  windows.sort((a, b) => b.avg - a.avg);
  const picked = [];
  for (const w of windows) {
    if (picked.some((p) => !(w.end <= p.start || w.start >= p.end))) continue;
    picked.push(w);
    if (picked.length >= 4) break;
  }
  return picked.sort((a, b) => a.start - b.start);
}

export function clipsFromShots(shots, assetId, { transition = 'dissolve', duration = 0.22 } = {}) {
  // A multi-shot video must look like it came from the same studio as a single
  // take: same grades, same vignette, grain and light leak, and no zoom.
  const looks = ['vivid', 'warm', 'teal', 'film'];
  return shots.map((s, i) => ({
    id: `clp_${Math.random().toString(36).slice(2, 9)}`,
    assetId,
    inPoint: s.start,
    outPoint: s.end,
    transition: i === 0 ? 'none' : transition,
    transitionDuration: duration,
    motion: 'none',
    look: looks[i % looks.length],
    speed: 1,
    volume: 1,
    fx: { vignette: 0.30 + (i % 2) * 0.16, grain: 0.10, leak: i % 3 === 1 ? 0.55 : 0 },
  }));
}

/* ------------------------------------------------------- auto montage --- */
/* A single continuous take is not a montage. When the shot finder returns one
   shot, cut it into 2-3 second segments whose boundaries sit in the quietest
   part of the speech, then give every segment a different punch-in and a
   different grade, so the result reads as edited even though nothing was cut
   in the source. */
function rmsEnvelope(buf, step = 0.05) {
  const sr = buf.sampleRate;
  const ch = buf.getChannelData(0);
  const win = Math.max(1, Math.floor(sr * step));
  const n = Math.floor(ch.length / win);
  const env = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    const a = i * win;
    for (let k = 0; k < win; k += 4) { const v = ch[a + k]; sum += v * v; }
    env[i] = Math.sqrt(sum / Math.max(1, win / 4));
  }
  return { step, env };
}

function valleyNear(envelope, t, radius) {
  const { step, env } = envelope;
  const center = Math.round(t / step);
  const span = Math.max(1, Math.round(radius / step));
  let best = center, bestV = Infinity;
  for (let i = Math.max(1, center - span); i <= Math.min(env.length - 2, center + span); i++) {
    const v = env[i];
    if (v < bestV) { bestV = v; best = i; }
  }
  return best * step;
}

/* Cuts and caption lines are one decision, not two. Everything below works
   off the same RMS envelope and the same phrase list, so a cut cannot land in
   the middle of a word and a caption line cannot straddle a cut. */

/** Speech phrases: start/end pairs of the stretches where he is actually
    talking. Adaptive threshold so a quiet room and a loud room both work. */
export function speechPhrases(envelope) {
  const { step, env } = envelope;
  const sorted = Array.from(env).sort((a, b) => a - b);
  const peak = sorted[Math.floor(sorted.length * 0.98)] || 0.001;
  const floor = sorted[Math.floor(sorted.length * 0.15)] || 0;
  const thr = Math.max(0.012, floor + (peak - floor) * 0.16);
  const raw = [];
  let start = -1;
  for (let i = 0; i < env.length; i++) {
    const loud = env[i] > thr;
    if (loud && start < 0) start = i;
    if (!loud && start >= 0) { raw.push([start * step, i * step]); start = -1; }
  }
  if (start >= 0) raw.push([start * step, env.length * step]);
  // a breath inside a word is not a break, and a click is not a phrase
  const merged = [];
  for (const p of raw) {
    const last = merged[merged.length - 1];
    if (last && p[0] - last[1] < 0.12) last[1] = p[1];
    else merged.push([p[0], p[1]]);
  }
  return merged.filter((p) => p[1] - p[0] >= 0.14);
}

/** Every moment the picture is allowed to cut: the middle of a silence, and
    the edges of caption lines (the viewer is already reading something new
    there, so the cut is invisible). */
export function cutCandidates(phrases, captions, duration) {
  const out = [];
  for (let i = 1; i < phrases.length; i++) {
    const a = phrases[i - 1][1];
    const b = phrases[i][0];
    if (b - a > 0.10) out.push({ t: +((a + b) / 2).toFixed(2), kind: 'silence', w: Math.min(1, (b - a) / 0.4) });
  }
  const insideSpeech = (t) => (phrases || []).some((p) => t > p[0] + 0.08 && t < p[1] - 0.08);
  for (const cap of captions || []) {
    for (const t of [cap.start, cap.end]) {
      // a caption edge only counts when he is not talking there: a badly
      // timed line must never drag a cut into the middle of a word
      if (t > 0.5 && t < duration - 0.5 && !insideSpeech(t)) out.push({ t: +t.toFixed(2), kind: 'caption', w: 1 });
    }
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

/** Pick the cut times: near the rhythm target, but on a real break. A break
    is a silence between phrases or a caption line edge, so a cut never lands
    in the middle of a word unless the take has no pause at all in range. */
export function planCuts({ phrases, envelope, captions, duration, minSeg = 2.0, maxSeg = 3.0 }) {
  const cands = cutCandidates(phrases || [], captions, duration);
  const cuts = [];
  let t = 0;
  let i = 0;
  while (t + 1.4 + 0.4 < duration) {
    const target = t + minSeg + ((i * 0.37) % 1) * (maxSeg - minSeg);
    const lo = t + 1.4;
    const hi = Math.min(duration - 0.5, t + maxSeg + 2.0);
    let best = null;
    let bestScore = Infinity;
    for (const c of cands) {
      if (c.t < lo || c.t > hi) continue;
      const seg = c.t - t;
      const score = Math.abs(c.t - target)
        + Math.max(0, minSeg - seg) * 0.8
        + Math.max(0, seg - maxSeg) * 0.5
        - c.w * 0.25
        - (c.kind === 'caption' ? 0.15 : 0);
      if (score < bestScore) { bestScore = score; best = c; }
    }
    let t2;
    if (best) {
      t2 = best.t;
    } else if (envelope) {
      // no pause in range: take the quietest frame in the window, which is
      // the gap between two words rather than the middle of one
      const { step, env } = envelope;
      const a = Math.round(lo / step);
      const b = Math.min(env.length - 2, Math.round(hi / step));
      let bi = a, bv = Infinity;
      for (let k = Math.max(1, a); k <= b; k++) if (env[k] < bv) { bv = env[k]; bi = k; }
      t2 = bi * step;
    } else {
      t2 = Math.min(duration - 0.5, target);
    }
    t2 = +t2.toFixed(2);
    cuts.push(t2);
    t = t2;
    i++;
  }
  return cuts;
}

export async function buildAutoMontage(analysis, asset, { minSeg = 2.0, maxSeg = 3.0, captions = null } = {}) {
  const duration = analysis.duration || asset.duration || 0;
  let envelope = null;
  let phrases = [];
  try {
    const buf = await decodeAudio(asset);
    if (buf) { envelope = rmsEnvelope(buf); phrases = speechPhrases(envelope); }
  } catch (e) { envelope = null; phrases = []; }

  let cuts;
  if (phrases.length >= 2) {
    cuts = planCuts({ phrases, envelope, captions, duration, minSeg, maxSeg });
  } else {
    // no usable speech: fall back to a plain rhythm so the take still cuts
    cuts = [];
    let t = 0;
    let i = 0;
    while (t + minSeg + 0.4 < duration) {
      const target = Math.min(duration - 0.5, t + minSeg + ((i * 0.37) % 1) * (maxSeg - minSeg));
      cuts.push(+target.toFixed(2));
      t = target;
      i++;
    }
  }
  const bounds = [0, ...cuts, duration];
  const looks = ['vivid', 'warm', 'teal', 'film'];
  const out = [];
  for (let k = 0; k < bounds.length - 1; k++) {
    const start = +bounds[k].toFixed(2);
    const end = +bounds[k + 1].toFixed(2);
    if (end - start < 0.4) continue;
    out.push({
      id: `clp_${Math.random().toString(36).slice(2, 9)}`,
      assetId: asset.id,
      inPoint: start,
      outPoint: end,
      // a dissolve reads as an edit; a flash does not, so never use one here
      transition: out.length === 0 ? 'none' : 'dissolve',
      transitionDuration: 0.22,
      motion: 'none',   // he asked for no zoom and no punch-in: the picture must not move
      look: looks[k % looks.length],
      speed: 1,
      volume: 1,
      fx: { vignette: 0.30 + (k % 2) * 0.16, grain: 0.10, leak: k % 3 === 1 ? 0.55 : 0 },
    });
  }
  return out;
}

/** Split any caption line that a cut falls inside, so the words break where
    the picture breaks. Words keep their own times. Returns how many lines
    were split. */
export function splitCaptionsAtCuts(project) {
  const caps = project.captions || [];
  const clips = project.clips || [];
  if (!caps.length || clips.length < 2) return 0;
  const starts = clipStartTimes(project);
  const bounds = [];
  for (let i = 1; i < clips.length; i++) bounds.push(starts[i]);
  let splits = 0;
  // A line that already ends within 0.3s of a cut is nudged onto the cut
  // instead of being chopped: a 0.4s caption flashes and reads as a glitch.
  const sortedCaps = caps.slice().sort((a, b) => (a.start || 0) - (b.start || 0));
  for (let i = 0; i < sortedCaps.length; i++) {
    const cap = sortedCaps[i];
    for (const b of bounds) {
      const s0 = cap.start || 0;
      const e0 = cap.end || 0;
      const prevEnd = i > 0 ? (sortedCaps[i - 1].end || 0) : 0;
      const nextStart = i < sortedCaps.length - 1 ? (sortedCaps[i + 1].start || 0) : Infinity;
      if (Math.abs(s0 - b) < 0.3 && b - prevEnd > 0.05 && e0 - b >= 0.7) cap.start = b;
      else if (Math.abs(e0 - b) < 0.3 && nextStart - b > 0.05 && b - s0 >= 0.7) cap.end = b;
    }
  }
  const outCaps = [];
  for (const cap of sortedCaps) {
    const s0 = cap.start || 0;
    const e0 = cap.end || 0;
    const inside = bounds.filter((b) => b > s0 + 0.12 && b < e0 - 0.12).sort((a, b) => a - b);
    if (!inside.length) { outCaps.push(cap); continue; }
    const words = (cap.words && cap.words.length)
      ? cap.words
      : (() => {
          const parts = (cap.text || '').split(/\s+/).filter(Boolean);
          const span = Math.max(0.1, e0 - s0);
          const step = span / Math.max(1, parts.length);
          return parts.map((w, i) => ({ w, start: s0 + i * step, end: s0 + (i + 1) * step }));
        })();
    let rest = words.map((w) => ({ ...w }));
    let cursor = s0;
    const edges = [...inside, e0];
    for (const b of edges) {
      const left = rest.filter((w) => (w.start ?? s0) < b - 0.001);
      const right = rest.filter((w) => (w.start ?? s0) >= b - 0.001);
      if (!left.length) break;
      outCaps.push({
        ...cap,
        id: `cap_${Math.random().toString(36).slice(2, 9)}`,
        start: +cursor.toFixed(2),
        end: +Math.min(b, e0).toFixed(2),
        text: left.map((w) => w.w).join(' '),
        words: left,
      });
      splits++;
      cursor = b;
      rest = right;
    }
    if (rest.length) {
      outCaps.push({
        ...cap,
        id: `cap_${Math.random().toString(36).slice(2, 9)}`,
        start: +cursor.toFixed(2),
        end: +e0.toFixed(2),
        text: rest.map((w) => w.w).join(' '),
        words: rest,
      });
    }
  }
  project.captions = outCaps;
  return splits;
}

/* ------------------------------------------------------------- clip fx --- */
let grainTile = null;
function makeGrain(size = 192) {
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 128 + (Math.random() * 2 - 1) * 46;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return c;
}

function applyClipFx(ctx, fx, local, dur, w, h) {
  if (!fx) return;
  const p = Math.max(0, Math.min(1, local / Math.max(0.001, dur)));
  if (fx.vignette) {
    const g = ctx.createRadialGradient(w / 2, h * 0.46, Math.min(w, h) * 0.28, w / 2, h * 0.5, Math.max(w, h) * 0.72);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, `rgba(0,0,0,${0.55 * fx.vignette})`);
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }
  if (fx.grain) {
    if (!grainTile) grainTile = makeGrain(512);
    // one stretched draw keeps this cheap enough for a phone
    const jx = Math.random() * 40 - 20;
    const jy = Math.random() * 40 - 20;
    ctx.save();
    ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = 0.22 * fx.grain;
    ctx.drawImage(grainTile, jx, jy, w + 40, h + 40);
    ctx.restore();
  }
  if (fx.leak) {
    // a soft warm light that drifts across the frame, screen-blended
    const cx = w * (0.15 + 0.7 * p);
    const cy = h * (0.18 + 0.12 * Math.sin(p * Math.PI));
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.55);
    g.addColorStop(0, `rgba(255,196,120,${0.42 * fx.leak})`);
    g.addColorStop(0.5, `rgba(255,120,60,${0.16 * fx.leak})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }
}

/* ---------------------------------------------------------- compositing --- */

export function clipAt(project, starts, t) {
  for (let i = 0; i < project.clips.length; i++) {
    const c = project.clips[i];
    const dur = clipDuration(c);
    if (t >= starts[i] && t < starts[i] + dur) return { clip: c, index: i, local: t - starts[i], dur };
  }
  return null;
}

function kenBurns(ctx, source, clip, local, dur) {
  const sw = source.videoWidth || source.naturalWidth || 1;
  const sh = source.videoHeight || source.naturalHeight || 1;
  // cover crop to 9:16
  const targetRatio = OUT_W / OUT_H;
  let cw = sw, ch = sw / targetRatio;
  if (ch > sh) { ch = sh; cw = sh * targetRatio; }
  let sx = (sw - cw) / 2;
  let sy = (sh - ch) / 2;
  const p = clamp(local / Math.max(dur, 0.001), 0, 1);
  const zoom = clip.motion === 'zoom_in' ? 1 + 0.14 * p : clip.motion === 'zoom_out' ? 1.14 - 0.14 * p : 1.02;
  const w = cw / zoom;
  const h = ch / zoom;
  if (clip.motion === 'pan_left') sx += (cw - w) * (1 - p);
  else if (clip.motion === 'pan_right') sx += (cw - w) * p;
  else { sx += (cw - w) / 2; }
  sy += (ch - h) / 2;
  ctx.drawImage(source, sx, sy, w, h, 0, 0, OUT_W, OUT_H);
}

const AR_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/;
const KEY_WORDS = new Set(['أنا','ده','دي','جدا','مهم','أهم','أول','أفضل','جديد','مجانا','فلوس','ربح','سريع','قوي','خطير','الحقيقة','بجد','أكيد','مستحيل','بس','دلوقتي','free','new','best','now','secret']);

function isKeyWord(word) {
  const clean = word.replace(/[*.,!؟?؛;:«»"']/g, '');
  if (/^[*].+[*]$/.test(word)) return true;              // editor marked it
  if (/^[\d\u0660-\u0669\u06F0-\u06F9]+[%٪]?$/.test(clean)) return true; // a number
  if (KEY_WORDS.has(clean)) return true;
  return false;
}

function captionWords(cap) {
  if (cap.words && cap.words.length) return cap.words;
  const parts = (cap.text || '').split(/\s+/).filter(Boolean);
  const span = Math.max(0.1, (cap.end || 0) - (cap.start || 0));
  const step = span / Math.max(1, parts.length);
  return parts.map((w, i) => ({ w, start: (cap.start || 0) + i * step, end: (cap.start || 0) + (i + 1) * step }));
}

/** Draw the Arabic caption track on the canvas. RTL: first word on the right. */
function drawCaption(ctx, project, t) {
  const style = project.captionStyle || {};
  const size = (style.size || 1) * 0.095 * OUT_W;
  const family = style.font === 'naskh'
    ? '"Noto Naskh Arabic", "Noto Kufi Arabic", sans-serif'
    : '"Noto Kufi Arabic", "Noto Naskh Arabic", sans-serif';
  const anim = style.anim || 'pop';
  const speedMs = Math.max(40, style.speedMs || 160);
  const outline = Math.max(0, (style.outline ?? 10) * (size / 110));
  const shadow = Math.max(0, (style.shadow ?? 12) * (size / 110));
  const safeBottom = project.safe?.bottom ?? 0.2;
  const bottomY = OUT_H * (1 - safeBottom - 0.02);
  // a custom vertical position wins over the three presets; some source videos
  // already carry their own burned-in caption and only one band is free
  const y = (style.y != null && Number.isFinite(style.y))
    ? OUT_H * style.y
    : style.position === 'top' ? OUT_H * 0.16 : style.position === 'center' ? OUT_H * 0.5 : bottomY;

  // A designed band behind the caption. Used when the source already carries its
  // own burned-in caption: the band covers it and carries ours, so the result
  // reads as a lower third rather than a black box.
  if (style.band) {
    const lines = [];
    for (const cap of project.captions || []) {
      if (t < cap.start || t > cap.end) continue;
      lines.push(cap);
    }
    if (lines.length) {
      const bandH = Math.max(size * 1.9, OUT_H * (style.bandH || 0.10));
      const top = y - bandH / 2;
      ctx.save();
      // solid core so nothing burned into the source shows through, soft edges
      const g = ctx.createLinearGradient(0, top, 0, top + bandH);
      // a band that runs into the bottom of the frame must stay solid there,
      // otherwise whatever the source burned in below it shows through
      const reachBottom = top + bandH >= OUT_H - 2;
      g.addColorStop(0, 'rgba(8,5,16,0)');
      g.addColorStop(0.07, 'rgba(8,5,16,0.97)');
      g.addColorStop(reachBottom ? 1 : 0.93, 'rgba(8,5,16,0.97)');
      if (!reachBottom) g.addColorStop(1, 'rgba(8,5,16,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, top, OUT_W, bandH);
      // a purple hairline top and bottom so it reads as a designed lower third
      const line = Math.max(2, OUT_W * 0.0035);
      const lg = ctx.createLinearGradient(0, 0, OUT_W, 0);
      lg.addColorStop(0, 'rgba(139,92,246,0)');
      lg.addColorStop(0.5, 'rgba(167,139,250,0.85)');
      lg.addColorStop(1, 'rgba(139,92,246,0)');
      ctx.fillStyle = lg;
      ctx.fillRect(0, top + bandH * 0.07, OUT_W, line);
      ctx.fillRect(0, top + bandH * 0.93 - line, OUT_W, line);
      ctx.restore();
    }
  }

  ctx.save();
  ctx.font = `700 ${size}px ${family}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.direction = 'rtl';
  ctx.lineJoin = 'round';

  const maxWidth = OUT_W * 0.88;
  const lineHeight = size * 1.28;

  for (const cap of project.captions || []) {
    if (t < cap.start || t > cap.end) continue;
    const words = captionWords(cap);
    let activeIdx = 0;
    words.forEach((w, i) => { if (t >= w.start) activeIdx = i; });
    // 'highlight' shows the whole line and colours the word being spoken: the
    // gold current word with the rest in white
    const highlightMode = style.mode === 'highlight';
    const reveal = (style.mode === 'line' || highlightMode) ? words.length : activeIdx + 1;
    const shown = words.slice(0, reveal);
    if (!shown.length) continue;

    // greedy wrap so a long Arabic line becomes two readable lines instead of
    // running off both edges of the frame
    const lines = [];
    let current = [];
    let currentWidth = 0;
    const gap = size * 0.26;
    shown.forEach((w) => {
      const ww = ctx.measureText(w.w).width;
      const extra = current.length ? gap + ww : ww;
      if (current.length && currentWidth + extra > maxWidth) {
        lines.push({ words: current, width: currentWidth });
        current = [w];
        currentWidth = ww;
      } else {
        current.push(w);
        currentWidth += extra;
      }
    });
    if (current.length) lines.push({ words: current, width: currentWidth });
    // balance: never leave a single orphan word on the last line
    if (lines.length > 1 && lines[lines.length - 1].words.length === 1 && lines[lines.length - 2].words.length > 2) {
      const prev = lines[lines.length - 2];
      const moved = prev.words.pop();
      lines[lines.length - 1].words.unshift(moved);
      prev.width = prev.words.reduce((acc, w, i) => acc + ctx.measureText(w.w).width + (i ? gap : 0), 0);
      lines[lines.length - 1].width = lines[lines.length - 1].words.reduce((acc, w, i) => acc + ctx.measureText(w.w).width + (i ? gap : 0), 0);
    }

    lines.forEach((line, lineIdx) => {
      const yLine = y + (lineIdx - (lines.length - 1) / 2) * lineHeight;
      let x = OUT_W / 2 + line.width / 2;   // right edge (RTL)
      line.words.forEach((w) => {
        const wWidth = ctx.measureText(w.w).width;
        x -= wWidth;
        const isCurrent = highlightMode ? words.indexOf(w) === activeIdx : (style.mode !== 'line' && words.indexOf(w) === reveal - 1);
        const p = Math.min(1, Math.max(0, (t - w.start) / Math.max(0.04, Math.min((w.end - w.start) || 0.2, speedMs / 1000))));
        let scale = 1, dy = 0, glow = Math.min(shadow, 12), alpha = 1;
        if (isCurrent) {
          if (anim === 'pop') scale = 1 + 0.26 * (1 - p);
          else if (anim === 'bounce') { dy = -Math.abs(Math.sin(p * Math.PI * 2)) * size * 0.18; scale = 1 + 0.06 * (1 - p); }
          else if (anim === 'glow') glow = shadow + (16 + 12 * Math.sin(p * Math.PI * 4));
          else if (anim === 'fade') alpha = 0.35 + 0.65 * p;
          else if (anim === 'slide') { dy = size * 0.25 * (1 - p); alpha = p; }
        }
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(x + wWidth / 2, yLine + dy);
        ctx.scale(scale, scale);
        ctx.lineWidth = outline;
        ctx.strokeStyle = 'rgba(22,6,44,0.95)';
        ctx.shadowColor = isCurrent ? 'rgba(240,166,255,0.9)' : 'rgba(0,0,0,0.55)';
        ctx.shadowBlur = isCurrent ? glow : Math.min(glow, 10);
        const key = isKeyWord(w.w);
        ctx.fillStyle = isCurrent ? '#ffd34d' : key ? '#ffd34d' : '#ffffff';
        ctx.strokeText(w.w, 0, 0);
        ctx.fillText(w.w, 0, 0);
        ctx.restore();
        x -= gap;
      });
    });
  }
  ctx.restore();
}

function drawOverlays(ctx, project, t, overlaySources) {
  for (const ov of project.overlays || []) {
    if (t < (ov.start ?? 0) || t > (ov.end ?? 1e9)) continue;
    const src = overlaySources.get(ov.assetId);
    if (!src) continue;
    const sw = src.videoWidth || src.naturalWidth || 1;
    const sh = src.videoHeight || src.naturalHeight || 1;
    const w = OUT_W * (ov.scale ?? 0.35);
    const h = w * (sh / sw);
    ctx.save();
    ctx.globalAlpha = ov.opacity ?? 1;
    ctx.drawImage(src, OUT_W / 2 - w / 2 + (ov.x || 0) * OUT_W, OUT_H * (ov.y ?? 0.12), w, h);
    ctx.restore();
  }
}

/* A transition that costs no duration. The normal dissolve overlaps two shots
   and shortens the timeline by its own length; this one holds the outgoing
   picture for the blend, so the cut still reads as a dissolve while the total
   length stays exactly the sum of the clips. */
let holdFrame = null;
let holdClipId = null;
export function resetHoldFrame() { holdFrame = null; holdClipId = null; }

export function drawFrame(ctx, project, t, sources, assetsById, overlaySources) {
  const starts = clipStartTimes(project);
  ctx.save();
  ctx.fillStyle = '#05030a';
  ctx.fillRect(0, 0, OUT_W, OUT_H);
  ctx.restore();

  const active = [];
  project.clips.forEach((c, i) => {
    const dur = clipDuration(c);
    if (t >= starts[i] && t < starts[i] + dur) active.push({ clip: c, index: i, local: t - starts[i], dur });
  });
  if (!active.length && project.clips.length) {
    const last = project.clips.length - 1;
    active.push({ clip: project.clips[last], index: last, local: clipDuration(project.clips[last]) - 0.05, dur: clipDuration(project.clips[last]) });
  }
  for (const a of active) {
    const asset = assetsById.get(a.clip.assetId);
    const src = sources.get(a.clip.assetId);
    if (!asset || !src) continue;
    ctx.save();
    const look = LOOKS[a.clip.look || 'none'];
    if (look && look !== 'none') ctx.filter = look;
    let alpha = 1;
    let dx = 0;
    let wipe = null;
    if (a.index > 0 && a.clip.transition && a.clip.transition !== 'none') {
      const td = Math.max(0.05, a.clip.transitionDuration || 0.3);
      if (a.local < td) {
        const p = a.local / td;
        if (a.clip.transition === 'fade' || a.clip.transition === 'dissolve') alpha = p;
        else if (a.clip.transition === 'slide') dx = (1 - p) * OUT_W;
        else if (a.clip.transition === 'wipe') wipe = p;
        else if (a.clip.transition === 'circle') wipe = p;
      }
    }
    ctx.globalAlpha = alpha;
    if (wipe != null) {
      ctx.save();
      ctx.beginPath();
      if (a.clip.transition === 'circle') {
        const r = wipe * Math.hypot(OUT_W, OUT_H) * 0.6;
        ctx.arc(OUT_W / 2, OUT_H / 2, r, 0, Math.PI * 2);
      } else {
        ctx.rect(0, 0, OUT_W * wipe, OUT_H);
      }
      ctx.clip();
      kenBurns(ctx, src, a.clip, a.local, a.dur);
      ctx.restore();
    } else {
      ctx.translate(dx, 0);
      kenBurns(ctx, src, a.clip, a.local, a.dur);
    }
    ctx.restore();
    applyClipFx(ctx, a.clip.fx, a.local, a.dur, OUT_W, OUT_H);

    // blend the outgoing picture over the head of this clip, from a snapshot,
    // so nothing is trimmed to pay for the transition
    if (a.index > 0 && a.clip.holdIn > 0 && a.local < a.clip.holdIn && holdFrame && holdClipId === project.clips[a.index - 1].id) {
      const hp = Math.min(1, a.local / a.clip.holdIn);
      ctx.save();
      ctx.globalAlpha = 1 - hp;
      ctx.drawImage(holdFrame, 0, 0, OUT_W, OUT_H);
      ctx.restore();
    }
    // keep the last frame of this clip if the next one blends into it
    const nextClip = project.clips[a.index + 1];
    if (nextClip && nextClip.holdIn > 0 && a.local >= a.dur - (1 / FPS) - 0.002) {
      if (!holdFrame || holdFrame.width !== OUT_W || holdFrame.height !== OUT_H) {
        holdFrame = document.createElement('canvas');
        holdFrame.width = OUT_W;
        holdFrame.height = OUT_H;
      }
      const hctx = holdFrame.getContext('2d');
      hctx.clearRect(0, 0, OUT_W, OUT_H);
      hctx.drawImage(ctx.canvas, 0, 0);
      holdClipId = a.clip.id;
    }
  }

  if (project.overlays && project.overlays.length) drawOverlays(ctx, project, t, overlaySources);
  if (project.captions && project.captions.length) drawCaption(ctx, project, t);
}

/* ---------------------------------------------------------------- audio --- */

function resample(input, srcRate, dstRate) {
  if (srcRate === dstRate) return input;
  const ratio = dstRate / srcRate;
  const out = new Float32Array(Math.floor(input.length * ratio));
  for (let i = 0; i < out.length; i++) {
    const pos = i / ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const f = pos - i0;
    out[i] = input[i0] * (1 - f) + input[i1] * f;
  }
  return out;
}

async function decodeAudio(asset) {
  const actx = new AudioContext();
  try {
    const buf = await actx.decodeAudioData(await asset.blob.arrayBuffer());
    return buf;
  } catch (e) {
    return null;
  } finally {
    actx.close();
  }
}

/* Ducking: the music bed drops under speech and comes back in the gaps.
   The envelope is measured on the source audio that has already been mixed
   (before the music is added), so it follows the actual speech, not the music. */
function duckEnvelope(mix, frames, sampleRate, { depth = 0.55, threshold = 0.02, attack = 0.06, release = 0.45 } = {}) {
  const block = Math.max(1, Math.round(sampleRate * 0.01));
  const nBlocks = Math.ceil(frames / block);
  const gain = new Float32Array(nBlocks);
  const aCoef = Math.exp(-1 / Math.max(1, (attack * sampleRate) / block));
  const rCoef = Math.exp(-1 / Math.max(1, (release * sampleRate) / block));
  let env = 0;
  let duck = 0;
  for (let b = 0; b < nBlocks; b++) {
    let peak = 0;
    const s0 = b * block;
    const e0 = Math.min(frames, s0 + block);
    for (let n = s0; n < e0; n++) {
      const v = Math.max(Math.abs(mix[0][n]), Math.abs(mix[1][n]));
      if (v > peak) peak = v;
    }
    env = Math.max(peak, env * 0.92);
    const target = env > threshold ? 1 : 0;
    const coef = target > duck ? aCoef : rCoef;
    duck = target + (duck - target) * coef;
    gain[b] = 1 - depth * duck;
  }
  return { gain, block };
}

export async function buildAudioTrack(project, assetsById, total, sampleRate = 48000, { from = 0, to = null } = {}) {
  const channels = 2;
  const winFrom = Math.max(0, from);
  const winTo = Math.min(total, to == null ? total : to);
  const frames = Math.max(1, Math.ceil((winTo - winFrom) * sampleRate));
  const mix = [new Float32Array(frames), new Float32Array(frames)];
  let wrote = false;

  const starts = clipStartTimes(project);
  for (let i = 0; i < project.clips.length; i++) {
    const clip = project.clips[i];
    const asset = assetsById.get(clip.assetId);
    if (!asset || asset.kind !== 'video') continue;
    if (asset.hasAudio === false) continue;
    const buf = asset._audio || (asset._audio = await decodeAudio(asset));
    if (!buf) continue;
    const outStart = Math.floor((starts[i] - winFrom) * sampleRate);
    const dur = clipDuration(clip);
    const outLen = Math.floor(dur * sampleRate);
    const fadeIn = Math.max(0, Math.min(clip.fadeIn ?? 0, dur));
    const fadeOut = Math.max(0, Math.min(clip.fadeOut ?? 0, dur - fadeIn));
    const vol = (clip.volume ?? 1) * (project.audio?.sourceVolume ?? 1);
    for (let ch = 0; ch < Math.min(channels, buf.numberOfChannels); ch++) {
      const data = resample(buf.getChannelData(ch), buf.sampleRate, sampleRate);
      const offset = Math.floor(clip.inPoint * sampleRate);
      for (let n = 0; n < outLen; n++) {
        const srcIdx = offset + n;
        if (srcIdx >= data.length) break;
        const dstIdx = outStart + n;
        if (dstIdx < 0) continue;
        if (dstIdx >= frames) break;
        const t = n / sampleRate;               // seconds into the clip
        let g = vol;
        if (fadeIn > 0 && t < fadeIn) g *= t / fadeIn;
        if (fadeOut > 0 && t > dur - fadeOut) g *= Math.max(0, (dur - t) / fadeOut);
        mix[ch][dstIdx] += data[srcIdx] * g;
      }
    }
    wrote = true;
  }

  const musicId = project.audio?.musicAssetId;
  if (musicId && assetsById.get(musicId)) {
    const asset = assetsById.get(musicId);
    const buf = asset._audio || (asset._audio = await decodeAudio(asset));
    if (buf) {
      // keep stereo when the music is stereo, otherwise feed both channels
      const left = resample(buf.getChannelData(0), buf.sampleRate, sampleRate);
      const right = buf.numberOfChannels > 1 ? resample(buf.getChannelData(1), buf.sampleRate, sampleRate) : left;
      const vol = project.audio?.musicVolume ?? 0.25;
      const fadeIn = project.audio?.fadeIn ?? 0.4;
      const fadeOut = project.audio?.fadeOut ?? 0.4;
      const loops = project.audio?.loop !== false;   // loop the bed to cover the whole timeline
      const len = Math.min(left.length, right.length);
      const duckOn = project.audio?.duck !== false;
      const duckDepth = Math.max(0, Math.min(0.95, project.audio?.duckDepth ?? 0.55));
      const duck = duckOn ? duckEnvelope(mix, frames, sampleRate, { depth: duckDepth }) : null;
      if (len > 0) {
        for (let n = 0; n < frames; n++) {
          const absT = winFrom + n / sampleRate;
          const absIdx = Math.floor(absT * sampleRate);
          if (!loops && absIdx >= len) break;
          const t = absT;
          let g = vol;
          if (fadeIn > 0 && t < fadeIn) g *= t / fadeIn;
          if (fadeOut > 0 && t > total - fadeOut) g *= Math.max(0, (total - t) / fadeOut);
          if (duck) {
            const b = n / duck.block;
            const i0 = Math.floor(b);
            const f = b - i0;
            const g0 = duck.gain[Math.min(i0, duck.gain.length - 1)];
            const g1 = duck.gain[Math.min(i0 + 1, duck.gain.length - 1)];
            g *= g0 + (g1 - g0) * f;
          }
          const idx = loops ? absIdx % len : absIdx;
          mix[0][n] += left[idx] * g;
          mix[1][n] += right[idx] * g;
        }
        wrote = true;
      }
    }
  }
  // A timeline made only of stills has no audio source. Emit silence rather than
  // a video-only file, so every export keeps the same shape (AAC 48k stereo).
  if (!wrote) wrote = true;
  // limiter
  let peak = 0;
  for (let ch = 0; ch < channels; ch++) for (let n = 0; n < frames; n++) peak = Math.max(peak, Math.abs(mix[ch][n]));
  const ceiling = 0.966;   // about -0.3 dBFS, leaves room for the AAC encoder
  if (peak > ceiling) {
    const k = ceiling / peak;
    for (let ch = 0; ch < channels; ch++) for (let n = 0; n < frames; n++) mix[ch][n] *= k;
  }
  return { channels: mix, sampleRate, frames, peak, limited: peak > ceiling };
}

/* --------------------------------------------------------------- export --- */

export let VIDEO_BITRATE = 8_000_000;   // ~8 Mbps for 1080x1920 vertical
/** The share-ready export runs at a lower bitrate; nothing else changes. */
export function setVideoBitrate(b) { VIDEO_BITRATE = b; }
export const AUDIO_BITRATE = 192_000;     // AAC-LC 192 kbps
export const CODEC_HIGH = 'avc1.640028';  // H.264 High profile, level 4.0
export const CODEC_MAIN = 'avc1.4d0028';  // H.264 Main profile, level 4.0

export async function pickVideoCodec() {
  for (const codec of [CODEC_HIGH, CODEC_MAIN]) {
    try {
      const c = await VideoEncoder.isConfigSupported({ codec, width: OUT_W, height: OUT_H, bitrate: VIDEO_BITRATE, framerate: FPS, avc: { format: 'avc' } });
      if (c.supported) return codec;
    } catch (e) { /* try the next one */ }
  }
  return CODEC_MAIN;
}

export async function audioCodec() {
  if (!('AudioEncoder' in window)) return null;
  for (const codec of ['mp4a.40.2', 'opus']) {
    try {
      const c = await AudioEncoder.isConfigSupported({ codec, sampleRate: 48000, numberOfChannels: 2, bitrate: AUDIO_BITRATE });
      if (c.supported) return codec;
    } catch (e) { /* try the next one */ }
  }
  return null;
}

export async function renderProject(project, assets, { onProgress, signal, audioMode = 'none', from = 0, to = null } = {}) {
  const { Muxer, ArrayBufferTarget } = await import('../vendor/mp4-muxer.mjs');
  const assetsById = new Map(assets.map((a) => [a.id, a]));
  const sources = new Map();
  const overlaySources = new Map();
  for (const clip of project.clips) {
    const a = assetsById.get(clip.assetId);
    if (!a) throw new Error('مقطع بدون ملف مصدر');
    if (!sources.has(a.id)) sources.set(a.id, await loadMediaElement(a));
  }
  for (const ov of project.overlays || []) {
    const a = assetsById.get(ov.assetId);
    if (a) overlaySources.set(a.id, await loadMediaElement(a));
  }

  const total = project.clips.reduce((sum, c, i) => sum + (i === 0 ? clipDuration(c) : clipDuration(c) - (c.transition === 'none' ? 0 : c.transitionDuration)), 0);
  if (total <= 0.1) throw new Error('التايملاين فاضي — أضف مقاطع أولاً');
  const winFrom = Math.max(0, Math.min(from, total - 0.05));
  const winTo = Math.min(total, to == null ? total : to);
  const windowSeconds = Math.max(0.05, winTo - winFrom);
  const totalFrames = Math.max(1, Math.round(windowSeconds * FPS));
  const abortable = () => { if (signal && signal.aborted) { const e = new Error('تم إلغاء التصدير'); e.name = 'AbortError'; throw e; } };

  const canvas = document.createElement('canvas');
  canvas.width = OUT_W; canvas.height = OUT_H;
  const ctx = canvas.getContext('2d', { alpha: false });

  const target = new ArrayBufferTarget();
  const aCodec = audioMode === 'opus' ? await audioCodec() : null;
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: OUT_W, height: OUT_H, frameRate: FPS },
    audio: aCodec ? { codec: aCodec === 'opus' ? 'opus' : 'aac', numberOfChannels: 2, sampleRate: 48000 } : undefined,
    fastStart: 'in-memory',
  });

  let encodeError = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => { encodeError = e; },
  });
  const videoCodec = await pickVideoCodec();
  videoEncoder.configure({
    codec: videoCodec, width: OUT_W, height: OUT_H, bitrate: VIDEO_BITRATE, framerate: FPS,
    latencyMode: 'quality', avc: { format: 'avc' },
  });

  let audioEncoder = null;
  if (aCodec) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: () => {},
    });
    audioEncoder.configure({ codec: aCodec, sampleRate: 48000, numberOfChannels: 2, bitrate: AUDIO_BITRATE });
  }

  // audio first (so the muxer has both tracks early)
  let audioTrack = null;
  if (audioMode === 'none') {
    audioTrack = await buildAudioTrack(project, assetsById, total, 48000, { from: winFrom, to: winTo });
  } else if (audioEncoder) {
    const track = await buildAudioTrack(project, assetsById, total, 48000, { from: winFrom, to: winTo });
    if (track) {
      const chunkFrames = 1024;
      for (let off = 0; off < track.frames; off += chunkFrames) {
        const n = Math.min(chunkFrames, track.frames - off);
        const planar = new Float32Array(n * 2);
        planar.set(track.channels[0].subarray(off, off + n), 0);
        planar.set(track.channels[1].subarray(off, off + n), n);
        const audioData = new AudioData({
          format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2,
          timestamp: Math.round((off / 48000) * 1e6), data: planar,
        });
        audioEncoder.encode(audioData);
        audioData.close();
        if (audioEncoder.encodeQueueSize > 16) await new Promise((r) => setTimeout(r, 4));
      }
    }
  }

  for (let f = 0; f < totalFrames; f++) {
    abortable();
    if (signal?.aborted) throw new Error('تم إلغاء التصدير');
    const t = winFrom + f / FPS;
    // seek every source that is visible at this time
    const starts = clipStartTimes(project);
    const active = [];
    project.clips.forEach((c, i) => {
      const dur = clipDuration(c);
      if (t >= starts[i] && t < starts[i] + dur) active.push({ clip: c, local: t - starts[i] });
    });
    // Fast path: let the source play and only correct it when it drifts. Seeking
    // every single frame is what made a 20 s cut take two minutes; free-running
    // playback with a drift correction keeps the frame order correct and is an
    // order of magnitude faster on a phone.
    const activeIds = new Set();
    for (const a of active) {
      const src = sources.get(a.clip.assetId);
      const asset = assetsById.get(a.clip.assetId);
      if (!src || !asset || asset.kind !== 'video') continue;
      activeIds.add(a.clip.assetId);
      const target = a.clip.inPoint + a.local * (a.clip.speed || 1);
      if (Math.abs(src.currentTime - target) > 0.12) {
        src.pause();
        await seek(src, target);
      }
      if (src.paused) {
        src.playbackRate = Math.max(0.25, Math.min(4, a.clip.speed || 1));
        src.play().catch(() => {});
      }
    }
    for (const [id, src] of sources) {
      if (!activeIds.has(id) && src && src.pause && !src.paused) src.pause();
    }
    if (videoEncoder.encodeQueueSize > 3) {
      for (const src of sources.values()) if (src && src.pause && !src.paused) src.pause();
      await new Promise((r) => setTimeout(r, 4));
    }
    for (const ov of project.overlays || []) {
      const src = overlaySources.get(ov.assetId);
      const asset = assetsById.get(ov.assetId);
      if (src && asset && asset.kind === 'video' && t >= (ov.start ?? 0) && t <= (ov.end ?? 1e9)) {
        await seek(src, (ov.inPoint ?? 0) + (t - (ov.start ?? 0)));
      }
    }
    drawFrame(ctx, project, t, sources, assetsById, overlaySources);
    const frame = new VideoFrame(canvas, { timestamp: Math.round((f / FPS) * 1e6), duration: Math.round(1e6 / FPS) });
    videoEncoder.encode(frame, { keyFrame: f % (FPS * 2) === 0 });
    frame.close();
    if (videoEncoder.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 6));
    if (onProgress && (f % 5 === 0 || f === totalFrames - 1)) onProgress((f + 1) / totalFrames);
    if (encodeError) throw encodeError;
  }

  for (const src of sources.values()) if (src && src.pause) src.pause();
  await videoEncoder.flush();
  if (audioEncoder) await audioEncoder.flush();
  muxer.finalize();
  videoEncoder.close();
  if (audioEncoder) audioEncoder.close();
  return {
    blob: new Blob([target.buffer], { type: 'video/mp4' }),
    duration: windowSeconds, totalDuration: total, frames: totalFrames, audioCodec: aCodec, audioTrack, videoCodec,
  };
}

async function hasAudioEncoder() {
  if (!('AudioEncoder' in window)) return false;
  try {
    const support = await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: AUDIO_BITRATE });
    return !!support.supported;
  } catch (e) {
    return false;
  }
}

export async function capabilities() {
  const out = { webcodecs: 'VideoEncoder' in window && 'VideoDecoder' in window, audio: !!(await audioCodec()), indexeddb: 'indexedDB' in window, opfs: !!(navigator.storage && navigator.storage.getDirectory) };
  try {
    const cfg = await VideoEncoder.isConfigSupported({ codec: CODEC_HIGH, width: OUT_W, height: OUT_H, bitrate: VIDEO_BITRATE, framerate: FPS, avc: { format: 'avc' } });
    out.h264 = !!cfg.supported;
    out.videoCodec = cfg.supported ? CODEC_HIGH : CODEC_MAIN;
    out.h264High = !!cfg.supported;
  } catch (e) { out.h264 = false; }
  return out;
}
