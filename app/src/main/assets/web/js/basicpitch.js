// Transcription audio -> notes avec le modèle Basic Pitch (Spotify, licence Apache 2.0).
// Portage JavaScript de basic_pitch/inference.py et note_creation.py.

const FFT_HOP = 256;
const SR = 22050;
const AUDIO_N_SAMPLES = SR * 2 - FFT_HOP; // 43844
const ANNOT_N_FRAMES = Math.floor(SR / FFT_HOP) * 2; // 172
const ANNOTATIONS_FPS = Math.floor(SR / FFT_HOP); // 86
const N_OVERLAP_FRAMES = 30;
const OVERLAP_LEN = N_OVERLAP_FRAMES * FFT_HOP;
const HOP_SIZE = AUDIO_N_SAMPLES - OVERLAP_LEN;
const MIDI_OFFSET = 21;
const NP = 88;

/**
 * Exécute le modèle sur un signal mono à 22 050 Hz.
 * Retourne {note: Float32Array(n*88), onset: Float32Array(n*88), n}
 */
export async function inference(ort, session, audio, progres, annule) {
  const orig = audio.length;
  const padded = new Float32Array(OVERLAP_LEN / 2 + orig);
  padded.set(audio, OVERLAP_LEN / 2);
  const starts = [];
  for (let i = 0; i < padded.length; i += HOP_SIZE) starts.push(i);
  const nOl = N_OVERLAP_FRAMES / 2;
  const perWin = ANNOT_N_FRAMES - 2 * nOl;
  const nTot = Math.floor(orig * (ANNOTATIONS_FPS / SR));
  const note = new Float32Array(Math.max(nTot, 0) * NP);
  const onset = new Float32Array(Math.max(nTot, 0) * NP);
  const inName = session.inputNames[0];
  const LOT = 4;
  for (let w0 = 0; w0 < starts.length; w0 += LOT) {
    if (annule && annule()) throw new Error("annulé");
    const nb = Math.min(LOT, starts.length - w0);
    const x = new Float32Array(nb * AUDIO_N_SAMPLES);
    for (let b = 0; b < nb; b++) {
      const s = starts[w0 + b];
      x.set(padded.subarray(s, Math.min(s + AUDIO_N_SAMPLES, padded.length)), b * AUDIO_N_SAMPLES);
    }
    const res = await session.run({ [inName]: new ort.Tensor("float32", x, [nb, AUDIO_N_SAMPLES, 1]) });
    const nt = res["StatefulPartitionedCall:1"].data; // note
    const on = res["StatefulPartitionedCall:2"].data; // onset
    for (let b = 0; b < nb; b++) {
      const w = w0 + b;
      for (let f = 0; f < perWin; f++) {
        const dst = w * perWin + f;
        if (dst >= nTot) break;
        const src = (b * ANNOT_N_FRAMES + f + nOl) * NP;
        note.set(nt.subarray(src, src + NP), dst * NP);
        onset.set(on.subarray(src, src + NP), dst * NP);
      }
    }
    if (progres) progres(Math.min(1, (w0 + nb) / starts.length));
    await new Promise((r) => setTimeout(r, 0));
  }
  return { note, onset, n: nTot };
}

function hzToMidi(f) { return 12 * (Math.log2(f) - Math.log2(440)) + 69; }

function framesToTime(f) {
  const off = (FFT_HOP / SR) * (ANNOT_N_FRAMES - AUDIO_N_SAMPLES / FFT_HOP) + 0.0018;
  return (f * FFT_HOP) / SR - off * Math.floor(f / ANNOT_N_FRAMES);
}

/**
 * Décodage polyphonique (output_to_notes_polyphonic + melodia trick).
 * opts : {seuilAttaque=0.5, seuilTrame=0.3, dureeMinMs=127.7, fmin, fmax, melodia=true}
 * Retourne [{debut, fin, hauteur, amplitude}] (secondes, MIDI)
 */
