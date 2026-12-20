/* PURPLE STUDIO AUTO - milestone 5: local analysis (scene detection, shot scoring,
   auto-shortening). Plain signal math on the device: no server, no model, no API.
   The UI says "تحليل محلي" on purpose - it is not AI and we do not pretend it is. */

import { uid, toast, setJob, clipDuration } from './core.js';
import { analyzeAsset, bestShots, buildShorts, clipsFromShots, buildAutoMontage, splitCaptionsAtCuts } from './media.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

let lastShorts = [];
let ignored = new Set();   // shot indexes the user rejected

function videos(app) {
  return app.assets.filter((a) => a.kind === 'video');
}

function scoreColor(v) {
  if (v >= 0.66) return '#34d399';
  if (v >= 0.4) return '#fbbf24';
  return '#f87171';
}

export function renderScenes(app) {
  const sel = $('#scene-source');
  if (!sel) return;
  const list = videos(app);
  const keep = sel.value;
  sel.innerHTML = list.length
    ? list.map((a) => `<option value="${a.id}">${a.name} · ${a.duration.toFixed(0)}s</option>`).join('')
    : `<option value="">لا فيديوهات</option>`;
  if (keep && list.some((a) => a.id === keep)) sel.value = keep;

  const a = app.project.analysis;
  const summary = $('#scene-summary');
  const shots = $('#shot-list');
  if (!a || !a.shots || !a.shots.length) {
    summary.innerHTML = `<div class="hint" style="padding:8px 6px">اختر فيديو ثم اضغط «اكتشاف المشاهد». التحليل محلي على جهازك — مش ذكاء اصطناعي.</div>`;
    shots.innerHTML = '';
    return;
  }
  const kept = a.shots.filter((s, i) => !ignored.has(i));
  const avg = kept.length ? (kept.reduce((s, x) => s + x.score, 0) / kept.length) : 0;
  summary.innerHTML = `
    <div class="analysis-card">
      <div class="analysis-row">
        <span class="badge-local">تحليل محلي على جهازك</span>
        <span class="muted">مفيش سيرفر ومفيش نموذج — حساب إشارة على فريمات الفيديو</span>
      </div>
      <div class="analysis-grid">
        <div><b>${a.shots.length}</b><span>مشهد</span></div>
        <div><b>${a.duration.toFixed(1)}s</b><span>طول الفيديو</span></div>
        <div><b>${(a.ms / 1000).toFixed(1)}s</b><span>وقت التحليل</span></div>
        <div><b>${a.sampledFrames}</b><span>فريم اتحلل</span></div>
        <div><b>${a.threshold}</b><span>عتبة القص</span></div>
        <div><b>${avg.toFixed(2)}</b><span>متوسط التقييم</span></div>
      </div>
      <div class="analysis-row">
        <button class="btn btn-ghost btn-sm" id="drop-weak">استبعاد المشاهد الضعيفة (أقل من 0.35)</button>
        <button class="btn btn-ghost btn-sm" id="keep-all">رجّع الكل</button>
      </div>
    </div>`;

  shots.innerHTML = a.shots.map((s, i) => `
    <div class="clip-row shot-row ${ignored.has(i) ? 'shot-off' : ''}" data-i="${i}">
      <div class="clip-index" style="border-color:${scoreColor(s.score)}">${(s.score * 100).toFixed(0)}</div>
      <div>
        <div class="clip-title">مشهد ${i + 1} <span class="muted">· ${s.start.toFixed(2)}s → ${s.end.toFixed(2)}s · ${s.duration.toFixed(2)}s</span></div>
        <div class="shot-bars">
          <span>حركة ${s.motion.toFixed(3)}</span>
          <span>حدّة ${s.sharpness.toFixed(0)}</span>
          <span>صوت ${s.audio.toFixed(3)}</span>
        </div>
        <div class="score-bar"><i style="width:${Math.round(s.score * 100)}%;background:${scoreColor(s.score)}"></i></div>
      </div>
      <div class="clip-actions">
        <button class="btn btn-ghost btn-sm" data-toggle="${i}" title="استخدم أو استبعد">${ignored.has(i) ? '↺' : '✓'}</button>
      </div>
    </div>`).join("");

  $$('#shot-list [data-toggle]').forEach((b) => b.addEventListener('click', () => {
    const i = Number(b.dataset.toggle);
    if (ignored.has(i)) ignored.delete(i); else ignored.add(i);
    renderScenes(app);
  }));
  $('#drop-weak')?.addEventListener('click', () => {
    a.shots.forEach((s, i) => { if (s.score < 0.35) ignored.add(i); });
    renderScenes(app);
    toast('تم استبعاد المشاهد الضعيفة');
  });
  $('#keep-all')?.addEventListener('click', () => { ignored.clear(); renderScenes(app); });

  renderShorts(app, a);
}

