/* AAC audio for the browser build.

Chrome's WebCodecs cannot encode AAC, only decode it, and Opus-in-MP4 is
rejected by TikTok/YouTube upload forms. So after the WebCodecs video encode we
run one ffmpeg.wasm pass that copies the video stream untouched and encodes the
mixed audio to AAC-LC 48 kHz stereo.

ffmpeg.wasm is loaded lazily from a CDN the first time an export needs it
(nothing about the user's media is sent anywhere: the wasm runs locally in the
page). If it cannot load, the export still finishes with the WebCodecs audio
codec and the UI says so instead of pretending.
*/

let ffmpegInstance = null;
let loading = null;

const CDN = 'https://cdn.jsdelivr.net/npm';

async function toBlobURL(url, mime) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`تعذر تحميل ${url} (${res.status})`);
  const buf = await res.blob();
  return URL.createObjectURL(new Blob([buf], { type: mime }));
}

export async function loadFFmpeg(onNote) {
  if (ffmpegInstance) return ffmpegInstance;
  if (loading) return loading;
  loading = (async () => {
    onNote?.('تحميل محرك AAC (مرة واحدة)…');
    // The wrapper and its worker are self-hosted (a Worker script must be
    // same-origin). Only the 32 MB core is fetched from a CDN and turned into a
    // blob URL, so the static host never has to serve a file over 25 MiB.
    const { FFmpeg } = await import('../vendor/ffmpeg/classes.js');
    const { toBlobURL: toBlob } = await import(`${CDN}/@ffmpeg/util@0.12.1/+esm`);
    const ff = new FFmpeg();
    const classWorkerURL = new URL('../vendor/ffmpeg/worker.js', import.meta.url).href;
    const coreURL = await toBlob(`${CDN}/@ffmpeg/core@0.12.6/dist/esm/ffmpeg-core.js`, 'text/javascript');
    const wasmURL = await toBlob(`${CDN}/@ffmpeg/core@0.12.6/dist/esm/ffmpeg-core.wasm`, 'application/wasm');
    await ff.load({ coreURL, wasmURL, classWorkerURL });
    ffmpegInstance = ff;
    return ff;
  })();
  return loading;
}

export function ffmpegAvailable() {
  return typeof WebAssembly === 'object';
}

/** Float32 planar mix -> 16-bit PCM WAV blob (what ffmpeg wants for AAC). */
export function buildWav(track) {
  const { channels, sampleRate, frames } = track;
  const numCh = channels.length;
  const bytesPerSample = 2;
  const dataSize = frames * numCh * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numCh, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numCh * bytesPerSample, true);
  view.setUint16(32, numCh * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  let off = 44;
  for (let n = 0; n < frames; n++) {
    for (let ch = 0; ch < numCh; ch++) {
      const s = Math.max(-1, Math.min(1, channels[ch][n] || 0));
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/** Copy the video stream, replace audio with AAC-LC. Returns a new MP4 blob. */
export async function muxWithAac(videoBlob, wavBlob, { onProgress, onNote } = {}) {
  const ff = await loadFFmpeg(onNote);
  onNote?.('ترميز الصوت AAC…');
  const v = new Uint8Array(await videoBlob.arrayBuffer());
  const a = new Uint8Array(await wavBlob.arrayBuffer());
  await ff.writeFile('in-video.mp4', v);
  await ff.writeFile('in-audio.wav', a);
  const progressHandler = ({ progress }) => onProgress?.(Math.max(0, Math.min(1, progress)));
  ff.on('progress', progressHandler);
  const base = [
    '-i', 'in-video.mp4',
    '-i', 'in-audio.wav',
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy',
    '-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-shortest', '-movflags', '+faststart',
  ];
  // Chrome's H.264 encoder flags the stream full-range (yuvj420p); YouTube and TikTok
  // then crush or wash the colours after their own re-encode. Rewrite the flag to
  // limited range (tv) when the bundled ffmpeg has the h264_metadata bitstream filter.
  const withRange = [
    '-i', 'in-video.mp4',
    '-i', 'in-audio.wav',
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy', '-bsf:v', 'h264_metadata=video_full_range_flag=0',
    '-color_range', 'tv',
    '-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-shortest', '-movflags', '+faststart',
  ];
  let rangeFixed = true;
  try {
    await ff.exec([...withRange, 'out.mp4']);
  } catch (e) {
    rangeFixed = false;
    onNote?.('تعذر تعديل نطاق اللون، التصدير بدون هذه الخطوة');
    try { await ff.deleteFile('out.mp4'); } catch (err) { /* ignore */ }
    await ff.exec([...base, 'out.mp4']);
  } finally {
    ff.off('progress', progressHandler);
  }
  const data = await ff.readFile('out.mp4');
  for (const name of ['in-video.mp4', 'in-audio.wav', 'out.mp4']) {
    try { await ff.deleteFile(name); } catch (e) { /* ignore */ }
  }
  const blob = new Blob([data.buffer ?? data], { type: 'video/mp4' });
  blob.rangeFixed = rangeFixed;
  return blob;
}

/** Join exported chunks into one MP4 with a continuous audio track (stream copy). */
export async function concatMp4(blobs, { onNote } = {}) {
  if (!blobs.length) throw new Error('مفيش أجزاء للدمج');
  if (blobs.length === 1) return blobs[0];
  const ff = await loadFFmpeg(onNote);
  onNote?.('دمج الأجزاء في ملف واحد…');
  const names = [];
  for (let i = 0; i < blobs.length; i++) {
    const name = `part${i}.mp4`;
    await ff.writeFile(name, new Uint8Array(await blobs[i].arrayBuffer()));
    names.push(name);
  }
  await ff.writeFile('list.txt', new TextEncoder().encode(names.map((n) => `file '${n}'`).join('\n')));
  await ff.exec(['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', '-movflags', '+faststart', 'joined.mp4']);
  const data = await ff.readFile('joined.mp4');
  for (const name of [...names, 'list.txt', 'joined.mp4']) {
    try { await ff.deleteFile(name); } catch (e) { /* ignore */ }
  }
  const out = new Blob([data.buffer ?? data], { type: 'video/mp4' });
  return out;
}
