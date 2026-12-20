/* PURPLE STUDIO AUTO - browser edition, milestone 1:
   import one video -> preview on a 1080x1920 canvas -> export a real MP4. */

import { OUT_W, OUT_H, FPS, uid, toast, setJob, loadMediaElement, clipStartTimes, clipDuration, newProject, db, setOutputSize } from './core.js';
import { renderProject, drawFrame, capabilities, TEMPLATES, setVideoBitrate } from './media.js';
import { renderTimeline } from './timeline.js';
import { renderCaptions, addCaptionLine, wireCaptionControls, wireDictation, distributeWords } from './captions.js';
import { renderAudio, wireAudio } from './audio.js';
import { renderOverlays, wireOverlays } from './overlays.js';
import { renderScenes, wireScenes } from './scenes.js';
import { wireOneClick, refreshOneClick } from './oneclick.js';
import { transcribeProject, cancelTranscribe } from './transcribe.js';
import { ensureFonts } from './fonts.js';
import { buildWav, muxWithAac, concatMp4 } from './aac.js';

const state = {
  project: null,
  assets: [],
  sources: new Map(),
  playing: false,
  time: 0,
  raf: null,
};

const $ = (s, r = document) => r.querySelector(s);
const canvas = () => $('#preview-canvas');
const ctx = () => canvas().getContext('2d', { alpha: false });

let assetMapCache = null;
function assetsById() {
  if (!assetMapCache) assetMapCache = new Map(state.assets.map((a) => [a.id, a]));
  return assetMapCache;
}
function invalidateAssetMap() { assetMapCache = null; }

/* ------------------------------------------------------------------ setup --- */
async function boot() {
  // the preview canvas must render at the real output size; CSS scales it down
  const c = canvas();
  c.width = OUT_W; c.height = OUT_H;
  const fonts = await ensureFonts();
  const missing = fonts.filter((f) => !f.ok).map((f) => f.family);
  if (missing.length) toast(`تعذر تحميل خط: ${missing.join(', ')}`, true);
  const caps = await capabilities();
  state.caps = caps;
  const row = $('#capability-row');
  if (!caps.webcodecs || !caps.h264) {
    row.innerHTML = `<span class="dot dot-warn"></span><span>WebCodecs H.264 غير متاح في هذا المتصفح — التصدير لن يعمل</span>`;
    toast('هذا المتصفح لا يدعم WebCodecs H.264. افتح الصفحة في Chrome على أندرويد أو على الكمبيوتر.', true);
  } else {
    row.innerHTML = `<span class="dot dot-ok"></span><span>WebCodecs H.264 جاهز${caps.audio ? ' + صوت' : ' (بدون تشفير صوت في هذا المتصفح)'}</span>`;
  }
  state.project = newProject('مشروع جديد');
  await restoreLastProject();
  applyFrameSize(state.project);
  renderAll();
  // paint the first restored frame instead of leaving the canvas black until a click
  try { await seekAll(state.time); } catch (e) { console.warn('initial seek failed', e); }
  drawCurrent();
  await renderProjectList();
  renderTemplates();
  bind();
  registerSW();
}

async function registerSW() {
  const row = $('#sw-row');
  if (!('serviceWorker' in navigator)) {
    if (row) row.innerHTML = `<span class="dot dot-warn"></span><span>المتصفح ده مش بيدعم العمل بدون نت</span>`;
    return null;
  }
  try {
    const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
    window.__swReg = reg;
    await navigator.serviceWorker.ready;
    const scope = reg.scope;
    if (row) row.innerHTML = `<span class="dot dot-ok"></span><span>يشتغل بدون نت · <span dir="ltr">${scope}</span></span>`;
    return reg;
  } catch (e) {
    console.warn('service worker failed', e);
    if (row) row.innerHTML = `<span class="dot dot-warn"></span><span>تعذر تشغيل العمل بدون نت</span>`;
    return null;
  }
}

function applyFrameSize(project) {
  const f = project.frame || { w: 1080, h: 1920 };
  const qEl = $('#export-quality');
  if (qEl) qEl.value = QUALITY[project.exportQuality] ? project.exportQuality : 'full';
  setOutputSize(f.w, f.h);
  const c = canvas();
  c.width = f.w; c.height = f.h;
  syncFrameLabels(f);
}

/** One source of truth for the frame size everywhere it is shown. */
function syncFrameLabels(f) {
  const btn = $('#export-btn');
  if (btn) btn.innerHTML = `تصدير <span dir="ltr">${f.w}×${f.h}</span>`;
  const chip = $('#chip-frame');
  if (chip) chip.textContent = `${f.w} × ${f.h}`;
  const tag = $('#frame-tag');
  if (tag) tag.textContent = `${f.w}×${f.h}`;
}