function renderShorts(app, analysis) {
  const box = $('#short-proposals');
  if (!box) return;
  if (!lastShorts.length) { box.innerHTML = ''; return; }
  box.innerHTML = lastShorts.map((s, i) => `
    <div class="clip-row">
      <div class="clip-index">${i + 1}</div>
      <div>
        <div class="clip-title">مقطع قصير ${i + 1} <span class="muted">· ${s.start.toFixed(1)}s → ${s.end.toFixed(1)}s · ${s.duration.toFixed(1)}s · تقييم ${s.avg.toFixed(2)}</span></div>
      </div>
      <div class="clip-actions">
        <button class="btn btn-ghost btn-sm" data-short="${i}">استخدم</button>
      </div>
    </div>`).join("");
  $$('#short-proposals [data-short]').forEach((b) => b.addEventListener('click', () => {
    const s = lastShorts[Number(b.dataset.short)];
    const shots = analysis.shots.filter((x) => x.start >= s.start - 0.01 && x.end <= s.end + 0.01);
    const clips = clipsFromShots(shots.length ? shots : [{ start: s.start, end: s.end }], app.project.analysis.assetId);
    app.project.clips = clips;
    app.time = 0;
    app.save();
    app.renderAll();
    app.drawCurrent();
    toast(`تم بناء مقطع ${s.duration.toFixed(0)} ثانية على التايملاين`);
  }));
}

function updateMontageNote() {
  const modeEl = $('#montage-mode');
  const note = $('#montage-mode-note');
  const customWrap = $('#custom-len-wrap');
  if (!modeEl) return;
  const mode = modeEl.value;
  if (customWrap) customWrap.hidden = mode !== 'custom';
  if (note) {
    note.textContent = mode === 'full'
      ? 'وضع المونتاج: الفيديو كامل — مفيش قص ولا تقصير'
      : mode === 'short'
        ? 'وضع المونتاج: مونتاج تلقائي لمقاطع قصيرة — التطبيق بيختار ويقص لحد حوالي 20 ثانية'
        : `وضع المونتاج: مدة مخصصة — ${Math.max(3, Number($('#montage-custom')?.value) || 30)} ثانية`;
  }
}

/* --------------------------------------------------------------- actions --- */
/* The same two steps the buttons run, callable from anywhere: the one-button
   flow calls them in order, the buttons call them one at a time. */

export async function runDetect(app, assetId) {
  const id = assetId || $('#scene-source')?.value;
  const asset = app.assets.find((a) => a.id === id) || videos(app)[0];
  if (!asset) { toast('استورد فيديو الأول', true); return null; }
  const btn = $('#detect-btn');
  if (btn) btn.disabled = true;
  ignored = new Set();
  lastShorts = [];
  const t0 = performance.now();
  try {
    setJob('تحليل محلي', 0.02, 'بنجمع الفريمات على جهازك…');
    const analysis = await analyzeAsset(asset, {
      onProgress: (p) => setJob('تحليل محلي', p, `تحليل ${Math.round(p * 100)}%`),
    });
    analysis.assetId = asset.id;
    analysis.assetName = asset.name;
    analysis.wallMs = Math.round(performance.now() - t0);
    app.project.analysis = analysis;
    app.save();
    renderScenes(app);
    app.refreshAiStatus?.();
    setJob('تحليل محلي', 1, `خلص: ${analysis.shots.length} مشهد في ${(analysis.wallMs / 1000).toFixed(1)} ثانية`);
    return analysis;
  } catch (e) {
    toast(`التحليل فشل: ${e.message || e}`, true);
    console.error(e);
    return null;
  } finally {
    if (btn) btn.disabled = false;
  }
}

