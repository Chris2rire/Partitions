// Chaîne complète : audio -> séparation -> transcription -> rythme -> partitions.
import { Decimateur2 } from "./dsp.js";
import { separer } from "./demucs.js";
import { inference, versNotes } from "./basicpitch.js";
import { enveloppeAttaques, estimerTempo, suivreTemps, grilleTemps, phaseMesure } from "./tempo.js";
import { transcrireBatterie } from "./batterie.js";
import { DIV, quantifier, estimerTonalite, ecrireMusicXML, preparerMelodique, preparerBatterie, partiePourEcriture, nomTonalite } from "./musicxml.js";

export const SR = 22050;

export const PROFILS = {
  vocals: { nom: "Chant / mélodie", ordre: 1, fmin: 65, fmax: 1400, monophonique: true, portees: "auto" },
  guitar: { nom: "Guitare", ordre: 3, fmin: 75, fmax: 1500, ecritOctave: 12, portees: "G8", maxPolyphonie: 6 },
  piano: { nom: "Piano / claviers", ordre: 2, fmin: 27.5, fmax: 4200, portees: "grand", maxPolyphonie: 8 },
  other: { nom: "Autres instruments", ordre: 4, fmin: 50, fmax: 4000, portees: "auto", maxPolyphonie: 6 },
  bass: { nom: "Basse", ordre: 5, fmin: 30, fmax: 400, ecritOctave: 12, portees: "F", monophonique: true },
  drums: { nom: "Batterie", ordre: 6, batterie: true },
  mix: { nom: "Morceau complet (réduction)", ordre: 0, fmin: 30, fmax: 4200, portees: "grand", maxPolyphonie: 8 },
};

const SENSIBILITE = {
  faible: { seuilAttaque: 0.6, seuilTrame: 0.4, dureeMinMs: 150, bat: 0.8 },
  normale: { seuilAttaque: 0.5, seuilTrame: 0.3, dureeMinMs: 127.7, bat: 1 },
  forte: { seuilAttaque: 0.4, seuilTrame: 0.25, dureeMinMs: 100, bat: 1.3 },
};

function rms(x) { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, x.length)); }

/**
 * ctx : {ort, sessionBP, sessionDemucs?, metaDemucs?, gauche, droite (44,1 kHz),
 *        separation (bool), sensibilite ('faible'|'normale'|'forte'), progres(frac, message), annule()}
 * Retourne les données brutes (indépendantes des réglages de notation).
 */
