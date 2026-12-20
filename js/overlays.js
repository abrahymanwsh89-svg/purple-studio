/* PURPLE STUDIO AUTO - milestone 4: image / video overlays on top of the source.
   Position, scale, opacity and start/end on the timeline. Rendered on the canvas,
   so overlays are burned into the exported MP4. */

import { uid, toast, loadMediaElement, db } from './core.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

const pct = (v) => `${Math.round(v * 100)}%`;

export function renderOverlays(app) {
  const list = $('#overlay-list');
  if (!list) return;
  const ovs = app.project.overlays || [];
  if (!ovs.length) {
    list.innerHTML = `<div class="hint" style="padding:8px 6px">لا طبقات بعد. اضغط «إضافة طبقة» واختار صورة أو فيديو.</div>`;
    return;
  }
  list.innerHTML = ovs.map((ov) => {
    const asset = app.assets.find((a) => a.id === ov.assetId);
    return `
    <div class="clip-row" data-id="${ov.id}">
      <div class="clip-index">${asset?.kind === 'image' ? '🖼' : '🎬'}</div>
      <div>
        <div class="clip-title">${asset ? asset.name : 'ملف مفقود'} <span class="muted">· ${(ov.start ?? 0).toFixed(1)}s → ${(ov.end ?? 0).toFixed(1)}s</span></div>
        <div class="clip-fields">
        <label class="wide">المقاس <input class="input input-sm" type="range" data-o="scale" min="0.05" max="1.2" step="0.01" value="${(ov.scale ?? 0.35).toFixed(2)}" /><span class="hint" data-out="scale">${pct(ov.scale ?? 0.35)}</span></label>
        <label class="wide">أفقي <input class="input input-sm" type="range" data-o="x" min="-0.45" max="0.45" step="0.005" value="${(ov.x ?? 0).toFixed(3)}" /><span class="hint" data-out="x">${Math.round((ov.x ?? 0) * 100)}</span></label>
        <label class="wide">رأسي <input class="input input-sm" type="range" data-o="y" min="0" max="0.9" step="0.005" value="${(ov.y ?? 0.12).toFixed(3)}" /><span class="hint" data-out="y">${Math.round((ov.y ?? 0.12) * 100)}</span></label>
        <label class="wide">شفافية <input class="input input-sm" type="range" data-o="opacity" min="0" max="1" step="0.01" value="${(ov.opacity ?? 1).toFixed(2)}" /><span class="hint" data-out="opacity">${pct(ov.opacity ?? 1)}</span></label>
        <label>من <input class="input input-sm num" type="number" step="0.1" min="0" data-o="start" value="${(ov.start ?? 0).toFixed(1)}" dir="ltr" /></label>
        <label>إلى <input class="input input-sm num" type="number" step="0.1" min="0" data-o="end" value="${(ov.end ?? 3).toFixed(1)}" dir="ltr" /></label>
        </div>
      </div>
      <div class="clip-actions">
        <button class="btn btn-ghost btn-sm btn-danger" data-odel="${ov.id}" title="حذف">✕</button>
      </div>
    </div>`;
  }).join("");

  $$('#overlay-list [data-o]').forEach((el) => el.addEventListener('input', () => {
    const row = el.closest('.clip-row');
    const ov = app.project.overlays.find((o) => o.id === row.dataset.id);
    if (!ov) return;
    const field = el.dataset.o;
    const value = parseFloat(el.value);
    if (Number.isNaN(value)) return;
    ov[field] = value;
    if (field === 'end' && ov.end <= ov.start + 0.1) ov.end = ov.start + 0.1;
    const out = row.querySelector(`[data-out="${field}"]`);
    if (out) out.textContent = field === 'x' || field === 'y' ? String(Math.round(value * 100)) : pct(value);
    app.save();
    app.drawCurrent();
  }));

  $$('#overlay-list [data-odel]').forEach((el) => el.addEventListener('click', () => {
    const id = el.dataset.odel;
    app.project.overlays = app.project.overlays.filter((o) => o.id !== id);
    app.save();
    app.renderAll();
    app.drawCurrent();
  }));
}

async function addOverlay(app, file) {
  if (!file) return;
  const isImage = (file.type || '').startsWith('image/');
  const asset = {
    id: uid('ast'),
    name: file.name,
    kind: isImage ? 'image' : 'video',
    blob: file,
    size: file.size,
    duration: 0,
    width: 0,
    height: 0,
    hasAudio: false,
    createdAt: Date.now(),
  };
  try {
    if (isImage) {
      const el = await loadMediaElement(asset);
      asset.width = el.naturalWidth;
      asset.height = el.naturalHeight;
    } else {
      const el = await loadMediaElement(asset);
      asset.width = el.videoWidth;
      asset.height = el.videoHeight;
      asset.duration = el.duration || 0;
    }
  } catch (e) {
    toast('الملف ده مش مقروء', true);
    return;
  }
  await db.putAsset(asset);
  app.assets.push(asset);
  const total = app.project.clips.reduce((s, c, i) => s + (i === 0 ? (c.outPoint - c.inPoint) : (c.outPoint - c.inPoint) - c.transitionDuration), 0) || 3;
  app.project.overlays = app.project.overlays || [];
  app.project.overlays.push({
    id: uid('ovl'),
    assetId: asset.id,
    x: 0,
    y: 0.12,
    scale: 0.35,
    opacity: 1,
    start: 0,
    end: Math.min(total, asset.duration || total || 3),
  });
  await app.refreshSources();
  app.save();
  app.renderAll();
  app.drawCurrent();
  toast(`تمت إضافة الطبقة: ${file.name}`);
}

export function wireOverlays(app) {
  const input = $('#overlay-input');
  $('#overlay-btn')?.addEventListener('click', () => input?.click());
  input?.addEventListener('change', async (e) => {
    for (const f of Array.from(e.target.files || [])) await addOverlay(app, f);
    e.target.value = '';
  });
}
