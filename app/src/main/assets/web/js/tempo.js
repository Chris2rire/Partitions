// Analyse rythmique : enveloppe d'attaques, tempo, suivi des temps (Ellis 2007), premier temps de mesure.
import { spectrogramme } from "./dsp.js";

export const HOP = 512;

/** Enveloppe de force d'attaque (flux spectral log sur bandes logarithmiques) d'un signal mono. */
export function enveloppeAttaques(x, sr, fmin = 30, fmax = 8000, nBandes = 48) {
  const { mag, nfr, nb } = spectrogramme(x, 2048, HOP);
  const bornes = [];
  for (let k = 0; k <= nBandes; k++) {
    const f = fmin * Math.pow(fmax / fmin, k / nBandes);
    bornes.push(Math.min(nb - 1, Math.max(1, Math.round((f * 2048) / sr))));
  }
  const env = new Float32Array(nfr);
  const prev = new Float32Array(nBandes);
  for (let t = 0; t < nfr; t++) {
    let s = 0, nbB = 0;
    for (let k = 0; k < nBandes; k++) {
      const b0 = bornes[k], b1 = Math.max(bornes[k + 1], b0 + 1);
      let e = 0;
      for (let f = b0; f < b1; f++) e += mag[t * nb + f];
      const v = Math.log1p(100 * (e / (b1 - b0)));
      const d = v - prev[k];
      if (t > 0 && d > 0) s += d;
      prev[k] = v; nbB++;
    }
    env[t] = s / nbB;
  }
  return env;
}

function ecartType(a) {
  let m = 0; for (const v of a) m += v; m /= a.length || 1;
  let s = 0; for (const v of a) s += (v - m) * (v - m);
  return Math.sqrt(s / Math.max(1, a.length - 1));
}

/** Estimation du tempo (BPM) par autocorrélation pondérée (a priori log-normal autour de 120). */
export function estimerTempo(env, sr, centre = 120) {
  const fps = sr / HOP;
  const maxLag = Math.min(env.length - 1, Math.round(fps * 60 / 40));
  const minLag = Math.max(1, Math.round(fps * 60 / 240));
  let meilleur = 0, lagBest = Math.round(fps * 60 / centre);
  const n = env.length;
  let m = 0; for (const v of env) m += v; m /= n;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += (env[i] - m) * (env[i + lag] - m);
    s /= n - lag;
    const bpm = (60 * fps) / lag;
    const w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / centre), 2));
    if (s * w > meilleur) { meilleur = s * w; lagBest = lag; }
  }
  return (60 * fps) / lagBest;
}

/** Suivi des temps par programmation dynamique. Retourne les instants (s) des temps. */
export function suivreTemps(env, sr, bpm, serrage = 100) {
  const fps = sr / HOP;
  const n = env.length;
  if (n < 4) return [];
  const sd = ecartType(env) || 1;
  const onset = env.map((v) => v / sd);
  const period = (fps * 60) / bpm;
  // score local : convolution par une gaussienne de largeur ~ période/32
  const half = Math.round(period);
  const win = [];
  for (let k = -half; k <= half; k++) win.push(Math.exp(-0.5 * Math.pow((k * 32) / period, 2)));
  const local = new Float32Array(n);
  for (let t = 0; t < n; t++) {
    let s = 0;
    for (let k = -half; k <= half; k++) { const j = t + k; if (j >= 0 && j < n) s += onset[j] * win[k + half]; }
    local[t] = s;
  }
  const cum = new Float32Array(n), back = new Int32Array(n).fill(-1);
  const wmin = Math.round(-2 * period), wmax = -Math.round(period / 2);
  let premier = true;
  let lmax = 0; for (const v of local) if (v > lmax) lmax = v;
  const seuil = 0.01 * lmax;
  for (let t = 0; t < n; t++) {
    let best = -Infinity, arg = -1;
    for (let w = wmin; w <= wmax; w++) {
      const j = t + w;
      if (j < 0) continue;
      const sc = cum[j] - serrage * Math.pow(Math.log(-w / period), 2);
      if (sc > best) { best = sc; arg = j; }
    }
    cum[t] = local[t] + (arg >= 0 && !premier ? best : 0);
    if (premier && local[t] < seuil) back[t] = -1; else { back[t] = premier ? -1 : arg; premier = false; }
  }
  // dernier temps : maximum local de cum supérieur à la moitié de la médiane des maxima
  const maxima = [];
  for (let t = 1; t < n - 1; t++) if (cum[t] > cum[t - 1] && cum[t] >= cum[t + 1]) maxima.push(cum[t]);
  maxima.sort((a, b) => a - b);
  const med = maxima.length ? maxima[Math.floor(maxima.length / 2)] : 0;
  let fin = n - 1;
  for (let t = n - 2; t > 0; t--) if (cum[t] > cum[t - 1] && cum[t] >= cum[t + 1] && cum[t] >= 0.5 * med) { fin = t; break; }
  const beats = [];
  for (let t = fin; t >= 0; t = back[t]) { beats.push(t); if (back[t] < 0) break; }
  beats.reverse();
  // retire les temps faibles en début / fin (silence)
  const loc = beats.map((b) => local[b]);
  const rms = Math.sqrt(loc.reduce((a, v) => a + v * v, 0) / Math.max(1, loc.length));
  let a = 0, z = beats.length;
  while (a < z && loc[a] < 0.5 * rms) a++;
  while (z > a && loc[z - 1] < 0.5 * rms) z--;
  return beats.slice(a, z).map((f) => f / fps);
}

/**
 * Construit la conversion temps (s) -> position en temps (beats).
 * Si les temps détectés sont irréguliers / trop peu nombreux, utilise un tempo fixe.
 */
export function grilleTemps(beats, bpm) {
  if (beats.length < 4) {
    const p = 60 / bpm, t0 = beats[0] || 0;
    return { versTemps: (t) => (t - t0) / p, bpm, beats };
  }
  const per = [];
  for (let i = 1; i < beats.length; i++) per.push(beats[i] - beats[i - 1]);
  const sorted = [...per].sort((a, b) => a - b);
  const pMed = sorted[Math.floor(sorted.length / 2)];
  const pDeb = beats[Math.min(4, beats.length - 1)] - beats[0];
  const pFin = beats[beats.length - 1] - beats[Math.max(0, beats.length - 5)];
  const nd = Math.min(4, beats.length - 1), nf = Math.min(4, beats.length - 1);
  const p0 = pDeb / nd || pMed, p1 = pFin / nf || pMed;
  const versTemps = (t) => {
    if (t <= beats[0]) return (t - beats[0]) / p0;
    const last = beats.length - 1;
    if (t >= beats[last]) return last + (t - beats[last]) / p1;
    let lo = 0, hi = last;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (beats[mid] <= t) lo = mid; else hi = mid; }
    return lo + (t - beats[lo]) / (beats[hi] - beats[lo]);
  };
  return { versTemps, bpm: 60 / pMed, beats };
}

/** Choisit le décalage (0..nb-1) du premier temps fort d'après l'énergie grave sur les temps. */
export function phaseMesure(beats, envGrave, sr, nb) {
  if (nb <= 1 || beats.length < nb * 2) return 0;
  const fps = sr / HOP;
  const sc = new Float64Array(nb);
  beats.forEach((b, i) => {
    const f = Math.round(b * fps);
    let v = 0;
    for (let k = -2; k <= 2; k++) if (envGrave[f + k] > v) v = envGrave[f + k];
    sc[i % nb] += v;
  });
  let best = 0;
  for (let k = 1; k < nb; k++) if (sc[k] > sc[best] * 1.05) best = k;
  return best;
}
