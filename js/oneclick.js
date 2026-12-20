/* PURPLE STUDIO AUTO - the one button.
   He asked for one thing: upload a video, press one button, get a finished MP4.
   This module chains what already exists - analysis, auto-edit, grading,
   captions, export - so the advanced controls stay where they are for when he
   wants them, and nothing is removed.

   Two rules this file keeps:
   - the original duration is kept by default (the montage mode is forced to
     "full" here, whatever the advanced panel says);
   - the captions this produces are wrong about half the words on his dialect,
     so the button says so before it runs and the result says so after. */

import { toast, setJob } from './core.js';
import { runDetect, runAutoEdit } from './scenes.js';
import { transcribeProject, MODEL_MB } from './transcribe.js';

const $ = (s, r = document) => r.querySelector(s);

let running = false;
if (typeof window !== 'undefined') window.__oneclickDebug = () => ({ running });

/** A transcription segment can be a whole sentence. Split it into caption-sized
    lines (6 words) keeping each word's own time, so the text reads like captions
    instead of a wall, and the highlight still follows the voice. */
function chunkCaptionLines(lines, per = 6) {
  const out = [];
  for (const line of lines) {
    const words = line.words && line.words.length
      ? line.words
      : (line.text || '').split(/\s+/).filter(Boolean).map((w, i, arr) => {
          const span = Math.max(0.2, (line.end || 0) - (line.start || 0));
          const step = span / Math.max(1, arr.length);
          return { w, start: +(line.start + i * step).toFixed(2), end: +(line.start + (i + 1) * step).toFixed(2) };
        });
    if (words.length <= per) { out.push(line); continue; }
    for (let i = 0; i < words.length; i += per) {
      const part = words.slice(i, i + per);
      if (!part.length) continue;
      out.push({
        id: `cap_${Math.random().toString(36).slice(2, 9)}`,
        start: +part[0].start.toFixed(2),
        end: +part[part.length - 1].end.toFixed(2),
        text: part.map((w) => w.w).join(' '),
        words: part,
      });
    }
  }
  return out;
}

export function refreshOneClick(app) {
  const btn = $('#oneclick-btn');
  if (!btn) return;
  const hasVideo = app.assets.some((a) => a.kind === 'video');
  btn.disabled = running || !hasVideo;
  const note = $('#oneclick-note');
  if (note && !running) {
    note.textContent = hasVideo
      ? 'الزرار ده بيعمل كل حاجة: تحليل، مونتاج، ألوان، كابشن، وتصدير — والمدة الأصلية زي ما هي.'
      : 'ارفع فيديو الأول، وبعدها الزرار ده يعمل الفيديو كامل لوحده.';
  }
}

export function wireOneClick(app) {
  const btn = $('#oneclick-btn');
  if (!btn) return;
  btn.addEventListener('click', () => runOneClick(app));
  $('#oneclick-advanced')?.addEventListener('click', () => {
    document.querySelector('.tab[data-tab="scenes"]')?.click();
    toast('الإعدادات المتقدمة — كل حاجة زي ما هي');
  });
  refreshOneClick(app);
}

