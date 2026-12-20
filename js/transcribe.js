/* PURPLE STUDIO AUTO - experimental on-device transcription.
   Nothing here loads until the user taps the button: the library comes from a
   CDN and the model (~77 MB) is downloaded once and then served from the
   browser cache. Everything runs on the device; the video never leaves it.
   The output is a DRAFT: measured on 70s of real dialectal Arabic this model
   gets about four words in ten right (0.576 word error rate), and it only
   gives segment timings, so per-word times are distributed inside each
   segment. The UI says so before anything is downloaded. */

import { uid, toast, setJob, clipStartTimes } from './core.js';
import { distributeWords } from './captions.js';

const LIB_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';
const MODEL = 'onnx-community/whisper-base';
export const MODEL_MB = 77;
const MAX_CHUNK = 15;   // seconds of speech per pass; longer chunks lose more words

/* Energy VAD. Whisper loses words on long spans, so cut the audio where he
   stops talking instead of every 20 seconds regardless of speech. Measured on
   a 70s dialectal clip: 0.647 word error with fixed 20s windows, 0.576 with
   these chunks, same model, same reference. */
function speechRegions(pcm, sr = 16000) {
  const step = 0.02;
  const win = Math.floor(sr * step);
  const env = [];
  for (let i = 0; i + win < pcm.length; i += win) {
    let sum = 0;
    for (let k = 0; k < win; k += 2) { const v = pcm[i + k]; sum += v * v; }
    env.push(Math.sqrt(sum / (win / 2)));
  }
  const sorted = env.slice().sort((a, b) => a - b);
  const peak = sorted[Math.floor(sorted.length * 0.98)] || 0.001;
  const floor = sorted[Math.floor(sorted.length * 0.2)] || 0;
  const thr = Math.max(0.006, floor + (peak - floor) * 0.12);
  const raw = [];
  let st = -1;
  for (let i = 0; i < env.length; i++) {
    const loud = env[i] > thr;
    if (loud && st < 0) st = i;
    if (!loud && st >= 0) { raw.push([st * step, i * step]); st = -1; }
  }
  if (st >= 0) raw.push([st * step, env.length * step]);
  const merged = [];
  for (const r of raw) {
    const last = merged[merged.length - 1];
    if (last && r[0] - last[1] < 0.25) last[1] = r[1];
    else merged.push(r);
  }
  return merged.filter((r) => r[1] - r[0] >= 0.2);
}

function vadChunks(pcm, sr = 16000, maxSec = MAX_CHUNK) {
  const regions = speechRegions(pcm, sr);
  if (!regions.length) return [{ start: 0, end: pcm.length / sr, pcm }];
  const groups = [];
  let cur = null;
  for (const [a, b] of regions) {
    if (!cur) { cur = [a, b]; continue; }
    if (b - cur[0] <= maxSec) cur[1] = b;
    else { groups.push(cur); cur = [a, b]; }
  }
  if (cur) groups.push(cur);
  return groups.map(([a, b]) => {
    const pad = 0.15;
    const s = Math.max(0, a - pad);
    const e = Math.min(pcm.length / sr, b + pad);
    return { start: s, end: e, pcm: pcm.subarray(Math.floor(s * sr), Math.floor(e * sr)) };
  });
}

let libPromise = null;
let asrPipeline = null;
let cancelled = false;

export function asrReady() { return !!asrPipeline; }
export function cancelTranscribe() { cancelled = true; }

function loadLib() {
  if (!libPromise) libPromise = import(/* @vite-ignore */ LIB_URL);
  return libPromise;
}

/* Mono 16 kHz PCM for the WHOLE timeline, clip by clip, so the caption times
   are timeline seconds and every clip's speech is covered. Each asset is
   decoded once, then each clip copies its own in/out range at its own place
   on the timeline. */
