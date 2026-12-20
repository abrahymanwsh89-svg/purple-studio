/* PURPLE STUDIO AUTO - milestone 4: music bed + source levels + fades.
   Everything runs on the device; nothing is uploaded. */

import { uid, toast, loadMediaElement, db } from './core.js';

const $ = (s, r = document) => r.querySelector(s);

function audioState(project) {
  project.audio = project.audio || {};
  const a = project.audio;
  if (a.sourceVolume == null) a.sourceVolume = 1;
  if (a.musicVolume == null) a.musicVolume = 0.25;
  if (a.fadeIn == null) a.fadeIn = 0.4;
  if (a.fadeOut == null) a.fadeOut = 0.4;
  if (a.loop == null) a.loop = true;
  if (a.duck == null) a.duck = true;
  if (a.duckDepth == null) a.duckDepth = 0.55;
  if (a.musicAssetId === undefined) a.musicAssetId = null;
  return a;
}

export function renderAudio(app) {
  const a = audioState(app.project);
  const asset = app.assets.find((x) => x.id === a.musicAssetId);
  const name = $('#music-name');
  if (!name) return;
  name.value = asset ? asset.name : 'لا يوجد';
  const set = (id, out, value, fmt) => {
    const el = $('#' + id);
    if (el) el.value = value;
    const o = $('#' + out);
    if (o) o.textContent = fmt(value);
  };
  set('music-level', 'music-level-out', a.musicVolume, (v) => `${Math.round(v * 100)}%`);
  set('music-fadein', 'music-fadein-out', a.fadeIn, (v) => `${Number(v).toFixed(1)}s`);
  set('music-fadeout', 'music-fadeout-out', a.fadeOut, (v) => `${Number(v).toFixed(1)}s`);
  set('src-level', 'src-level-out', a.sourceVolume, (v) => `${Math.round(v * 100)}%`);
  const loop = $('#music-loop');
  if (loop) loop.checked = a.loop !== false;
  const duck = $('#music-duck');
  if (duck) duck.checked = a.duck !== false;
  set('music-duck-depth', 'music-duck-depth-out', a.duckDepth, (v) => `${Math.round(v * 100)}%`);
}

async function importMusic(app, file) {
  if (!file) return;
  const asset = {
    id: uid('ast'),
    name: file.name,
    kind: 'audio',
    blob: file,
    size: file.size,
    duration: 0,
    width: 0,
    height: 0,
    hasAudio: true,
    createdAt: Date.now(),
  };
  try {
    const actx = new AudioContext();
    const buf = await actx.decodeAudioData(await file.arrayBuffer());
    asset.duration = buf.duration;
    actx.close();
  } catch (e) {
    toast('الملف ده مش صوت مقروء', true);
    return;
  }
  await db.putAsset(asset);
  app.assets.push(asset);
  const a = audioState(app.project);
  a.musicAssetId = asset.id;
  app.save();
  app.renderAll();
  toast(`تمت إضافة الموسيقى: ${file.name}`);
}

export function wireAudio(app) {
  const input = $('#music-input');
  $('#music-btn')?.addEventListener('click', () => input?.click());
  input?.addEventListener('change', async (e) => {
    await importMusic(app, e.target.files?.[0]);
    e.target.value = '';
  });

  const bind = (id, apply, outId, fmt) => {
    const el = $('#' + id);
    if (!el) return;
    el.addEventListener('input', () => {
      const a = audioState(app.project);
      apply(a, parseFloat(el.value));
      const o = $('#' + outId);
      if (o) o.textContent = fmt(parseFloat(el.value));
      app.save();
      app.drawCurrent();
    });
  };
  bind('music-level', (a, v) => { a.musicVolume = v; }, 'music-level-out', (v) => `${Math.round(v * 100)}%`);
  bind('music-fadein', (a, v) => { a.fadeIn = v; }, 'music-fadein-out', (v) => `${v.toFixed(1)}s`);
  bind('music-fadeout', (a, v) => { a.fadeOut = v; }, 'music-fadeout-out', (v) => `${v.toFixed(1)}s`);
  bind('src-level', (a, v) => { a.sourceVolume = v; }, 'src-level-out', (v) => `${Math.round(v * 100)}%`);

  bind('music-duck-depth', (a, v) => { a.duckDepth = v; }, 'music-duck-depth-out', (v) => `${Math.round(v * 100)}%`);

  $('#music-loop')?.addEventListener('change', (e) => {
    const a = audioState(app.project);
    a.loop = e.target.checked;
    app.save();
  });

  $('#music-duck')?.addEventListener('change', (e) => {
    const a = audioState(app.project);
    a.duck = e.target.checked;
    app.save();
  });

  $('#music-clear')?.addEventListener('click', () => {
    const a = audioState(app.project);
    a.musicAssetId = null;
    app.save();
    app.renderAll();
    toast('تم حذف الموسيقى من المشروع');
  });
}
