/* PURPLE STUDIO AUTO - timeline UI (milestone 2):
   multiple clips, trim, split at playhead, transitions, zoom/pan, looks, speed. */

import { clipDuration, clipStartTimes, uid, toast } from './core.js';
import { TRANSITIONS, LOOKS } from './media.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

const MOTIONS = ['none', 'zoom_in', 'zoom_out', 'pan_left', 'pan_right'];
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];


function renderCutMarkers(app) {
  const box = document.querySelector('#cut-markers');
  if (!box) return;
  const a = app.project.analysis;
  const total = app.project.clips.reduce((s, c, i) => s + (i === 0 ? clipDuration(c) : clipDuration(c) - (c.transition === 'none' ? 0 : c.transitionDuration)), 0);
  if (!a || !a.cuts || !a.cuts.length || !total) {
    box.innerHTML = `<span class="cm-label">مفيش علامات قص — اعمل تحليل محلي من تاب «المشاهد»</span>`;
    return;
  }
  box.innerHTML = `<span class="cm-label">علامات القص من التحليل المحلي</span>` + a.cuts
    .filter((c) => c <= total)
    .map((c) => `<i style="inset-inline-start:${Math.min(99, (c / total) * 100)}%" data-cut="${c}" title="${c.toFixed(2)}s"></i>`)
    .join("");
  box.querySelectorAll('[data-cut]').forEach((el) => el.addEventListener('click', () => {
    app.time = Number(el.dataset.cut);
    app.drawCurrent();
  }));
}

export function renderTimeline(app) {
  const project = app.project;
  const list = $('#clip-list');
  const starts = clipStartTimes(project);
  if (!project.clips.length) {
    list.innerHTML = `<div class="hint">التايملاين فاضي. استورد فيديو من تبويب الوسائط.</div>`;
    $('#timeline-total').textContent = '0.0s';
    return;
  }
  list.innerHTML = project.clips.map((c, i) => {
    const asset = app.assets.find((a) => a.id === c.assetId);
    const dur = clipDuration(c);
    return `<div class="clip-row" data-id="${c.id}">
      <div class="clip-index">${i + 1}</div>
      <div>
        <div class="clip-title">${asset ? asset.name : 'ملف'} <span class="muted">· ${dur.toFixed(2)}s @ ${starts[i].toFixed(2)}s</span></div>
        <div class="clip-fields">
          <label>من <input class="input input-sm num" data-f="inPoint" value="${c.inPoint.toFixed(2)}" /></label>
          <label>إلى <input class="input input-sm num" data-f="outPoint" value="${c.outPoint.toFixed(2)}" /></label>
          <label>سرعة
            <select class="input input-sm" data-f="speed">
              ${SPEEDS.map((s) => `<option value="${s}" ${c.speed === s ? 'selected' : ''}>${s}x</option>`).join('')}
            </select>
          </label>
          <label>انتقال
            <select class="input input-sm" data-f="transition">
              ${TRANSITIONS.map((t) => `<option value="${t}" ${c.transition === t ? 'selected' : ''}>${t}</option>`).join('')}
            </select>
          </label>
          <label>مدة الانتقال <input class="input input-sm num" data-f="transitionDuration" value="${c.transitionDuration.toFixed(2)}" /></label>
          <label>حركة
            <select class="input input-sm" data-f="motion">
              ${MOTIONS.map((m) => `<option value="${m}" ${c.motion === m ? 'selected' : ''}>${m.replace('_', ' ')}</option>`).join('')}
            </select>
          </label>
          <label>فلتر
            <select class="input input-sm" data-f="look">
              ${Object.keys(LOOKS).map((l) => `<option value="${l}" ${c.look === l ? 'selected' : ''}>${l}</option>`).join('')}
            </select>
          </label>
          <label>صوت <input class="input input-sm num" data-f="volume" value="${(c.volume ?? 1).toFixed(2)}" /></label>
          <label>تلاشي صوت البداية <input class="input input-sm num" data-f="fadeIn" value="${(c.fadeIn ?? 0).toFixed(2)}" /></label>
          <label>تلاشي صوت النهاية <input class="input input-sm num" data-f="fadeOut" value="${(c.fadeOut ?? 0).toFixed(2)}" /></label>
        </div>
      </div>
      <div class="clip-actions">
        <button class="btn btn-ghost btn-sm" data-up="${c.id}" title="تقديم">↑</button>
        <button class="btn btn-ghost btn-sm" data-down="${c.id}" title="تأخير">↓</button>
        <button class="btn btn-ghost btn-sm" data-split="${c.id}" title="قص عند المؤشر">✂</button>
        ${i < project.clips.length - 1 ? `<button class="btn btn-ghost btn-sm" data-merge="${c.id}" title="دمج مع المقطع اللي بعده">⛓</button>` : ''}
        <button class="btn btn-ghost btn-sm" data-dup="${c.id}" title="تكرار">⧉</button>
        <button class="btn btn-ghost btn-sm btn-danger" data-del="${c.id}" title="حذف">✕</button>
      </div>
    </div>`;
  }).join("");
  $('#timeline-total').textContent = `${project.clips.reduce((s, c, i) => s + (i === 0 ? clipDuration(c) : clipDuration(c) - (c.transition === 'none' ? 0 : c.transitionDuration)), 0).toFixed(2)}s`;
  renderCutMarkers(app);

  $$('#clip-list [data-f]').forEach((el) => el.addEventListener('change', () => {
    const id = el.closest('.clip-row').dataset.id;
    const clip = project.clips.find((c) => c.id === id);
    const field = el.dataset.f;
    let value = el.value;
    if (['inPoint', 'outPoint', 'transitionDuration', 'volume', 'speed', 'fadeIn', 'fadeOut'].includes(field)) value = parseFloat(value);
    if (Number.isNaN(value)) { toast('قيمة غير صحيحة', true); return; }
    if (field === 'inPoint' || field === 'outPoint') {
      const asset = app.assets.find((a) => a.id === clip.assetId);
      // a still has no length of its own, so its clip can be as long as the user wants
      const max = asset ? (asset.kind === 'image' ? 120 : asset.duration) : value;
      clip[field] = Math.max(0, Math.min(value, max));
      if (clip.outPoint - clip.inPoint < 0.2) clip.outPoint = clip.inPoint + 0.2;
    } else if (field === 'transitionDuration') {
      clip.transitionDuration = Math.max(0.05, Math.min(value, Math.min(clipDuration(clip) / 2, 2)));
    } else {
      clip[field] = value;
    }
    app.save(); app.drawCurrent();
    // defer the full re-render: replacing the list while the input still has
    // focus throws inside the DOM and can drop the element mid-blur
    setTimeout(() => app.renderAll(), 0);
  }));

  $$('[data-up]').forEach((b) => b.addEventListener('click', () => move(app, b.dataset.up, -1)));
  $$('[data-down]').forEach((b) => b.addEventListener('click', () => move(app, b.dataset.down, 1)));
  $$('[data-del]').forEach((b) => b.addEventListener('click', () => {
    app.project.clips = app.project.clips.filter((c) => c.id !== b.dataset.del);
    if (!app.project.clips.length) app.project.clips = [];
    app.project.clips[0] && (app.project.clips[0].transition = 'none');
    app.save(); app.renderAll(); app.drawCurrent();
  }));
  $$('[data-dup]').forEach((b) => b.addEventListener('click', () => {
    const i = app.project.clips.findIndex((c) => c.id === b.dataset.dup);
    const copy = { ...app.project.clips[i], id: uid('clp') };
    app.project.clips.splice(i + 1, 0, copy);
    app.save(); app.renderAll(); app.drawCurrent();
  }));
  $$('[data-split]').forEach((b) => b.addEventListener('click', () => splitAtPlayhead(app, b.dataset.split)));
  $$('[data-merge]').forEach((b) => b.addEventListener('click', () => mergeWithNext(app, b.dataset.merge)));
}