/** Load one saved project with its media, captions, timeline, audio and overlays. */
async function loadProject(p) {
  const assets = await db.allAssets();
  const byId = new Map(assets.map((a) => [a.id, a]));
  const needed = new Set([...(p.clips || []).map((c) => c.assetId), ...(p.overlays || []).map((o) => o.assetId), p.audio?.musicAssetId].filter(Boolean));
  state.project = p;
  state.assets = [];
  state.sources = new Map();
  for (const id of needed) {
    const a = byId.get(id);
    if (!a) continue;
    try {
      const asset = { ...a };
      state.sources.set(asset.id, await loadMediaElement(asset));
      state.assets.push(asset);
    } catch (e) { console.warn('asset restore failed', id, e); }
  }
  applyFrameSize(p);
  state.time = 0;
  renderAll();
  try { await seekAll(state.time); } catch (e) { console.warn('initial seek failed', e); }
  drawCurrent();
}

async function restoreLastProject() {
  try {
    const projects = await db.allProjects();
    if (!projects.length) return;
    await loadProject(projects[0]);
    toast(`تم استعادة آخر مشروع: ${projects[0].name}`);
  } catch (e) { console.warn('restore failed', e); }
}

async function renderProjectList() {
  const box = $('#project-list');
  if (!box) return;
  let list = [];
  try { list = await db.allProjects(); } catch (e) { console.warn('project list failed', e); }
  const rows = list.map((p) => `
    <div class="project-row ${p.id === state.project.id ? 'active' : ''}" data-id="${p.id}">
      <button class="project-open" data-open="${p.id}">${p.name}</button>
      <span class="hint">${p.clips?.length || 0} مقطع · ${new Date(p.updatedAt || Date.now()).toLocaleDateString('ar-EG')}</span>
      <button class="btn btn-ghost btn-sm btn-danger" data-pdel="${p.id}" title="حذف">✕</button>
    </div>`).join("");
  box.innerHTML = rows || `<div class="hint" style="padding:8px 6px">لا مشاريع محفوظة بعد.</div>`;

  box.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.open;
    const p = await db.getProject(id);
    if (!p) { toast('المشروع مش موجود', true); return; }
    await loadProject(p);
    await renderProjectList();
    toast(`فتحنا: ${p.name}`);
  }));
  box.querySelectorAll('[data-pdel]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.pdel;
    if (state.project.id === id) { toast('المشروع المفتوح ما بيتحذفش', true); return; }
    await db.deleteProject(id);
    await renderProjectList();
  }));
  const newBtn = $('#new-project');
  if (newBtn) newBtn.onclick = async () => {
    await db.putProject(state.project);
    state.project = newProject(`مشروع ${new Date().toLocaleDateString('ar-EG')}`);
    await db.putProject(state.project);
    applyFrameSize(state.project);
    state.time = 0;
    renderAll();
    drawCurrent();
    await renderProjectList();
    toast('مشروع جديد جاهز');
  };
}

function renderTemplates() {
  const grid = $('#template-grid');
  if (!grid) return;
  grid.innerHTML = Object.entries(TEMPLATES).map(([id, t]) => `
    <div class="asset-card tpl-card ${state.project.template === id ? 'tpl-active' : ''}" data-tpl="${id}">
      <div class="asset-thumb tpl-thumb"><span dir="ltr">${t.ratio}</span><b dir="ltr">${t.frame.w}×${t.frame.h}</b></div>
      <div class="asset-body">
        <div class="asset-name">${t.label}</div>
        <div class="asset-meta">${t.note}</div>
        <div class="asset-meta">مدة افتراضية ${t.targetDuration}s · كابشن ${t.caption.mode === 'word' ? 'كلمة كلمة' : 'سطر كامل'}</div>
      </div>
    </div>`).join("");
  grid.querySelectorAll('[data-tpl]').forEach((el) => el.addEventListener('click', async () => {
    const id = el.dataset.tpl;
    const t = TEMPLATES[id];
    if (!t) return;
    const p = state.project;
    p.template = id;
    p.frame = { ...t.frame };
    p.safe = { ...t.safe };
    p.captionStyle = { ...p.captionStyle, ...t.caption };
    applyFrameSize(p);
    await db.putProject(p);
    renderAll();
    drawCurrent();
    renderTemplates();
    await renderProjectList();
    toast(`تم تطبيق قالب ${t.label}: ${t.frame.w}×${t.frame.h}`);
  }));
}

/* ------------------------------------------------------------------ import --- */
const IMAGE_CLIP_SECONDS = 4;   // a still becomes a 4s clip; the length stays editable in the timeline

