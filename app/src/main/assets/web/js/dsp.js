// Outils de traitement du signal (FFT, STFT de Demucs, rééchantillonnage).
// Module ES pur : utilisable dans le worker, dans la page ou sous Node pour les tests.

export class FFT {
  constructor(n) {
    this.n = n;
    this.lg = Math.round(Math.log2(n));
    if (1 << this.lg !== n) throw new Error("FFT : taille non puissance de 2");
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < this.lg; b++) r |= ((i >> b) & 1) << (this.lg - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
  }
  // Transformée en place. inverse=true : exp(+i...) sans normalisation.
  run(re, im, inverse = false) {
    const n = this.n, rev = this.rev;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sgn = inverse ? 1 : -1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const wr = this.cos[k * step], wi = sgn * this.sin[k * step];
          const a = start + k, b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
  }
}

export function hann(n) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

// Indice "reflect" (sans répétition du bord), comme numpy/torch.
function refl(i, L) {
  if (L === 1) return 0;
  const p = 2 * (L - 1);
  i = ((i % p) + p) % p;
  return i < L ? i : p - i;
}

const NFFT = 4096, HOP = 1024;
let _fft4096 = null, _hann4096 = null;
function fft4096() {
  if (!_fft4096) { _fft4096 = new FFT(NFFT); _hann4096 = hann(NFFT); }
  return _fft4096;
}

/**
 * STFT de Demucs (_spec + _magnitude en mode cac).
 * chans : [Float32Array gauche, Float32Array droite] de longueur L.
 * Retourne Float32Array (4, 2048, le) : [g.re, g.im, d.re, d.im].
 */
export function specDemucs(chans, L) {
  const fft = fft4096(), w = _hann4096;
  const le = Math.ceil(L / HOP);
  const pad = (HOP / 2) * 3;
  const Lp = L + pad + pad + le * HOP - L; // après pad1d
  const out = new Float32Array(4 * 2048 * le);
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT);
  const norm = 1 / Math.sqrt(NFFT);
  for (let c = 0; c < 2; c++) {
    const x = chans[c];
    // signal "virtuel" : pad1d reflect, puis center=True reflect (NFFT/2)
    const get = (j) => {
      // j : indice dans le signal paddé par center (longueur Lp + NFFT)
      const k = refl(j - NFFT / 2, Lp); // indice dans signal pad1d
      return x[refl(k - pad, L)];
    };
    for (let t = 0; t < le; t++) {
      const fr = t + 2; // on garde les trames 2..2+le
      const base = fr * HOP;
      for (let i = 0; i < NFFT; i++) { re[i] = get(base + i) * w[i]; im[i] = 0; }
      fft.run(re, im, false);
      const oRe = (c * 2) * 2048 * le, oIm = (c * 2 + 1) * 2048 * le;
      for (let f = 0; f < 2048; f++) {
        out[oRe + f * le + t] = re[f] * norm;
        out[oIm + f * le + t] = im[f] * norm;
      }
    }
  }
  return out;
}

/**
 * iSTFT de Demucs (_mask cac + _ispec) pour une source.
 * spec : Float32Array contenant (4, 2048, le) à partir de l'offset `off`.
 * Retourne [Float32Array g, Float32Array d] de longueur `length`.
 */
export function ispecDemucs(spec, off, le, length) {
  const fft = fft4096(), w = _hann4096;
  const pad = (HOP / 2) * 3;
  const leOut = HOP * Math.ceil(length / HOP) + 2 * pad;
  const nfr = le + 4; // pad (2,2) en temps
  const tot = NFFT + HOP * (nfr - 1);
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT);
  const sq = Math.sqrt(NFFT);
  const env = new Float64Array(tot);
  for (let i = 0; i < nfr; i++) for (let k = 0; k < NFFT; k++) env[i * HOP + k] += w[k] * w[k];
  const res = [];
  for (let c = 0; c < 2; c++) {
    const acc = new Float64Array(tot);
    const oRe = off + (c * 2) * 2048 * le, oIm = off + (c * 2 + 1) * 2048 * le;
    for (let i = 0; i < nfr; i++) {
      const t = i - 2;
      if (t < 0 || t >= le) continue; // trames nulles (padding) : contribution nulle
      // spectre hermitien complet : bins 0..2047 donnés, bin 2048 = 0
      for (let f = 0; f < 2048; f++) { re[f] = spec[oRe + f * le + t]; im[f] = spec[oIm + f * le + t]; }
      re[2048] = 0; im[2048] = 0;
      for (let f = 1; f < 2048; f++) { re[NFFT - f] = re[f]; im[NFFT - f] = -im[f]; }
      im[0] = 0;
      fft.run(re, im, true);
      // irfft numpy = (1/N) * somme ; puis * sqrt(N) (normalized)
      const s = sq / NFFT;
      const b = i * HOP;
      for (let k = 0; k < NFFT; k++) acc[b + k] += re[k] * s * w[k];
    }
    const o = new Float32Array(length);
    const st = NFFT / 2 + pad;
    for (let k = 0; k < length; k++) {
      const j = st + k;
      o[k] = env[j] > 1e-11 ? acc[j] / env[j] : 0;
    }
    res.push(o);
  }
  return res;
}