export async function runAutoEdit(app) {
  const a = app.project.analysis;
  if (!a || !a.shots.length) { toast('اعمل اكتشاف المشاهد الأول', true); return 0; }
  const pool = a.shots.filter((s, i) => !ignored.has(i));
  if (!pool.length) { toast('كل المشاهد مستبعدة', true); return 0; }
  const btn = $('#autoedit-btn');
  if (btn) btn.disabled = true;
  try {
    // The user owns the length decision. Default: keep the whole video and
    // only re-cut inside it. A target length is an explicit choice.
    const modeEl = $('#montage-mode');
    const mode = modeEl ? modeEl.value : 'full';
    const allShots = pool.slice().sort((x, y) => x.start - y.start);
    const wholeDuration = allShots.reduce((s, x) => s + x.duration, 0);
    const customEl = $('#montage-custom');
    const custom = customEl ? Math.max(3, Number(customEl.value) || 30) : 30;
    const target = mode === 'full' ? null : mode === 'short' ? 20 : custom;
    let chosen;
    let shortened = false;
    if (!target || wholeDuration <= target + 0.5) {
      chosen = allShots;
    } else {
      chosen = bestShots({ shots: allShots }, target);
      shortened = true;
    }
    const covered = chosen.reduce((s, x) => s + x.duration, 0);
    const asset = app.assets.find((x) => x.id === a.assetId);
    // one long take is not a montage: cut it into segments on the audio
    if (chosen.length <= 1 && asset && a.duration > 6) {
      setJob('مونتاج تلقائي', 0.2, 'بنقطّع اللقطة الواحدة على أساس الصوت…');
      // the cut plan and the caption lines are decided together: existing
      // caption edges become preferred cut points, and any line a cut still
      // falls inside is split so the words break with the picture
      let segs = await buildAutoMontage(a, asset, { minSeg: 2, maxSeg: 3, captions: app.project.captions || [] });
      if (target) {
        const kept = [];
        let acc = 0;
        for (const s of segs) {
          if (acc >= target) break;
          const span = Math.min(s.outPoint - s.inPoint, target - acc);
          if (span < 0.6) break;
          kept.push({ ...s, outPoint: +(s.inPoint + span).toFixed(2) });
          acc += span;
        }
        if (kept.length) segs = kept;
      }
      app.project.clips = segs;
      const split1 = splitCaptionsAtCuts(app.project);
      setJob('مونتاج تلقائي', 1, `مونتاج من ${app.project.clips.length} مقطع (لقطة واحدة اتقطعت على الصوت)`);
      toast(`مونتاج تلقائي: ${app.project.clips.length} مقطع من لقطة واحدة — كل مقطع بلون مختلف${split1 ? ` · ${split1} سطر كابشن اتقسم على القطع` : ''}`);
    } else {
      app.project.clips = clipsFromShots(chosen, a.assetId);
      const split2 = splitCaptionsAtCuts(app.project);
      if (split2) toast(`${split2} سطر كابشن اتقسم على القطعة — الكلام والقطع على نفس الإيقاع`);
      if (shortened) {
        toast(`مونتاج من ${chosen.length} مشهد — ${covered.toFixed(0)}s من ${wholeDuration.toFixed(0)}s (طلبت ${target}s)`);
      } else {
        toast(`مونتاج من ${chosen.length} مشهد — الفيديو كله (${covered.toFixed(0)} ثانية)`);
      }
    }
    app.time = 0;
    app.save();
    app.renderAll();
    app.drawCurrent();
    return app.project.clips.length;
  } catch (e) {
    console.error(e);
    toast('المونتاج التلقائي فشل: ' + (e.message || e), true);
    return 0;
  } finally {
    if (btn) btn.disabled = false;
  }
}

export function wireScenes(app) {
  $('#montage-mode')?.addEventListener('change', updateMontageNote);
  $('#montage-custom')?.addEventListener('input', updateMontageNote);
  updateMontageNote();
  $('#detect-btn')?.addEventListener('click', () => runDetect(app));
  $('#autoedit-btn')?.addEventListener('click', () => runAutoEdit(app));
  $('#shorts-btn')?.addEventListener('click', () => {
    const a = app.project.analysis;
    if (!a || !a.shots.length) { toast('اعمل اكتشاف المشاهد الأول', true); return; }
    lastShorts = buildShorts(a, { min: 15, max: 30 });
    renderScenes(app);
    toast(lastShorts.length ? `${lastShorts.length} مقاطع قصيرة مقترحة` : 'مفيش مقاطع 15-30 ثانية في الفيديو ده', !lastShorts.length);
  });
}