async function importFile(file) {
  const kind = file.type.startsWith('image') ? 'image' : file.type.startsWith('audio') ? 'audio' : 'video';
  if (kind === 'audio') { toast('الصوت بيتضاف من تاب «الصوت» كموسيقى', true); return; }
  setJob('استيراد', 0.05, `قراءة ${file.name}`);
  const asset = { id: uid('ast'), kind, name: file.name, blob: file, size: file.size, addedAt: Date.now() };
  const el = await loadMediaElement(asset);
  if (kind === 'image') {
    asset.duration = IMAGE_CLIP_SECONDS;
    asset.width = el.naturalWidth || OUT_W;
    asset.height = el.naturalHeight || OUT_H;
    asset.hasAudio = false;
  } else {
    asset.duration = el.duration || 0;
    asset.width = el.videoWidth;
    asset.height = el.videoHeight;
    asset.hasAudio = null;   // measured after the import finishes, not before it
  }
  state.assets.push(asset);
  state.sources.set(asset.id, el);
  await db.putAsset({ id: asset.id, kind, name: file.name, blob: file, size: file.size, addedAt: asset.addedAt, duration: asset.duration, width: asset.width, height: asset.height, hasAudio: asset.hasAudio });

  const clip = {
    id: uid('clp'), assetId: asset.id, inPoint: 0, outPoint: asset.duration,
    transition: state.project.clips.length ? 'fade' : 'none', transitionDuration: 0.35,
    motion: 'zoom_in', look: 'none', speed: 1, volume: 1,
  };
  state.project.clips.push(clip);
  state.time = 0;
  invalidateAssetMap();
  setJob('استيراد', 1, `تم استيراد ${file.name}`);
  renderAll();
  drawCurrent();
  if (kind === 'video') {
    // decode the audio in the background and refresh the label when it lands
    detectAudio(asset).then((has) => {
      asset.hasAudio = has;
      renderAll();
    }).catch(() => {});
  }
}

async function detectAudio(asset) {
  try {
    const actx = new AudioContext();
    const buf = await actx.decodeAudioData(await asset.blob.arrayBuffer());
    actx.close();
    return buf && buf.numberOfChannels > 0;
  } catch (e) { return false; }
}

/* -------------------------------------------------------------- ai status --- */
/* The panel says exactly what runs where. There is no cloud model in this app,
   so it must never read like one. */
function renderAiStatus() {
  const box = $('#ai-status');
  if (!box) return;
  const a = state.project.analysis;
  const caps = state.caps || {};
  const row = (k, v) => `<div class="fact"><b>${k}</b><span>${v}</span></div>`;
  const lines = [
    row('المحرك', 'تحليل إشارة محلي داخل المتصفح — مفيش نموذج سحابي ومفيش مفتاح API'),
    row('التصدير', caps.h264 ? 'WebCodecs H.264 جاهز' + (caps.audio ? ' + ترميز صوت' : '') : 'WebCodecs H.264 مش متاح على المتصفح ده'),
  ];
  if (a && a.shots && a.shots.length) {
    lines.push(row('المشاهد', `${a.shots.length} مشهد · ${(a.cuts || []).length} نقطة قص`));
    lines.push(row('الفيديو', `${(a.duration || 0).toFixed(1)}s · ${a.assetName || ''}`));
    lines.push(row('وقت التحليل', `${((a.wallMs || 0) / 1000).toFixed(1)}s على الجهاز`));
    const avg = a.shots.reduce((x, sh) => x + (sh.score || 0), 0) / a.shots.length;
    lines.push(row('متوسط التقييم', avg.toFixed(2)));
  } else {
    lines.push(row('الحالة', 'لسه مفيش تحليل — من تاب «المشاهد» اضغط «اكتشاف المشاهد»'));
  }
  lines.push(row('الخصوصية', 'الفيديو بيتحلل ويتصدّر على جهازك — مش بيترفع لأي سيرفر'));
  box.innerHTML = lines.join('');
}

/* ------------------------------------------------------------------- view --- */
function renderAll() {
  const p = state.project;
  invalidateAssetMap();
  $('#project-title').textContent = p.name;
  $('#chip-clips').textContent = `${p.clips.length} مقاطع`;
  $('#export-btn').disabled = !p.clips.length;
  $('#preview-btn').disabled = !p.clips.length;
  $('#save-btn').disabled = false;

  const grid = $('#asset-grid');
  if (!state.assets.length) {
    grid.innerHTML = `<div class="hint">لا ملفات بعد. اختار فيديو من الأعلى.</div>`;
  } else {
    grid.innerHTML = state.assets.map((a) => `
      <div class="asset-card">
        <div class="asset-thumb" style="background:#0a0714"></div>
        <div class="asset-body">
          <div class="asset-name">${a.name}</div>
          <div class="asset-meta" dir="ltr">${a.width}×${a.height} · ${a.duration.toFixed(1)}s · ${(a.size / 1e6).toFixed(1)}MB</div>
          <div class="asset-meta">${a.kind === 'image' ? 'صورة ثابتة' : (a.hasAudio == null ? 'بفحص الصوت…' : (a.hasAudio ? 'بصوت' : 'بدون صوت'))}</div>
        </div>
      </div>`).join("");
  }
  const total = p.clips.length ? p.clips.reduce((s, c, i) => s + (i === 0 ? clipDuration(c) : clipDuration(c) - c.transitionDuration), 0) : 0;
  $('#timeline-total').textContent = `${total.toFixed(2)}s`;
  $('#player-time').textContent = `${state.time.toFixed(2)} / ${total.toFixed(2)}`;
  $('#player-time').setAttribute('dir', 'ltr');
  $('#scene-strip').innerHTML = p.clips.length
    ? p.clips.map((c, i) => `<span class="scene-chip">${i + 1}. ${(c.outPoint - c.inPoint).toFixed(1)}s</span>`).join("")
    : `<span class="hint">لا مقاطع</span>`;
  $('#player-empty').classList.toggle('hidden', !!p.clips.length);
  renderMemoryNote();
  syncFrameLabels(p.frame || { w: OUT_W, h: OUT_H });
  renderQualityNote();
  renderAiStatus();
  if (window.__app) { renderTimeline(window.__app); renderCaptions(window.__app); renderAudio(window.__app); renderOverlays(window.__app); renderScenes(window.__app); refreshOneClick(window.__app); }
}

