// Transcription simplifiée de la batterie : détection des coups et classement
// grosse caisse / caisse claire / charleston d'après l'énergie par bande.
import { enveloppeAttaques, HOP } from "./tempo.js";

function centile(a, q) {
  if (!a.length) return 0;
  const s = Float32Array.from(a).sort();
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

/** x : mono 22 050 Hz -> [{t (s), son}] */
export function transcrireBatterie(x, sr, sensibilite = 1) {
  const fps = sr / HOP;
  const tout = enveloppeAttaques(x, sr, 30, 10000, 48);
  const bas = enveloppeAttaques(x, sr, 30, 150, 6);
  const mil = enveloppeAttaques(x, sr, 180, 3500, 16);
  const aig = enveloppeAttaques(x, sr, 5000, 10500, 8);
  const n = tout.length;
  // seuil adaptatif : médiane glissante + delta
  const W = Math.round(fps * 0.5);
  const glob = centile(tout, 0.9);
  const coups = [];
  for (let t = 1; t < n - 1; t++) {
    const v = tout[t];
    let max = true;
    for (let k = -3; k <= 3; k++) if (k && t + k >= 0 && t + k < n && tout[t + k] > v) { max = false; break; }
    if (!max) continue;
    const loc = [];
    for (let k = -W; k <= W; k++) if (t + k >= 0 && t + k < n) loc.push(tout[t + k]);
    const med = centile(loc, 0.5);
    if (v < med + 0.25 * glob / sensibilite || v < 0.15 * glob / sensibilite) continue;
    coups.push(t);
  }
  const pic = (env, t) => { let m = 0; for (let k = -2; k <= 2; k++) if (env[t + k] > m) m = env[t + k]; return m; };
  const B = coups.map((t) => pic(bas, t)), M = coups.map((t) => pic(mil, t)), A = coups.map((t) => pic(aig, t));
  const nb = centile(B, 0.9) || 1, nm = centile(M, 0.9) || 1, na = centile(A, 0.9) || 1;
  const res = [];
  coups.forEach((t, i) => {
    const b = B[i] / nb, m = M[i] / nm, a = A[i] / na;
    const sons = [];
    if (b > 0.45 && b >= m * 0.8) sons.push("grosse");
    if (m > 0.5 && m >= b * 0.7) sons.push("claire");
    if (a > 0.35 && !sons.includes("claire")) sons.push("charley");
    if (!sons.length) sons.push(a >= m && a >= b ? "charley" : b > m ? "grosse" : "claire");
    for (const son of sons) res.push({ t: t / fps, son });
  });
  return res;
}
