// Séparation de sources avec Demucs (htdemucs_6s exporté en ONNX).
// Le STFT/iSTFT est fait ici (dsp.js), le cœur du réseau par onnxruntime-web.
import { specDemucs, ispecDemucs, Decimateur2 } from "./dsp.js";

/**
 * @param ort       module onnxruntime-web
 * @param session   InferenceSession du modèle Demucs
 * @param meta      {sources, samplerate, segment, frames}
 * @param gauche, droite  Float32Array à 44,1 kHz
 * @param progres   fonction (fraction 0..1)
 * @param annule    fonction () => bool
 * @returns {nom: Float32Array mono 22,05 kHz} pour chaque source
 */
export async function separer(ort, session, meta, gauche, droite, progres, annule) {
  const L = meta.segment, S = meta.sources.length, le = meta.frames;
  const N = gauche.length;

  // Normalisation globale (comme demucs.separate)
  let m = 0;
  for (let i = 0; i < N; i++) m += (gauche[i] + droite[i]) / 2;
  m /= N;
  let v = 0;
  for (let i = 0; i < N; i++) { const d = (gauche[i] + droite[i]) / 2 - m; v += d * d; }
  const sd = Math.sqrt(v / Math.max(1, N - 1)) || 1;

  const stride = Math.floor(0.75 * L);
  const poids = new Float32Array(L);
  const h = Math.floor(L / 2);
  for (let i = 0; i < h; i++) poids[i] = i + 1;
  for (let i = h; i < L; i++) poids[i] = L - i;
  let pmax = 0; for (let i = 0; i < L; i++) pmax = Math.max(pmax, poids[i]);
  for (let i = 0; i < L; i++) poids[i] /= pmax;

  const offsets = [];
  for (let o = 0; o < N; o += stride) offsets.push(o);

  const acc = Array.from({ length: S }, () => new Float32Array(L));
  const somme = new Float32Array(L);
  const dec = Array.from({ length: S }, () => new Decimateur2());
  let base = 0; // position (échantillons) du début des accumulateurs

  const finaliser = (n) => {
    // finalise les n premiers échantillons des accumulateurs puis décale
    for (let s = 0; s < S; s++) {
      const bloc = new Float32Array(n);
      const a = acc[s];
      for (let i = 0; i < n; i++) bloc[i] = (somme[i] > 0 ? a[i] / somme[i] : 0) * sd + m;
      dec[s].pousser(bloc);
      a.copyWithin(0, n); a.fill(0, L - n);
    }
    somme.copyWithin(0, n); somme.fill(0, L - n);
    base += n;
  };

  const mixIn = new Float32Array(2 * L);
  for (let k = 0; k < offsets.length; k++) {
    if (annule && annule()) throw new Error("annulé");
    const o = offsets[k];
    if (o > base) finaliser(o - base);
    const lenChunk = Math.min(L, N - o);
    const delta = L - lenChunk;
    const debut = o - Math.floor(delta / 2);
    for (let i = 0; i < L; i++) {
      const j = debut + i;
      const ok = j >= 0 && j < N;
      mixIn[i] = ok ? (gauche[j] - m) / sd : 0;
      mixIn[L + i] = ok ? (droite[j] - m) / sd : 0;
    }
    const mag = specDemucs([mixIn.subarray(0, L), mixIn.subarray(L)], L);
    const res = await session.run({
      mag: new ort.Tensor("float32", mag, [1, 4, 2048, le]),
      mix: new ort.Tensor("float32", mixIn, [1, 2, L]),
    });
    const spec = res.spec.data, wave = res.wave.data;
    const t0 = Math.floor(delta / 2);
    for (let s = 0; s < S; s++) {
      const [g, d] = ispecDemucs(spec, s * 4 * 2048 * le, le, L);
      const wg = s * 2 * L, wd = wg + L;
      const a = acc[s];
      for (let i = 0; i < lenChunk; i++) {
        const j = t0 + i;
        const val = ((g[j] + wave[wg + j]) + (d[j] + wave[wd + j])) / 2;
        a[i] += val * poids[i];
      }
    }
    for (let i = 0; i < lenChunk; i++) somme[i] += poids[i];
    if (res.spec.dispose) { res.spec.dispose(); res.wave.dispose(); }
    if (progres) progres((k + 1) / offsets.length);
    await new Promise((r) => setTimeout(r, 0));
  }
  finaliser(N - base);
  const sortie = {};
  const n22 = Math.floor(N / 2);
  for (let s = 0; s < S; s++) {
    dec[s].pousser(new Float32Array(256));
    sortie[meta.sources[s]] = dec[s].resultat(n22);
  }
  return sortie;
}