const app = {
  get project() { return state.project; },
  get assets() { return state.assets; },
  get sources() { return state.sources; },
  get time() { return state.time; },
  set time(v) { state.time = v; },
  save() { db.putProject(state.project); },
  exportNow: exportVideo,
  refreshAiStatus() { renderAiStatus(); },
  renderAll, drawCurrent,
  async refreshSources() {
    for (const a of state.assets) if (!state.sources.has(a.id)) state.sources.set(a.id, await loadMediaElement(a));
  },
};
window.__app = app;

/* The preview canvas is 1080x1920 at rest so a paused frame matches the export
   exactly. While playing we drop it to half size: a phone then copies a quarter
   of the pixels per frame, and the CSS box is only ~330px wide anyway. */
const PREVIEW_SCALE_PLAYING = 0.5;
function setPreviewScale(scale) {
  const c = canvas();
  const w = Math.max(2, Math.round(OUT_W * scale));
  const h = Math.max(2, Math.round(OUT_H * scale));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  state.previewScale = scale;
}

let lastTimeLabel = '';
function updateTimeLabel() {
  const txt = `${state.time.toFixed(2)} / ${timelineTotal().toFixed(2)}`;
  if (txt === lastTimeLabel) return;
  lastTimeLabel = txt;
  const el = $('#player-time');
  if (el) el.textContent = txt;
}

function drawCurrent() {
  const p = state.project;
  const c = canvas();
  const g = ctx();
  const scale = c.width / OUT_W;
  g.setTransform(scale, 0, 0, scale, 0, 0);
  if (!p.clips.length) {
    g.fillStyle = '#05030a';
    g.fillRect(0, 0, OUT_W, OUT_H);
    return;
  }
  drawFrame(g, p, state.time, state.sources, assetsById(), new Map());
  updateTimeLabel();
}

function timelineTotal() {
  const p = state.project;
  return p.clips.reduce((s, c, i) => s + (i === 0 ? clipDuration(c) : clipDuration(c) - (c.transition === 'none' ? 0 : c.transitionDuration)), 0);
}

/* --------------------------------------------------------------- playback --- */
async function seekAll(t) {
  for (const clip of state.project.clips) {
    const src = state.sources.get(clip.assetId);
    const asset = assetsById().get(clip.assetId);
    if (!src || !asset || asset.kind !== 'video') continue;
    const starts = clipStartTimes(state.project);
    const i = state.project.clips.indexOf(clip);
    const local = Math.max(0, Math.min(t - starts[i], clipDuration(clip) - 0.02));
    if (t >= starts[i] && t < starts[i] + clipDuration(clip)) {
      await new Promise((resolve) => {
        const done = () => { src.removeEventListener('seeked', done); resolve(); };
        src.addEventListener('seeked', done);
        src.currentTime = Math.min(asset.duration - 0.02, clip.inPoint + local);
      });
    }
  }
}

/* Playback used to seek the video element on every animation frame, which
   restarts the decoder 30-60 times a second: that is what made the picture
   stutter and why no sound ever came out (a seeking element never plays). Now
   the element plays natively with its own clock and its own audio; the canvas
   only paints what is on screen, and it is corrected if it drifts. */
function syncSources(t, force = false) {
  const p = state.project;
  const starts = clipStartTimes(p);
  const byAsset = new Map();
  p.clips.forEach((c, i) => {
    const dur = clipDuration(c);
    if (t >= starts[i] - 0.001 && t < starts[i] + dur) byAsset.set(c.assetId, { clip: c, local: t - starts[i] });
  });
  const srcVol = p.audio?.sourceVolume ?? 1;
  state.sources.forEach((src, id) => {
    const asset = assetsById().get(id);
    if (!asset || asset.kind !== 'video' || !src || !src.play) return;
    const hit = byAsset.get(id);
    if (!hit) {
      if (!src.paused) src.pause();
      src.muted = true;
      return;
    }
    const target = hit.clip.inPoint + hit.local * (hit.clip.speed || 1);
    const drift = Math.abs(src.currentTime - target);
    if (force || drift > 0.25) {
      try { src.currentTime = Math.max(0, Math.min(asset.duration - 0.02, target)); } catch (e) { /* not seekable yet */ }
    }
    const vol = Math.max(0, Math.min(1, (hit.clip.volume ?? 1) * srcVol));
    src.volume = vol;
    src.muted = vol === 0;
    if (src.paused) {
      src.playbackRate = Math.max(0.25, Math.min(4, hit.clip.speed || 1));
      const pr = src.play();
      if (pr && pr.catch) pr.catch(() => {});
    }
  });
}