export async function analyser(ctx) {
  const P = ctx.progres || (() => {});
  const sens = SENSIBILITE[ctx.sensibilite] || SENSIBILITE.normale;
  const N = ctx.gauche.length;

  // mixage mono 22 050 Hz
  const d = new Decimateur2();
  const BL = 1 << 16;
  for (let i = 0; i < N; i += BL) {
    const n = Math.min(BL, N - i), b = new Float32Array(n);
    for (let k = 0; k < n; k++) b[k] = (ctx.gauche[i + k] + ctx.droite[i + k]) / 2;
    d.pousser(b);
  }
  d.pousser(new Float32Array(256));
  const mix22 = d.resultat(Math.floor(N / 2));

  let pistes = {};
  const sep = ctx.separation && (ctx.sessionDemucs || ctx.separerFn);
  const pSep = sep ? 0.75 : 0;
  if (sep) {
    P(0, "Séparation des instruments…");
    const prog = (f) => P(f * pSep, "Séparation des instruments…");
    pistes = ctx.separerFn
      ? await ctx.separerFn(ctx.gauche, ctx.droite, prog)
      : await separer(ctx.ort, ctx.sessionDemucs, ctx.metaDemucs, ctx.gauche, ctx.droite, prog, ctx.annule);
  } else {
    pistes = { mix: mix22 };
  }

  // pistes trop faibles ignorées
  const niveaux = Object.fromEntries(Object.entries(pistes).map(([k, v]) => [k, rms(v)]));
  const total = Object.values(niveaux).reduce((a, b) => a + b, 0) || 1;
  const ids = Object.keys(pistes).filter((k) => k === "mix" || niveaux[k] / total > 0.025);

  const sources = [];
  let i = 0;
  for (const id of ids) {
    const prof = PROFILS[id] || PROFILS.other;
    const base = pSep + (i / ids.length) * (0.97 - pSep), pas = (0.97 - pSep) / ids.length;
    P(base, `Transcription : ${prof.nom}…`);
    const audio = pistes[id];
    if (prof.batterie) {
      const coups = transcrireBatterie(audio, SR, sens.bat);
      if (coups.length >= 8) sources.push({ id, nom: prof.nom, ordre: prof.ordre, coups, audio, niveau: niveaux[id] / total });
    } else {
      const pr = (f) => P(base + f * pas * 0.9, `Transcription : ${prof.nom}…`);
      const sortie = ctx.inferenceFn
        ? await ctx.inferenceFn(id, audio, pr)
        : await inference(ctx.ort, ctx.sessionBP, audio, pr, ctx.annule);
      const notes = versNotes(sortie, { ...sens, fmin: prof.fmin, fmax: prof.fmax });
      if (notes.length >= 8) sources.push({ id, nom: prof.nom, ordre: prof.ordre, notes, audio, niveau: niveaux[id] / total });
    }
    i++;
  }
  sources.sort((a, b) => a.ordre - b.ordre);

  P(0.97, "Analyse du rythme…");
  // tempo sur le mélange ; énergie grave (basse + batterie si séparées) pour le 1er temps
  const env = enveloppeAttaques(mix22, SR);
  const bpm = estimerTempo(env, SR);
  const beats = suivreTemps(env, SR, bpm);
  let grave = mix22;
  if (pistes.drums && pistes.bass) {
    grave = new Float32Array(pistes.drums.length);
    for (let k = 0; k < grave.length; k++) grave[k] = pistes.drums[k] + pistes.bass[k];
  }
  const envGrave = Array.from(enveloppeAttaques(grave, SR, 30, 200, 8));
  P(1, "Terminé");
  return { version: 1, duree: N / 44100, bpm, beats, envGrave, separation: !!sep, sources, mix: mix22 };
}

export const MESURES = {
  "4/4": { num: 4, den: 4, nb: 4, qpb: 1 },
  "3/4": { num: 3, den: 4, nb: 3, qpb: 1 },
  "2/4": { num: 2, den: 4, nb: 2, qpb: 1 },
  "6/8": { num: 6, den: 8, nb: 2, qpb: 1.5 },
  "12/8": { num: 12, den: 8, nb: 4, qpb: 1.5 },
};

function ajusterTemps(beats, facteur) {
  if (facteur === 2) {
    const r = [];
    for (let i = 0; i < beats.length; i++) {
      r.push(beats[i]);
      if (i + 1 < beats.length) r.push((beats[i] + beats[i + 1]) / 2);
    }
    return r;
  }
  if (facteur === 0.5) return beats.filter((_, i) => i % 2 === 0);
  return beats;
}

/**
 * Génère les partitions MusicXML à partir des données brutes.
 * reglages : {mesure:'4/4', grille:0.25|0.5, tempo:1|2|0.5, decalage:entier, titre}
 */
