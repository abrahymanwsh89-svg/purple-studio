/* PURPLE STUDIO AUTO - browser edition: storage + shared helpers (no server). */

export let OUT_W = 1080;
export let OUT_H = 1920;
export const FPS = 30;
export function setOutputSize(w, h) { OUT_W = w; OUT_H = h; }

export const uid = (p = 'id') => `${p}_${Math.random().toString(36).slice(2, 10)}`;
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const fmt = (s) => (Number.isFinite(s) ? `${s.toFixed(2)}s` : '—');

export function newProject(name = 'مشروع جديد') {
  return {
    id: uid('prj'),
    name,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    template: 'tiktok',
    frame: { w: 1080, h: 1920 },   // set by the template presets
    safe: { top: 0.06, bottom: 0.22 },  // UI-safe zones as a fraction of the frame height
    clips: [],          // {id, assetId, inPoint, outPoint, transition, transitionDuration, motion, look, speed, volume}
    captions: [],       // {id, start, end, text, words:[{w,start,end}]}
    overlays: [],       // {id, assetId, x, y, scale, opacity, start, end}
    captionStyle: { font: 'kufi', anim: 'pop', position: 'bottom', size: 1, mode: 'word' },
    audio: { sourceVolume: 1, musicAssetId: null, musicVolume: 0.25, fadeIn: 0.4, fadeOut: 0.4 },
    analysis: null,     // {shots:[{start,end,motion,sharpness,score}], cuts:[], sourceAssetId}
    shorts: [],
    exports: [],        // {name, bytes, at}
  };
}

/* ------------------------------------------------------------------ idb --- */
const DB_NAME = 'purple-studio-auto';
const DB_VERSION = 1;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(store, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const os = t.objectStore(store);
    const out = fn(os);
    t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const db = {
  async putProject(p) { p.updatedAt = Date.now(); return tx('projects', 'readwrite', (s) => s.put(p)); },
  async getProject(id) { return tx('projects', 'readonly', (s) => s.get(id)); },
  async allProjects() {
    const list = await tx('projects', 'readonly', (s) => s.getAll());
    return (list || []).sort((a, b) => b.updatedAt - a.updatedAt);
  },
  async deleteProject(id) { return tx('projects', 'readwrite', (s) => s.delete(id)); },
  async putAsset(a) { return tx('assets', 'readwrite', (s) => s.put(a)); },
  async getAsset(id) { return tx('assets', 'readonly', (s) => s.get(id)); },
  async allAssets() { return (await tx('assets', 'readonly', (s) => s.getAll())) || []; },
  async deleteAsset(id) { return tx('assets', 'readwrite', (s) => s.delete(id)); },
};

/* --------------------------------------------------------------- toasts --- */
let toastTimer = null;
export function toast(message, isError = false) {
  const el = document.querySelector('#toast');
  if (!el) return;
  el.textContent = message;
  el.className = 'toast show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, isError ? 6000 : 3200);
}

export function setJob(title, pct, msg) {
  const t = document.querySelector('#job-title');
  const p = document.querySelector('#job-percent');
  const bar = document.querySelector('#job-bar');
  const m = document.querySelector('#job-msg');
  if (t && title != null) t.textContent = title;
  if (pct != null) {
    if (p) p.textContent = `${Math.round(pct * 100)}%`;
    if (bar) bar.style.width = `${Math.round(pct * 100)}%`;
  }
  if (m && msg != null) m.textContent = msg;
}

/* ------------------------------------------------------------- helpers ---- */
export function seek(video, time) {
  return new Promise((resolve) => {
    const target = clamp(time, 0, Math.max(0, (video.duration || 0) - 0.001));
    if (Math.abs(video.currentTime - target) < 0.001) { resolve(); return; }
    const done = () => { video.removeEventListener('seeked', done); resolve(); };
    video.addEventListener('seeked', done);
    video.currentTime = target;
  });
}

export function loadMediaElement(asset) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(asset.blob);
    if (asset.kind === 'image') {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('image decode failed'));
      img.src = url;
      return;
    }
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
    v.src = url;
    v.addEventListener('loadeddata', () => resolve(v), { once: true });
    v.addEventListener('error', () => reject(new Error('video decode failed')), { once: true });
  });
}

export function timelineDuration(project) {
  if (!project.clips.length) return 0;
  let total = 0;
  project.clips.forEach((c, i) => {
    const dur = clipDuration(c);
    total += (i === 0 ? dur : dur - (c.transition === 'none' ? 0 : c.transitionDuration));
  });
  return Math.max(0, total);
}

export function clipDuration(clip) {
  const span = Math.max(0.05, (clip.outPoint ?? 0) - (clip.inPoint ?? 0));
  return span / (clip.speed || 1);
}

export function clipStartTimes(project) {
  const starts = [];
  let t = 0;
  project.clips.forEach((c, i) => {
    if (i > 0) t -= (c.transition === 'none' ? 0 : c.transitionDuration);
    starts.push(t);
    t += clipDuration(c);
  });
  return starts;
}