/** The whole chain. Returns true when a file was produced. */
export async function runOneClick(app) {
  if (running) return false;
  const video = app.assets.find((a) => a.kind === 'video');
  if (!video) { toast('ارفع فيديو الأول', true); return false; }

  running = true;
  refreshOneClick(app);
  const btn = $('#oneclick-btn');
  const label = btn ? btn.textContent : '';
  if (btn) btn.textContent = 'بيشتغل…';
  try {
    // keep the whole video: the one button must never shorten anything
    const modeEl = $('#montage-mode');
    if (modeEl) modeEl.value = 'full';
    $('#montage-mode')?.dispatchEvent(new Event('change'));

    setJob('فيديو كامل', 0.02, '١/٤ تحليل الفيديو…');
    const analysis = await runDetect(app, video.id);
    if (!analysis) throw new Error('التحليل فشل');

    setJob('فيديو كامل', 0.16, '٢/٤ اختيار المشاهد والمونتاج والألوان…');
    const clips = await runAutoEdit(app);
    if (!clips) throw new Error('المونتاج فشل');

    // He asked for the original duration to be preserved, and he also wants the
    // result to read as an edit. So the one-button path uses a hold blend: the
    // outgoing frame is held and faded out over the head of the next shot, which
    // costs no timeline length. Nothing is trimmed, and out still equals in.
    const holds = [0.26, 0.20, 0.26, 0.20];
    app.project.clips.forEach((c, i) => {
      c.transition = 'none';
      c.transitionDuration = 0;
      c.holdIn = i === 0 ? 0 : holds[i % holds.length];
      // make the grade read: stronger vignette, real grain, a leak on every
      // other shot, alternating so no two neighbours look alike
      c.fx = {
        vignette: i % 2 ? 0.30 : 0.52,
        grain: 0.18,
        leak: i % 3 === 1 ? 0.75 : 0,
      };
    });
    app.save();

    // captions: the model is a one-time 77 MB download and the user is asked
    // first, exactly as the experimental panel does. Declining is allowed and
    // the rest of the chain still finishes.
    let captions = app.project.captions.length;
    if (!captions) {
      const ok = window.confirm(
        `الكابشن التلقائي محتاج ينزّل موديل ${MODEL_MB} ميجا مرة واحدة على جهازك (وبعدها بيشتغل من الكاش بدون نت).\n\n`
        + 'والدقة على العربي العامي ضعيفة: حوالي ٤ كلمات صح من كل ١٠ — النسخة دي مسودة.\n\n'
        + 'تنزّله ونكمل؟ (لو قلت لأ، الفيديو هيتعمل من غير كابشن)',
      );
      if (ok) {
        setJob('فيديو كامل', 0.22, '٣/٤ نسخ الكلام…');
        try {
          const lines = await transcribeProject(app, ({ phase, progress, note, done, total }) => {
            if (phase === 'download') setJob('فيديو كامل', 0.22 + (progress || 0) * 0.18, note || 'تنزيل الموديل…');
            else setJob('فيديو كامل', 0.4 + 0.2 * ((done || 0) / Math.max(1, total)), note || 'بننسخ…');
          });
          app.project.captions = chunkCaptionLines(lines, 6);
          app.project.captionsDraft = true;
          // his footage carries its own burned-in caption; the designed band
          // covers it so the video does not show two captions at once
          // sit the band over the bottom strip, where his footage carries its
          // own burned-in caption, so only one caption is ever on screen
          app.project.captionStyle = {
            ...(app.project.captionStyle || {}),
            band: true,
            bandH: 0.24,      // tall enough to swallow his burned-in caption
            y: 0.895,
            mode: 'highlight', // whole line visible, the spoken word in gold
            anim: 'pop',
            size: 1.0,
          };
          captions = lines.length;
          app.save();
          app.renderAll();
          app.drawCurrent();
        } catch (e) {
          toast('النسخ التلقائي فشل — الفيديو هيتعمل من غير كابشن', true);
        }
      } else {
        toast('ماشي — الفيديو هيتعمل من غير كابشن');
      }
    }

    setJob('فيديو كامل', 0.62, '٤/٤ تصدير…');
    await app.exportNow();

    const bytes = window.__lastExport?.blob?.size;
    const size = bytes ? ` · ${(bytes / 1e6).toFixed(2)}MB` : '';
    setJob('فيديو كامل', 1, `خلص — الفيديو جاهز${size}${captions ? ' · الكابشن مسودة تراجعها' : ''}`);
    toast('الفيديو جاهز — زرار التنزيل تحت');
    $('#dl-main')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    return true;
  } catch (e) {
    console.error(e);
    setJob('فيديو كامل', 0, 'فشل: ' + (e.message || e));
    toast('الصناعة فشلت: ' + (e.message || e), true);
    return false;
  } finally {
    running = false;
    if (btn) btn.textContent = label || 'اعمل الفيديو';
    refreshOneClick(app);
  }
}