export function generer(brut, reglages = {}) {
  const M = MESURES[reglages.mesure] || MESURES["4/4"];
  const grilleQ = reglages.grille || 0.25;
  const beats = ajusterTemps(brut.beats, reglages.tempo || 1);
  const bpm0 = brut.bpm * (reglages.tempo || 1);
  const g = grilleTemps(beats, bpm0);
  let phase = phaseMesure(beats, brut.envGrave, SR, M.nb);
  phase = (((phase + (reglages.decalage || 0)) % M.nb) + M.nb) % M.nb;
  const versQ = (t) => (g.versTemps(t) - phase) * M.qpb;

  const mesureQ = (M.num * 4) / M.den;
  // position minimale -> mesures d'anacrouse
  let minQ = 0;
  for (const s of brut.sources) {
    if (s.notes) for (const n of s.notes) minQ = Math.min(minQ, versQ(n.debut));
    if (s.coups) for (const c of s.coups) minQ = Math.min(minQ, versQ(c.t));
  }
  const decal = minQ < 0 ? Math.ceil(-minQ / mesureQ - 1e-9) * mesureQ : 0;
  const pos = (t) => versQ(t) + decal;

  const u = Math.max(1, Math.round(grilleQ * DIV));
  const quant = [];
  let fin = 1;
  for (const s of brut.sources) {
    const prof = PROFILS[s.id] || PROFILS.other;
    if (s.coups) {
      const coups = s.coups.map((c) => ({ s: Math.round((pos(c.t) * DIV) / u) * u, son: c.son }));
      for (const c of coups) fin = Math.max(fin, c.s + u);
      quant.push({ s, prof, coups });
    } else {
      const q = quantifier(s.notes.map((n) => ({ debut: pos(n.debut), fin: pos(n.fin), hauteur: n.hauteur, amplitude: n.amplitude })), grilleQ, prof);
      for (const n of q) fin = Math.max(fin, n.e);
      quant.push({ s, prof, q });
    }
  }
  const mesureTicks = Math.round(mesureQ * DIV);
  const nbMesures = Math.max(1, Math.ceil(fin / mesureTicks));
  fin = nbMesures * mesureTicks;

  const tousNotes = [];
  for (const x of quant) if (x.q) for (const n of x.q) tousNotes.push({ hauteur: n.p, debut: n.s, fin: n.e });
  const ton = estimerTonalite(tousNotes);

  const parties = quant.map((x) => x.coups
    ? preparerBatterie(x.s.id, x.s.nom, x.coups)
    : preparerMelodique(x.s.id, x.s.nom, x.q, x.prof, u));
  const modele = {
    version: 1, titre: reglages.titre || "Sans titre", bpm: g.bpm, mesure: reglages.mesure || "4/4",
    fifths: ton.fifths, mode: ton.mode, nbMesures, grille: u, parties,
  };
  return { ...rendreModele(modele), modele };
}

/** Écrit les partitions MusicXML à partir du modèle (après génération ou modification). */
export function rendreModele(modele) {
  const M = MESURES[modele.mesure] || MESURES["4/4"];
  const mesureTicks = Math.round(((M.num * 4) / M.den) * DIV);
  let finMax = 0;
  for (const p of modele.parties) {
    if (p.notes) for (const n of p.notes) finMax = Math.max(finMax, n.e);
    if (p.coups) for (const c of p.coups) finMax = Math.max(finMax, c.s + 1);
  }
  const nbMesures = Math.max(1, modele.nbMesures || 1, Math.ceil(finMax / mesureTicks));
  modele.nbMesures = nbMesures;
  const fin = nbMesures * mesureTicks;
  const beatTicks = M.qpb === 1.5 ? 6 : 4;
  const ecrites = modele.parties.map((p) => ({ p, w: partiePourEcriture(p, fin, beatTicks) }));
  const commun = { titre: modele.titre, bpm: modele.bpm, mesure: M, fifths: modele.fifths, mode: modele.mode, nbMesures };
  const resultats = ecrites.map(({ p, w }) => ({
    id: p.id, nom: p.nom, nbNotes: p.notes ? p.notes.length : p.coups.length,
    xml: ecrireMusicXML({ ...commun, titre: `${modele.titre} — ${p.nom}`, parties: [w] }),
  }));
  const conducteur = ecrites.length > 1 ? ecrireMusicXML({ ...commun, parties: ecrites.map((x) => x.w) }) : null;
  return {
    bpm: Math.round(modele.bpm), tonalite: nomTonalite(modele.fifths, modele.mode), fifths: modele.fifths,
    nbMesures, mesure: modele.mesure, parties: resultats, conducteur,
  };
}