async function decodeTimelineAudio(app) {
  const clips = (app.project.clips || []).filter((c) => {
    const a = app.assets.find((x) => x.id === c.assetId);
    return a && a.kind === 'video';
  });
  if (!clips.length) throw new Error('مفيش فيديو في التايملاين — استورد فيديو الأول');
  const rate = 16000;
  const starts = clipStartTimes(app.project);
  const decoded = new Map();
  const pieces = [];
  let total = 0;
  for (const clip of clips) {
    const asset = app.assets.find((a) => a.id === clip.assetId);
    let buf = decoded.get(asset.id);
    if (buf === undefined) {
      const ac = new AudioContext();
      try {
        buf = await ac.decodeAudioData(await asset.blob.arrayBuffer());
      } catch (e) {
        buf = null;
      } finally {
        await ac.close().catch(() => {});
      }
      decoded.set(asset.id, buf);
    }
    if (!buf || !buf.length) continue;   // a silent clip: keep the timeline hole
    const start = Math.max(0, clip.inPoint || 0);
    const end = Math.min(clip.outPoint ?? buf.duration, buf.duration);
    const srcStart = Math.floor(start * buf.sampleRate);
    const srcEnd = Math.floor(end * buf.sampleRate);
    const len = Math.max(1, Math.round(((srcEnd - srcStart) / buf.sampleRate) * rate));
    const out = new Float32Array(len);
    const ch0 = buf.getChannelData(0);
    const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
    for (let i = 0; i < len; i++) {
      const pos = srcStart + (i * buf.sampleRate) / rate;
      const i0 = Math.floor(pos);
      const i1 = Math.min(srcEnd - 1, i0 + 1);
      const f = pos - i0;
      const a = ch0[i0] * (1 - f) + ch0[i1] * f;
      const b = ch1 ? ch1[i0] * (1 - f) + ch1[i1] * f : a;
      out[i] = (a + b) / 2;
    }
    const idx = clips.indexOf(clip);
    const at = Math.max(0, starts[idx] || 0);
    pieces.push({ at: Math.round(at * rate), pcm: out });
    total = Math.max(total, Math.round(at * rate) + len);
  }
  if (!pieces.length) throw new Error('الفيديوهات دي مفيش فيها صوت');
  const pcm = new Float32Array(total);
  for (const p of pieces) pcm.set(p.pcm, Math.min(p.at, Math.max(0, total - p.pcm.length)));
  return { pcm, offset: 0 };
}

/**
 * Transcribe the whole timeline and return caption lines in timeline seconds.
 * onProgress({phase:'download'|'run', ...}) keeps the UI alive.
 */
export async function transcribeProject(app, onProgress) {
  cancelled = false;
  const { pcm, offset } = await decodeTimelineAudio(app);
  if (cancelled) throw new Error('cancelled');

  let lib;
  try {
    lib = await loadLib();
  } catch (e) {
    throw new Error('محتاج نت أول مرة عشان تنزّل المكتبة — بعد كده بتتخزن على جهازك');
  }
  const { pipeline, env } = lib;
  env.allowLocalModels = false;

  if (!asrPipeline) {
    onProgress?.({ phase: 'download', progress: 0, note: 'بننزّل الموديل (77 ميجا)…' });
    asrPipeline = await pipeline('automatic-speech-recognition', MODEL, {
      dtype: 'q8',
      device: 'wasm',
      progress_callback: (p) => {
        if (cancelled) throw new Error('cancelled');
        if (p && p.status === 'progress' && p.file) {
          onProgress?.({ phase: 'download', progress: (p.progress || 0) / 100, note: `تنزيل ${p.file}` });
        }
      },
    });
  }

  const chunks = vadChunks(pcm, 16000, MAX_CHUNK);
  const lines = [];
  for (let i = 0; i < chunks.length; i++) {
    if (cancelled) throw new Error('cancelled');
    const ch = chunks[i];
    onProgress?.({ phase: 'run', done: i, total: chunks.length, note: `نسخ الجزء ${i + 1} من ${chunks.length}` });
    let out;
    try {
      out = await asrPipeline(ch.pcm, { language: 'ar', task: 'transcribe', return_timestamps: true });
    } catch (e) {
      if (cancelled) throw new Error('cancelled');
      throw new Error('الموديل فشل في النسخ: ' + (e.message || e));
    }
    const base = ch.start + offset;
    const span = ch.end - ch.start;
    const segs = (out.chunks && out.chunks.length) ? out.chunks : [{ timestamp: [0, span], text: out.text }];
    for (const seg of segs) {
      const [s0, e0] = seg.timestamp || [0, span];
      const text = (seg.text || '').trim();
      if (!text) continue;
      const line = {
        id: uid('cap'),
        start: +(base + (s0 || 0)).toFixed(2),
        end: +(base + (e0 || (s0 || 0) + 1)).toFixed(2),
        text,
      };
      line.words = distributeWords(line);
      lines.push(line);
    }
  }
  if (cancelled) throw new Error('cancelled');
  if (!lines.length) throw new Error('مفيش كلام اتسمع في الفيديو ده');
  return lines;
}