function play() {
  if (state.playing) { pause(); return; }
  const total = timelineTotal();
  if (!total) return;
  state.playing = true;
  $('#play-pause').textContent = '⏸';
  setPreviewScale(PREVIEW_SCALE_PLAYING);
  const t0 = performance.now() - state.time * 1000;
  syncSources(state.time, true);
  // Draw at ~30 fps even on a 60-120Hz screen: the video is 30 fps anyway and
  // every canvas draw on a phone costs real time.
  let lastDraw = 0;
  const tick = () => {
    if (!state.playing) return;
    const t = (performance.now() - t0) / 1000;
    if (t >= total) { state.time = 0; pause(); drawCurrent(); return; }
    state.time = t;
    syncSources(t);
    const now = performance.now();
    if (now - lastDraw >= 1000 / 32) { lastDraw = now; drawCurrent(); }
    state.raf = requestAnimationFrame(tick);
  };
  state.raf = requestAnimationFrame(tick);
}

function pause() {
  state.playing = false;
  $('#play-pause').textContent = '▶';
  if (state.raf) cancelAnimationFrame(state.raf);
  state.raf = null;
  state.sources.forEach((src) => { if (src && src.pause && !src.paused) src.pause(); });
  setPreviewScale(1);
  drawCurrent();
}

/* ----------------------------------------------------------------- export --- */
function timelineSeconds() {
  return state.project.clips.reduce((sum, c, i) => sum + (i === 0 ? clipDuration(c) : clipDuration(c) - (c.transition === 'none' ? 0 : c.transitionDuration)), 0);
}

function deviceMemoryGB() {
  return typeof navigator !== 'undefined' && navigator.deviceMemory ? navigator.deviceMemory : null;
}

/** Chunk length in seconds. 0 means: render the whole timeline in one pass. */
function chunkLengthFor(total) {
  if (window.__noChunk) return 0;   // test hook: force a single pass
  const mem = deviceMemoryGB();
  const limit = mem == null ? 15 : mem <= 2 ? 8 : mem <= 4 ? 12 : 20;
  if (total <= limit) return 0;
  return limit;
}

function renderMemoryNote() {
  const el = $('#mem-note');
  if (!el) return;
  const mem = deviceMemoryGB();
  const total = timelineSeconds();
  const chunk = chunkLengthFor(total);
  const parts = chunk ? Math.ceil(total / chunk) : 1;
  el.textContent = `ذاكرة الجهاز: ${mem == null ? 'المتصفح ما بيعلنهاش' : mem + ' GB'} · التصدير ${chunk ? `على ${parts} أجزاء (${chunk}s لكل جزء)` : 'مرة واحدة'}`;
}

/* ------------------------------------------------- export quality --- */
/* Two files, one picture: the full 1080x1920 master, and a lighter 720x1280
   copy for sharing. Android chat players stall on the 8 Mbps master, so the
   light copy is what he sends to people. Same frame, same edit, less data. */
const QUALITY = {
  full: { w: 1080, h: 1920, bitrate: 8_000_000, label: 'كاملة' },
  light: { w: 720, h: 1280, bitrate: 2_000_000, label: 'خفيفة' },
};

function currentQuality() {
  const el = $('#export-quality');
  const v = el ? el.value : (state.project?.exportQuality || 'full');
  return QUALITY[v] ? v : 'full';
}

function renderQualityNote() {
  const note = $('#export-quality-note');
  if (!note) return;
  const q = QUALITY[currentQuality()];
  const secs = timelineSeconds();
  const mb = ((q.bitrate + 192_000) / 8 * secs) / 1e6;
  note.textContent = secs
    ? `${q.label} · ${q.w}×${q.h} · الحجم المتوقع ~${mb.toFixed(1)} MB لـ ${secs.toFixed(0)} ثانية`
    : `${q.label} · ${q.w}×${q.h}`;
  // the export button and the header chip state the size the file will be
  const btn = $('#export-btn');
  if (btn) btn.innerHTML = `تصدير <span dir="ltr">${q.w}×${q.h}</span>`;
  const chip = $('#chip-frame');
  if (chip) chip.textContent = `${q.w} × ${q.h}`;
}