function move(app, id, delta) {
  const clips = app.project.clips;
  const i = clips.findIndex((c) => c.id === id);
  const j = i + delta;
  if (j < 0 || j >= clips.length) return;
  [clips[i], clips[j]] = [clips[j], clips[i]];
  clips[0].transition = 'none';
  app.save(); app.renderAll(); app.drawCurrent();
}

export function splitAtPlayhead(app, clipId) {
  const project = app.project;
  const starts = clipStartTimes(project);
  const i = project.clips.findIndex((c) => c.id === clipId);
  const clip = project.clips[i];
  if (!clip) return;
  const local = app.time - starts[i];
  const dur = clipDuration(clip);
  if (local <= 0.2 || local >= dur - 0.2) {
    toast(`حرّك المؤشر داخل المقطع (طوله ${dur.toFixed(1)}s) ثم اضغط قص`, true);
    return;
  }
  const cutInSource = clip.inPoint + local * (clip.speed || 1);
  const second = { ...clip, id: uid('clp'), inPoint: +cutInSource.toFixed(3), transition: 'none', transitionDuration: 0.2 };
  clip.outPoint = +cutInSource.toFixed(3);
  project.clips.splice(i + 1, 0, second);
  app.save(); app.renderAll(); app.drawCurrent();
  toast(`تم القص عند ${(starts[i] + local).toFixed(2)}s`);
  renderCutMarkers(app);
}

/* Merge two neighbours back into one clip. Only honest when both point at the
   same file and the second starts exactly where the first ends - otherwise the
   join would silently drop frames or re-encode, so it refuses and says why. */
export function mergeWithNext(app, clipId) {
  const clips = app.project.clips;
  const i = clips.findIndex((c) => c.id === clipId);
  if (i < 0 || i >= clips.length - 1) return;
  const a = clips[i];
  const b = clips[i + 1];
  if (a.assetId !== b.assetId) {
    toast('الدمج بيشتغل على مقطعين من نفس الملف — اقص الملف نفسه بدل ما تجمع ملفين', true);
    return;
  }
  if (Math.abs(a.outPoint - b.inPoint) > 0.06) {
    toast('المقطعين مش ورا بعض في نفس الفيديو — ظبط «إلى» و«من» الأول', true);
    return;
  }
  const total = clipDuration(a) + clipDuration(b);
  if (!window.confirm(`دمج المقطع ${i + 1} والمقطع ${i + 2} في مقطع واحد (${total.toFixed(2)}s)؟`)) return;
  a.outPoint = b.outPoint;
  clips.splice(i + 1, 1);
  clips[0] && (clips[0].transition = 'none');
  app.save(); app.renderAll(); app.drawCurrent();
  toast(`اتدمجوا في مقطع واحد (${total.toFixed(2)}s)`);
}