// ---------- Rééchantillonnage ----------

// Filtre passe-bas (sinc fenêtrée) pour décimation par 2 (44,1 kHz -> 22,05 kHz).
function noyauDecim(taps = 129, fc = 0.23) {
  const h = new Float64Array(taps), m = (taps - 1) / 2;
  let s = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - m;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    const win = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1));
    h[i] = sinc * win; s += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= s;
  return h;
}

/** Décimateur ×2 par flux (garde l'état entre les blocs). */
export class Decimateur2 {
  constructor() {
    this.h = noyauDecim();
    this.T = this.h.length;
    this.hist = new Float64Array(this.T - 1); // derniers échantillons
    this.compte = 0; // nombre d'échantillons d'entrée déjà reçus
    this.sorties = [];
    this.total = 0;
  }
  pousser(bloc) {
    const T = this.T, h = this.h;
    const buf = new Float64Array(T - 1 + bloc.length);
    buf.set(this.hist, 0); buf.set(bloc, T - 1);
    const i0 = this.compte % 2 === 0 ? 0 : 1;
    const out = new Float32Array(Math.ceil((bloc.length - i0) / 2));
    let o = 0;
    for (let i = i0; i < bloc.length; i += 2) {
      let s = 0;
      for (let k = 0; k < T; k++) s += h[k] * buf[i + k];
      out[o++] = s;
    }
    this.compte += bloc.length;
    this.hist = buf.slice(buf.length - (T - 1));
    const res = out.subarray(0, o);
    this.sorties.push(res); this.total += o;
    return res;
  }
  // Compense le retard du filtre et renvoie le signal complet de longueur n.
  resultat(n) {
    const tout = new Float32Array(this.total);
    let p = 0;
    for (const s of this.sorties) { tout.set(s, p); p += s.length; }
    const d = (this.T - 1) / 4; // retard en échantillons de sortie
    const r = new Float32Array(n);
    r.set(tout.subarray(d, d + n));
    return r;
  }
}

/** Rééchantillonnage simple (interpolation sinc fenêtrée) d'un signal mono. */
export function reechantillonner(x, srIn, srOut) {
  if (srIn === srOut) return Float32Array.from(x);
  if (srIn === 2 * srOut) {
    const d = new Decimateur2();
    d.pousser(x); d.pousser(new Float32Array(64));
    return d.resultat(Math.floor(x.length / 2));
  }
  const ratio = srOut / srIn;
  const n = Math.floor(x.length * ratio);
  const out = new Float32Array(n);
  const fc = Math.min(1, ratio) * 0.95, Z = 16;
  for (let i = 0; i < n; i++) {
    const t = i / ratio, c = Math.floor(t);
    let s = 0, ws = 0;
    for (let k = c - Z + 1; k <= c + Z; k++) {
      if (k < 0 || k >= x.length) continue;
      const u = t - k;
      const sinc = u === 0 ? 1 : Math.sin(Math.PI * fc * u) / (Math.PI * fc * u);
      const win = 0.5 + 0.5 * Math.cos((Math.PI * u) / Z);
      const wv = sinc * win;
      s += x[k] * wv; ws += wv;
    }
    out[i] = ws ? s / ws : 0;
  }
  return out;
}

/** Spectrogramme de magnitude (pour l'analyse rythmique). Retourne {mag: Float32Array[nfr][nbins], nfr, nbins}. */
export function spectrogramme(x, nfft = 2048, hop = 512) {
  const fft = new FFT(nfft), w = hann(nfft);
  const nfr = 1 + Math.floor(x.length / hop);
  const nb = nfft / 2 + 1;
  const mag = new Float32Array(nfr * nb);
  const re = new Float64Array(nfft), im = new Float64Array(nfft);
  for (let t = 0; t < nfr; t++) {
    const b = t * hop - nfft / 2;
    for (let i = 0; i < nfft; i++) {
      const j = b + i;
      re[i] = j >= 0 && j < x.length ? x[j] * w[i] : 0; im[i] = 0;
    }
    fft.run(re, im, false);
    for (let f = 0; f < nb; f++) mag[t * nb + f] = Math.hypot(re[f], im[f]);
  }
  return { mag, nfr, nb };
}