async function exportVideo() {
  const btn = $('#export-btn');
  const cancelBtn = $('#cancel-btn');
  btn.disabled = true;
  cancelBtn?.classList.remove('hidden');
  const controller = new AbortController();
  window.__exportController = controller;
  const started = performance.now();
  const total = timelineSeconds();
  // the chosen quality changes the render size and the bitrate for this run
  // only; the project keeps its own 1080x1920 frame
  const qKey = currentQuality();
  const q = QUALITY[qKey];
  const prev = { w: OUT_W, h: OUT_H };
  setOutputSize(q.w, q.h);
  setVideoBitrate(q.bitrate);
  const cv = canvas();
  cv.width = q.w; cv.height = q.h;
  setJob('تصدير', 0, 'تهيئة المحرك…');
  let done = 0;
  try {
    const chunk = chunkLengthFor(total);
    const ranges = [];
    if (chunk) {
      const mem = deviceMemoryGB();
      const ok = window.confirm(`الفيديو ${total.toFixed(0)} ثانية${mem ? ` والجهاز معلن ${mem} GB` : ''}. هيتصدّر على ${Math.ceil(total / chunk)} أجزاء ويتجمعوا في ملف واحد عشان الذاكرة متوقعش. نكمل؟`);
      if (!ok) { setJob('تصدير', 0, 'اتلغى التصدير'); return; }
      for (let from = 0; from < total - 0.05; from += chunk) ranges.push([from, Math.min(total, from + chunk)]);
    } else {
      ranges.push([0, total]);
    }

    const parts = [];
    let last = null;
    for (let i = 0; i < ranges.length; i++) {
      const [from, to] = ranges[i];
      const label = ranges.length > 1 ? `جزء ${i + 1}/${ranges.length} · ` : '';
      const expectFrames = Math.max(1, Math.round((to - from) * FPS));
      const r = await renderProject(state.project, state.assets, {
        from, to,
        signal: controller.signal,
        onProgress: (p) => {
          const overall = (i + p) / ranges.length;
          const elapsed = (performance.now() - started) / 1000;
          const eta = overall > 0.02 ? (elapsed / overall) * (1 - overall) : null;
          setJob('تصدير', overall, `${label}${Math.round(overall * 100)}% · ${Math.round(p * expectFrames)}/${expectFrames} إطار` + (eta ? ` · باقي ~${eta.toFixed(0)}s` : ''));
        },
      });
      last = r;
      let blob = r.blob;
      if (r.audioTrack) {
        setJob('تصدير', (i + 0.9) / ranges.length, `${label}ترميز الصوت AAC…`);
        try {
          blob = await muxWithAac(r.blob, buildWav(r.audioTrack), {
            onNote: (n) => setJob('تصدير', (i + 0.93) / ranges.length, n),
            onProgress: (p) => setJob('تصدير', (i + 0.9 + p * 0.1) / ranges.length, `${label}AAC ${Math.round(p * 100)}%`),
          });
        } catch (e) {
          console.warn('AAC pass failed', e);
          toast('تعذر ترميز AAC لهذا الجزء — الجزء بصوت المتصفح أو بدون صوت', true);
        }
      }
      parts.push(blob);
      done = i + 1;
    }

    let finalBlob = parts.length > 1 ? await concatMp4(parts, { onNote: (n) => setJob('تصدير', 0.99, n) }) : parts[0];
    const name = `${state.project.name || 'purple'}-${OUT_W}x${OUT_H}.mp4`;
    const url = armDownload(finalBlob, safeFileName(name));
    const totalFrames = Math.round(total * FPS);
    $('#outputs').innerHTML = `<div class="output-item"><span>${name}<br><span class="hint">${(finalBlob.size / 1e6).toFixed(2)}MB · ${totalFrames} إطار · ${total.toFixed(1)}s · ${parts.length > 1 ? parts.length + ' أجزاء مدمجة' : 'جزء واحد'}</span></span><a href="${url}" download="${name}">تنزيل</a></div>`;
    const secs = ((performance.now() - started) / 1000).toFixed(1);
    setJob('تصدير', 1, `تم التصدير في ${secs}s · ${(finalBlob.size / 1e6).toFixed(2)}MB · ${parts.length > 1 ? parts.length + ' أجزاء' : 'ملف واحد'}`);
    toast('تم التصدير — الملف على جهازك');
    window.__lastExport = { blob: finalBlob, seconds: +secs, frames: Math.round(total * FPS), duration: total, parts: parts.length };
  } catch (e) {
    if (e && e.name === 'AbortError') {
      console.warn('export aborted');
      setJob('تصدير', 0, `تم إلغاء التصدير بعد ${done} أجزاء`);
      toast('اتلغى التصدير — الذاكرة اتحررت');
    } else {
      console.error(e);
      setJob('تصدير', 0, `فشل: ${e.message}`);
      toast(`فشل التصدير: ${e.message}`, true);
    }
  } finally {
    // put the editor back on the project's own frame
    setOutputSize(prev.w, prev.h);
    setVideoBitrate(QUALITY.full.bitrate);
    const cv2 = canvas();
    cv2.width = prev.w; cv2.height = prev.h;
    try { drawCurrent(); } catch (e) { /* nothing to draw yet */ }
    btn.disabled = false;
    cancelBtn?.classList.add('hidden');
    window.__exportController = null;
  }
}

