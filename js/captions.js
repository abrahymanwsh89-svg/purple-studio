/* PURPLE STUDIO AUTO - Arabic caption editor (milestone 3).
   Lines with editable start/end, per-word timings, and the style controls that
   the canvas renderer reads. Nothing here is decorative: every value ends up in
   the burned-in export. */

import { uid, toast } from './core.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

export function distributeWords(line) {
  const parts = (line.text || '').split(/\s+/).filter(Boolean);
  if (!parts.length) return [];
  const span = Math.max(0.2, (line.end || 0) - (line.start || 0));
  const step = span / parts.length;
  return parts.map((w, i) => ({
    w,
    start: +(line.start + i * step).toFixed(2),
    end: +(line.start + (i + 1) * step).toFixed(2),
  }));
}

function setText(id, text) { const el = document.getElementById(id); if (el) el.textContent = text; }
function setVal(id, v) { const el = document.getElementById(id); if (el) el.value = v; }

export function renderCaptions(app) {
  const project = app.project;
  const table = $('#caption-table');
  const style = project.captionStyle || {};
  setVal('cap-font', style.font || 'kufi');
  setVal('cap-anim', style.anim || 'pop');
  setVal('cap-pos', style.position || 'bottom');
  setVal('cap-mode', style.mode || 'word');
  setVal('cap-size', style.size ?? 1);
  setVal('cap-outline', style.outline ?? 10);
  setVal('cap-shadow', style.shadow ?? 12);
  setVal('cap-speed', style.speedMs ?? 160);
  setText('cap-size-out', Math.round((style.size ?? 1) * 100) + '%');
  setText('cap-outline-out', String(style.outline ?? 10));
  setText('cap-shadow-out', String(style.shadow ?? 12));
  setText('cap-speed-out', (style.speedMs ?? 160) + 'ms');
  setVal('cap-y', style.y ?? 0.5);
  const be = document.getElementById('cap-band'); if (be) be.checked = !!style.band;
  setText('cap-y-out', style.y != null ? Math.round(style.y * 100) + '%' : 'تلقائي');

  if (!project.captions.length) {
    table.innerHTML = `<div class="hint">لا كابشن بعد. اضغط «+ سطر» واكتب النص العربي، أو استخدم «توزيع الكلمات» لضبط التوقيت.</div>`;
    return;
  }
  table.innerHTML = project.captions.map((c, i) => `
    <div class="cap-block" data-id="${c.id}">
      <div class="cap-row">
        <input class="input input-sm" data-f="start" value="${(+c.start).toFixed(2)}" dir="ltr" title="بداية" />
        <input class="input input-sm" data-f="end" value="${(+c.end).toFixed(2)}" dir="ltr" title="نهاية" />
        <input class="input input-sm" data-f="text" value="${escapeAttr(c.text)}" dir="rtl" />
        <button class="del" data-del="${c.id}" title="حذف">✕</button>
      </div>
      <div class="cap-words">
        ${(c.words || []).map((w, j) => `
          <span class="word-chip" title="بداية الكلمة (ثانية)">
            <b>${escapeHtml(w.w)}</b>
            <input class="input input-sm word-time" data-word="${j}" value="${(+w.start).toFixed(2)}" dir="ltr" />
          </span>`).join("") || `<span class="hint">لا توقيت للكلمات — اضغط «توزيع»</span>`}
        <button class="btn btn-ghost btn-sm" data-distribute="${c.id}">توزيع الكلمات</button>
      </div>
    </div>`).join("");

  $$('#caption-table [data-f]').forEach((el) => el.addEventListener('change', () => {
    const block = el.closest('.cap-block');
    const line = project.captions.find((c) => c.id === block.dataset.id);
    const f = el.dataset.f;
    if (f === 'text') { line.text = el.value; line.words = distributeWords(line); }
    else {
      const v = parseFloat(el.value);
      if (Number.isNaN(v)) return;
      line[f] = Math.max(0, v);
      if (line.end <= line.start) line.end = line.start + 0.4;
      line.words = distributeWords(line);
    }
    app.save(); app.drawCurrent();
    setTimeout(() => app.renderAll(), 0);
  }));

  $$('#caption-table [data-word]').forEach((el) => el.addEventListener('change', () => {
    const block = el.closest('.cap-block');
    const line = project.captions.find((c) => c.id === block.dataset.id);
    const idx = parseInt(el.dataset.word, 10);
    const v = parseFloat(el.value);
    if (Number.isNaN(v) || !line.words[idx]) return;
    line.words[idx].start = v;
    if (idx > 0 && line.words[idx - 1].end > v) line.words[idx - 1].end = v;
    if (idx < line.words.length - 1 && line.words[idx + 1].start < v) line.words[idx + 1].start = v;
    line.words[idx].end = Math.max(v + 0.05, line.words[idx].end);
    app.save(); app.drawCurrent();
  }));

  $$('#caption-table [data-del]').forEach((b) => b.addEventListener('click', () => {
    project.captions = project.captions.filter((c) => c.id !== b.dataset.del);
    app.save(); app.renderAll(); app.drawCurrent();
  }));

  $$('#caption-table [data-distribute]').forEach((b) => b.addEventListener('click', () => {
    const line = project.captions.find((c) => c.id === b.dataset.distribute);
    line.words = distributeWords(line);
    app.save(); app.renderAll(); app.drawCurrent();
    toast('تم توزيع الكلمات بالتساوي على مدة السطر');
  }));
}