export function versNotes(sortie, opts = {}) {
  const onsetT = opts.seuilAttaque ?? 0.5;
  const frameT = opts.seuilTrame ?? 0.3;
  const minLen = Math.round(((opts.dureeMinMs ?? 127.7) / 1000) * (SR / FFT_HOP));
  const energyTol = 11;
  const n = sortie.n;
  const frames = Float32Array.from(sortie.note);
  let onsets = Float32Array.from(sortie.onset);
  if (n < 3) return [];
  // contraintes de fréquence
  const zero = (lo, hi) => {
    for (let t = 0; t < n; t++) for (let p = lo; p < hi; p++) { frames[t * NP + p] = 0; onsets[t * NP + p] = 0; }
  };
  if (opts.fmax) zero(Math.max(0, Math.round(hzToMidi(opts.fmax) - MIDI_OFFSET)), NP);
  if (opts.fmin) zero(0, Math.min(NP, Math.round(hzToMidi(opts.fmin) - MIDI_OFFSET)));

  // attaques déduites des variations d'énergie (get_infered_onsets, n_diff=2)
  {
    const diff = new Float32Array(n * NP);
    let maxDiff = 0, maxOn = 0;
    for (let i = 0; i < n * NP; i++) maxOn = Math.max(maxOn, onsets[i]);
    for (let t = 0; t < n; t++) for (let p = 0; p < NP; p++) {
      let mn = Infinity;
      for (let k = 1; k <= 2; k++) {
        const prev = t - k >= 0 ? frames[(t - k) * NP + p] : 0;
        mn = Math.min(mn, frames[t * NP + p] - prev);
      }
      if (mn < 0 || t < 2) mn = 0;
      diff[t * NP + p] = mn;
      if (mn > maxDiff) maxDiff = mn;
    }
    if (maxDiff > 0) {
      const sc = maxOn / maxDiff;
      for (let i = 0; i < n * NP; i++) onsets[i] = Math.max(onsets[i], diff[i] * sc);
    }
  }

  // pics locaux (dans le temps) au-dessus du seuil
  const cand = [];
  for (let t = 1; t < n - 1; t++) for (let p = 0; p < NP; p++) {
    const v = onsets[t * NP + p];
    if (v >= onsetT && v > onsets[(t - 1) * NP + p] && v > onsets[(t + 1) * NP + p]) cand.push([t, p]);
  }
  // parcours à rebours dans le temps (ordre de np.where inversé)
  cand.sort((a, b) => (b[0] - a[0]) || (b[1] - a[1]));

  const rem = Float32Array.from(frames);
  const notes = [];
  const clear = (t0, t1, p) => {
    for (let t = t0; t < t1; t++) {
      rem[t * NP + p] = 0;
      if (p < NP - 1) rem[t * NP + p + 1] = 0;
      if (p > 0) rem[t * NP + p - 1] = 0;
    }
  };
  const moyenne = (t0, t1, p) => {
    let s = 0; for (let t = t0; t < t1; t++) s += frames[t * NP + p];
    return t1 > t0 ? s / (t1 - t0) : 0;
  };
  for (const [ts, p] of cand) {
    if (ts >= n - 1) continue;
    let i = ts + 1, k = 0;
    while (i < n - 1 && k < energyTol) {
      if (rem[i * NP + p] < frameT) k++; else k = 0;
      i++;
    }
    i -= k;
    if (i - ts <= minLen) continue;
    clear(ts, i, p);
    notes.push([ts, i, p + MIDI_OFFSET, moyenne(ts, i, p)]);
  }

  if (opts.melodia ?? true) {
    // Equivalent à « tant que max(rem) > seuil : prendre l'argmax » :
    // les valeurs ne font que passer à 0, on parcourt donc les cases triées.
    const idx = [];
    for (let i = 0; i < n * NP; i++) if (rem[i] > frameT) idx.push(i);
    idx.sort((a, b) => rem[b] - rem[a] || a - b);
    for (const c of idx) {
      if (!(rem[c] > frameT)) continue;
      const iMid = Math.floor(c / NP), p = c % NP;
      rem[c] = 0;
      let i = iMid + 1, k = 0;
      while (i < n - 1 && k < energyTol) {
        if (rem[i * NP + p] < frameT) k++; else k = 0;
        rem[i * NP + p] = 0;
        if (p < NP - 1) rem[i * NP + p + 1] = 0;
        if (p > 0) rem[i * NP + p - 1] = 0;
        i++;
      }
      const iEnd = i - 1 - k;
      i = iMid - 1; k = 0;
      while (i > 0 && k < energyTol) {
        if (rem[i * NP + p] < frameT) k++; else k = 0;
        rem[i * NP + p] = 0;
        if (p < NP - 1) rem[i * NP + p + 1] = 0;
        if (p > 0) rem[i * NP + p - 1] = 0;
        i--;
      }
      const iStart = i + 1 + k;
      if (iEnd - iStart <= minLen) continue;
      notes.push([iStart, iEnd, p + MIDI_OFFSET, moyenne(iStart, iEnd, p)]);
    }
  }
  return notes.map(([a, b, p, amp]) => ({ debut: framesToTime(a), fin: framesToTime(b), hauteur: p, amplitude: amp }));
}