/* -------------------------------------------------------------- download --- */
/* One blob URL per finished export. It is never revoked while the page lives,
   because Android Chrome reads the blob after the click and a re-render or a
   second export must not pull the file out from under it. The previous URL is
   released only after two minutes, when the browser is done with it. */
let dlUrl = null;
let dlName = 'purple.mp4';

/* Android Chrome ignores a download attribute whose name it cannot use and then
   saves the file as "download" with no extension, which is useless on a phone.
   Keep the saved name ASCII and always ending in .mp4. */
function safeFileName(name) {
  const cleaned = String(name)
    .replace(/[^\x20-\x7e]+/g, ' ')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  if (/^\d+x\d+\.mp4$/i.test(cleaned)) return `purple-${cleaned}`;
  return /[A-Za-z0-9]/.test(cleaned) && /\.mp4$/i.test(cleaned) ? cleaned : `purple-${OUT_W}x${OUT_H}.mp4`;
}

function armDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const prev = dlUrl;
  dlUrl = url;
  dlName = name;
  if (prev) setTimeout(() => { try { URL.revokeObjectURL(prev); } catch (e) { /* already gone */ } }, 120000);
  for (const sel of ['#download-btn', '#dl-main']) {
    const el = $(sel);
    if (!el) continue;
    el.href = url; el.download = name; el.classList.remove('hidden');
  }
  const open = $('#dl-open');
  if (open) open.href = url;
  const fb = $('#dl-fallback');
  if (fb) fb.classList.remove('hidden');
  return url;
}

/* Fallback path: if this browser ignores the download attribute, open the file
   in a new tab instead so the user can still save it. */
function bindDownloadFallback() {
  for (const sel of ['#download-btn', '#dl-main']) {
    const el = $(sel);
    if (!el) continue;
    el.addEventListener('click', (e) => {
      if (!dlUrl) return;
      el.href = dlUrl; el.download = dlName;
      if (!('download' in el)) {
        e.preventDefault();
        window.open(dlUrl, '_blank', 'noopener');
      }
    });
  }
}

/* Player transport: prev/next jump to clip boundaries (they were dead buttons). */
async function jumpScene(dir) {
  const p = state.project;
  if (!p.clips.length) return;
  const total = timelineTotal();
  const starts = clipStartTimes(p).filter((s) => s >= 0);
  const cur = state.time;
  let target;
  if (dir > 0) {
    target = total;
    for (const s of starts) if (s > cur + 0.08) { target = s; break; }
  } else {
    target = 0;
    for (let i = starts.length - 1; i >= 0; i--) if (starts[i] < cur - 0.08) { target = starts[i]; break; }
  }
  state.time = Math.max(0, Math.min(total - 0.01, target));
  await seekAll(state.time);
  drawCurrent();
}

