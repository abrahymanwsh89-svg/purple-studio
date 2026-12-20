/* Arabic fonts bundled with the app (woff2, loaded once, used by the canvas).
   Loading them through FontFace is what makes canvas fillText shape Arabic
   correctly and identically in the preview and in the export. */
const FACES = [
  { family: 'Noto Kufi Arabic', url: 'vendor/fonts/NotoKufiArabic-Bold.woff2', weight: '700' },
  { family: 'Noto Naskh Arabic', url: 'vendor/fonts/NotoNaskhArabic-Bold.woff2', weight: '700' },
];

let loading = null;

export function ensureFonts() {
  if (loading) return loading;
  loading = (async () => {
    const results = [];
    for (const f of FACES) {
      try {
        const face = new FontFace(f.family, `url(${new URL('../' + f.url, import.meta.url).href})`, { weight: f.weight });
        await face.load();
        document.fonts.add(face);
        results.push({ family: f.family, ok: true });
      } catch (e) {
        results.push({ family: f.family, ok: false, error: String(e) });
      }
    }
    try { await document.fonts.ready; } catch (e) { /* ignore */ }
    return results;
  })();
  return loading;
}

export function fontStack(which) {
  return which === 'naskh'
    ? '"Noto Naskh Arabic", "Noto Kufi Arabic", system-ui, sans-serif'
    : '"Noto Kufi Arabic", "Noto Naskh Arabic", system-ui, sans-serif';
}