export function addCaptionLine(app, text = '') {
  const project = app.project;
  const start = +(app.time || 0).toFixed(2);
  const line = {
    id: uid('cap'), start, end: +(start + 2.5).toFixed(2), text,
  };
  line.words = distributeWords(line);
  project.captions.push(line);
  app.save(); app.renderAll(); app.drawCurrent();
  return line;
}

export function wireCaptionControls(app) {
  const styleFields = {
    'cap-font': ['font', (v) => v],
    'cap-anim': ['anim', (v) => v],
    'cap-pos': ['position', (v) => v],
    'cap-mode': ['mode', (v) => v],
    'cap-size': ['size', parseFloat],
    'cap-outline': ['outline', parseFloat],
    'cap-shadow': ['shadow', parseFloat],
    'cap-speed': ['speedMs', (v) => parseInt(v, 10)],
  };
  const bandEl = $('#cap-band');
  if (bandEl) {
    bandEl.checked = !!app.project.captionStyle.band;
    bandEl.addEventListener('change', () => {
      app.project.captionStyle.band = bandEl.checked;
      app.save(); app.drawCurrent();
    });
  }
  const yEl = $('#cap-y');
  if (yEl) {
    yEl.addEventListener('input', () => {
      const v = parseFloat(yEl.value);
      app.project.captionStyle.y = v;
      const out = $('#cap-y-out');
      if (out) out.textContent = Math.round(v * 100) + '%';
      app.save(); app.drawCurrent();
    });
  }
  Object.entries(styleFields).forEach(([id, [key, cast]]) => {
    const el = $('#' + id);
    if (!el) return;
    el.addEventListener('change', () => {
      app.project.captionStyle[key] = cast(el.value);
      if (key === 'position') {
        delete app.project.captionStyle.y;   // preset wins again
        const yo = $('#cap-y-out'); if (yo) yo.textContent = 'تلقائي';
      }
      if (key === 'size') $('#cap-size-out').textContent = Math.round(cast(el.value) * 100) + '%';
      if (key === 'outline') $('#cap-outline-out').textContent = el.value;
      if (key === 'shadow') $('#cap-shadow-out').textContent = el.value;
      if (key === 'speedMs') $('#cap-speed-out').textContent = el.value + 'ms';
      app.save(); app.drawCurrent();
    });
  });
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) { return escapeHtml(s).replace(/"/g, '&quot;'); }

/* -------------------------------------------------------------- dictation --- */
/* Real speech recognition through the browser API (Chrome on Android exposes
   webkitSpeechRecognition). It writes Arabic into the caption line being edited.
   Nothing here is simulated: if the browser has no recogniser, or the phone
   denies the mic, the user is told so. Note for the record: the audio goes to
   the browser's speech service, not to any server of this app. */
let recog = null;
let dictating = false;
let dictTargetId = null;
let dictBaseText = '';

function dictationTarget(app) {
  const lines = app.project.captions;
  if (!lines.length) return addCaptionLine(app, '');
  const focused = document.querySelector('#caption-table .cap-block:focus-within');
  const id = focused ? focused.dataset.id : (dictTargetId || lines[lines.length - 1].id);
  return lines.find((l) => l.id === id) || lines[lines.length - 1];
}

function setDictating(on, note) {
  dictating = on;
  const btn = $('#dictate-btn');
  if (btn) {
    btn.textContent = on ? '⏹ وقف الإملاء' : 'إملاء صوتي';
    btn.classList.toggle('btn-danger', on);
    btn.classList.toggle('btn-ghost', !on);
  }
  const hint = $('#cap-hint');
  if (hint) hint.textContent = note || (on ? 'بيسمع… اتكلم بالعربي' : 'الكلمات المهمة والأرقام تتلوّن تلقائيًا');
}

function startDictation(app) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { toast('الإملاء الصوتي مش متاح في المتصفح ده — افتح الصفحة في Chrome', true); return; }
  const line = dictationTarget(app);
  if (!line) { toast('مفيش سطر كابشن', true); return; }
  dictTargetId = line.id;
  dictBaseText = (line.text || '').trim();
  const r = new SR();
  r.lang = 'ar-EG';
  r.continuous = true;
  r.interimResults = true;
  r.maxAlternatives = 1;
  r.onstart = () => setDictating(true, 'بيسمع… اتكلم بالعربي');
  r.onresult = (ev) => {
    let interim = '';
    let finalText = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const res = ev.results[i];
      if (res.isFinal) finalText += res[0].transcript;
      else interim += res[0].transcript;
    }
    const target = app.project.captions.find((l) => l.id === dictTargetId) || line;
    if (finalText) {
      dictBaseText = (dictBaseText ? dictBaseText + ' ' : '') + finalText.trim();
      target.text = dictBaseText;
      target.words = distributeWords(target);
      app.save();
      renderCaptions(app);
      app.drawCurrent();
      setDictating(true, 'اتكتب: ' + finalText.trim().slice(0, 40));
    } else if (interim) {
      setDictating(true, 'بيسمع… ' + interim.trim().slice(0, 40));
    }
  };
  r.onerror = (ev) => {
    const map = {
      'not-allowed': 'الميكروفون مرفوض — اسمح للميكروفون من إعدادات Chrome',
      'service-not-allowed': 'خدمة التعرف على الكلام مش مسموحة على الجهاز ده',
      'language-not-supported': 'العربي (ar-EG) مش مدعوم في خدمة التعرف هنا',
      'audio-capture': 'مفيش ميكروفون متاح',
      network: 'التعرف على الكلام محتاج نت',
      'no-speech': 'مسمعتش حاجة — جرّب تاني',
    };
    toast(map[ev.error] || ('الإملاء وقف: ' + ev.error), true);
    setDictating(false);
    recog = null;
  };
  r.onend = () => { if (dictating) setDictating(false); recog = null; };
  recog = r;
  try { r.start(); } catch (e) { toast('مش قادر أبدأ الإملاء: ' + (e.message || e), true); setDictating(false); recog = null; }
}

export function wireDictation(app) {
  const btn = $('#dictate-btn');
  if (!btn) return;
  btn.addEventListener('click', () => {
    if (dictating && recog) {
      try { recog.stop(); } catch (e) { /* already stopped */ }
      setDictating(false);
      recog = null;
      return;
    }
    startDictation(app);
  });
  document.addEventListener('focusin', (e) => {
    const block = e.target.closest && e.target.closest('#caption-table .cap-block');
    if (block) dictTargetId = block.dataset.id;
  });
}