/* ------------------------------------------------------------------- bind --- */
function bind() {
  bindDownloadFallback();
  $('#demo-btn').addEventListener('click', async () => {
    const btn = $('#demo-btn');
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      setJob('استيراد', 0.1, 'بنجيب ملف التجربة…');
      const res = await fetch('./demo/demo.mp4', { cache: 'force-cache' });
      if (!res.ok) throw new Error('demo missing');
      const blob = await res.blob();
      await importFile(new File([blob], 'demo.mp4', { type: 'video/mp4' }));
    } catch (e) {
      console.warn('demo failed', e);
      toast('ملف التجربة مش متاح — استورد فيديو من جهازك', true);
    } finally {
      btn.disabled = false;
    }
  });
  $('#browse-btn').addEventListener('click', () => $('#file-input').click());
  $('#file-input').addEventListener('change', async (e) => {
    for (const file of Array.from(e.target.files || [])) await importFile(file);
    e.target.value = '';
  });
  const dz = $('#dropzone');
  ['dragover', 'dragenter'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
  dz.addEventListener('drop', async (e) => { for (const f of Array.from(e.dataTransfer.files || [])) await importFile(f); });

  document.querySelectorAll('#tabs .tab').forEach((tab) => tab.addEventListener('click', () => {
    document.querySelectorAll('#tabs .tab').forEach((t) => t.classList.toggle('active', t === tab));
    ['media', 'scenes', 'captions', 'timeline', 'audio', 'overlays', 'templates'].forEach((name) => {
      $('#tab-' + name).classList.toggle('hidden', name !== tab.dataset.tab);
    });
  }));

  $('#play-pause').addEventListener('click', play);
  $('#clear-timeline').addEventListener('click', () => {
    if (!state.project.clips.length) return;
    if (!window.confirm('تفريغ التايملاين؟ المقاطع هتتشال من المشروع، والملفات المستوردة تفضل موجودة.')) return;
    state.project.clips = [];
    state.time = 0;
    db.putProject(state.project);
    renderAll();
    drawCurrent();
    toast('اتفرغ التايملاين');
  });
  $('#split-words-btn').addEventListener('click', () => {
    if (!state.project.captions.length) { toast('مفيش كابشن الأول', true); return; }
    state.project.captions.forEach((c) => { c.words = distributeWords(c); });
    db.putProject(state.project);
    renderCaptions(window.__app);
    drawCurrent();
    toast('اتوزعت الكلمات على كل السطور');
  });
  $('#next-scene').addEventListener('click', () => jumpScene(1));
  $('#prev-scene').addEventListener('click', () => jumpScene(-1));
  $('#preview-btn').addEventListener('click', async () => { await seekAll(state.time); drawCurrent(); toast('تم تحديث المعاينة'); });
  $('#export-btn').addEventListener('click', exportVideo);
  $('#export-quality')?.addEventListener('change', (e) => {
    state.project.exportQuality = e.target.value;
    app.save();
    renderQualityNote();
    // RTL: isolate the numbers or the line reads as 1280x720
    const dims = e.target.value === 'light' ? '\u2066720×1280\u2069' : '\u20661080×1920\u2069';
    toast(e.target.value === 'light' ? `التصدير الجاي ${dims} خفيف للمشاركة` : `التصدير الجاي ${dims} كامل`);
  });
  $('#cancel-btn')?.addEventListener('click', () => { window.__exportController?.abort(); });
  $('#save-btn').addEventListener('click', async () => {
    await db.putProject(state.project);
    await renderProjectList();
    toast('تم حفظ المشروع على جهازك');
  });
  $('#project-title').addEventListener('click', async () => {
    const name = window.prompt('اسم المشروع', state.project.name);
    if (!name) return;
    state.project.name = name.trim().slice(0, 60) || state.project.name;
    await db.putProject(state.project);
    renderAll();
    await renderProjectList();
  });
  $('#add-line-btn').addEventListener('click', () => addCaptionLine(window.__app, 'اكتب النص هنا'));
  wireCaptionControls(window.__app);
  wireDictation(window.__app);
  wireAudio(window.__app);
  wireOverlays(window.__app);
  wireScenes(window.__app);
  wireOneClick(window.__app);

  /* Experimental on-device transcription. The panel states the download size
     before anything is fetched, and nothing loads until he taps "تنزيل وابدأ". */
  $('#transcribe-btn').addEventListener('click', () => {
    const hasVideo = state.project.clips.some((c) => {
      const a = assetsById().get(c.assetId);
      return a && a.kind === 'video';
    });
    if (!hasVideo) { toast('استورد فيديو الأول', true); return; }
    $('#asr-panel').classList.remove('hidden');
    $('#asr-panel').scrollIntoView({ block: 'nearest' });
  });
  $('#asr-close').addEventListener('click', () => $('#asr-panel').classList.add('hidden'));
  $('#asr-go').addEventListener('click', async () => {
    const btn = $('#asr-go');
    if (btn.dataset.mode === 'run') { cancelTranscribe(); btn.textContent = 'بنوقف…'; return; }
    btn.dataset.mode = 'run';
    btn.textContent = 'وقف النسخ';
    $('#asr-close').disabled = true;
    try {
      setJob('نسخ تلقائي', 0.02, 'بنحضّر الصوت من الفيديو…');
      const lines = await transcribeProject(window.__app, ({ phase, progress, note, done, total }) => {
        if (phase === 'download') setJob('نسخ تلقائي', 0.05 + (progress || 0) * 0.45, note || 'تنزيل الموديل…');
        else setJob('نسخ تلقائي', 0.5 + 0.5 * ((done || 0) / Math.max(1, total)), note || 'بننسخ…');
      });
      state.project.captions = lines;
      state.project.captionsDraft = true;
      await db.putProject(state.project);
      renderAll();
      drawCurrent();
      $('#cap-hint').textContent = 'مسودة من النسخ التلقائي (تجريبي) — راجع الكلمات قبل التصدير';
      setJob('نسخ تلقائي', 1, `مسودة: ${lines.length} سطر — راجع الكلمات قبل التصدير`);
      toast(`نسخ تجريبي: ${lines.length} سطر (مسودة تحتاج مراجعة)`);
      $('#asr-panel').classList.add('hidden');
    } catch (e) {
      const msg = String(e && e.message || e);
      if (msg === 'cancelled') { setJob('نسخ تلقائي', 0, 'اتلغى النسخ'); toast('اتلغى النسخ التلقائي'); }
      else { setJob('نسخ تلقائي', 0, 'فشل: ' + msg); toast(msg, true); }
    } finally {
      btn.dataset.mode = '';
      btn.textContent = 'تنزيل وابدأ';
      $('#asr-close').disabled = false;
    }
  });
  $('#menu-btn').addEventListener('click', () => document.body.classList.toggle('nav-open'));
  $('#scrim').addEventListener('click', () => document.body.classList.remove('nav-open'));

  canvas().addEventListener('click', async (e) => {
    const rect = canvas().getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    state.time = ratio * timelineTotal();
    await seekAll(state.time);
    drawCurrent();
  });
}

boot();
