// Notes détectées -> partition MusicXML (quantification, tonalité, portées, écriture).

export const DIV = 4; // divisions par noire (résolution : double croche)

const NOMS_DIESE = [["C", 0], ["C", 1], ["D", 0], ["D", 1], ["E", 0], ["F", 0], ["F", 1], ["G", 0], ["G", 1], ["A", 0], ["A", 1], ["B", 0]];
const NOMS_BEMOL = [["C", 0], ["D", -1], ["D", 0], ["E", -1], ["E", 0], ["F", 0], ["G", -1], ["G", 0], ["A", -1], ["A", 0], ["B", -1], ["B", 0]];
const NOMS_NEUTRE = [["C", 0], ["C", 1], ["D", 0], ["E", -1], ["E", 0], ["F", 0], ["F", 1], ["G", 0], ["G", 1], ["A", 0], ["B", -1], ["B", 0]];

/* ---------------- Tonalité (Krumhansl-Schmuckler) ---------------- */
const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const FIFTHS_MAJ = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5]; // armure de la tonalité majeure par tonique

function correlation(a, b) {
  const ma = a.reduce((x, y) => x + y) / 12, mb = b.reduce((x, y) => x + y) / 12;
  let n = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da && db ? n / Math.sqrt(da * db) : 0;
}

const NOMS_TONIQUES_D = ["do", "do♯", "ré", "mi♭", "mi", "fa", "fa♯", "sol", "la♭", "la", "si♭", "si"];

/** notes : [{hauteur, debut, fin}] -> {fifths, mode, nom} */
export function estimerTonalite(notes) {
  const h = new Array(12).fill(0);
  for (const n of notes) h[n.hauteur % 12] += Math.max(0.05, n.fin - n.debut);
  if (h.every((v) => v === 0)) return { fifths: 0, mode: "major", nom: "do majeur" };
  let best = -2, res = null;
  for (let t = 0; t < 12; t++) {
    const rot = (p) => Array.from({ length: 12 }, (_, i) => p[(i - t + 12) % 12]);
    const cM = correlation(h, rot(MAJ)), cm = correlation(h, rot(MIN));
    if (cM > best) { best = cM; res = { fifths: FIFTHS_MAJ[t], mode: "major", tonique: t }; }
    if (cm > best) { best = cm; res = { fifths: FIFTHS_MAJ[(t + 3) % 12], mode: "minor", tonique: t }; }
  }
  res.nom = NOMS_TONIQUES_D[res.tonique] + (res.mode === "major" ? " majeur" : " mineur");
  return res;
}

export function epeler(midi, fifths) {
  const pc = ((midi % 12) + 12) % 12;
  const tab = fifths > 0 ? NOMS_DIESE : fifths < 0 ? NOMS_BEMOL : NOMS_NEUTRE;
  const [step, alter] = tab[pc];
  const octave = Math.floor((midi - alter) / 12) - 1;
  return { step, alter, octave };
}

/* ---------------- Quantification ---------------- */

/**
 * notes : [{debut, fin, hauteur, amplitude}] avec debut/fin en noires (quarterLength)
 * grille : pas de quantification en noires (0.25 = double croche, 0.5 = croche)
 * Retourne [{s, e, p, a}] en ticks (DIV par noire).
 */
export function quantifier(notes, grille, opts = {}) {
  const u = Math.max(1, Math.round(grille * DIV));
  let q = notes.map((n) => {
    const s = Math.round((n.debut * DIV) / u) * u;
    let e = Math.round((n.fin * DIV) / u) * u;
    if (e <= s) e = s + u;
    return { s, e, p: n.hauteur, a: n.amplitude ?? 0.5 };
  }).filter((n) => n.s >= 0);
  // même hauteur : fusion des doublons / chevauchements
  q.sort((x, y) => x.p - y.p || x.s - y.s || y.e - x.e);
  const out = [];
  for (const n of q) {
    const last = out[out.length - 1];
    if (last && last.p === n.p && n.s < last.e) {
      if (n.s === last.s) { last.e = Math.max(last.e, n.e); last.a = Math.max(last.a, n.a); continue; }
      last.e = n.s; // note répétée : on coupe la précédente
    }
    out.push(n);
  }
  q = out.filter((n) => n.e > n.s);
  if (opts.monophonique) q = monophonique(q);
  if (opts.maxPolyphonie) q = limiterPolyphonie(q, opts.maxPolyphonie);
  return q.sort((x, y) => x.s - y.s || x.p - y.p);
}

function monophonique(q) {
  // à chaque attaque, garde la note la plus forte ; coupe la précédente à l'attaque suivante
  const parDebut = new Map();
  for (const n of q) {
    const c = parDebut.get(n.s);
    if (!c || n.a > c.a + 0.05 || (Math.abs(n.a - c.a) <= 0.05 && n.p > c.p)) parDebut.set(n.s, n);
  }
  const l = [...parDebut.values()].sort((a, b) => a.s - b.s);
  for (let i = 0; i < l.length - 1; i++) if (l[i].e > l[i + 1].s) l[i].e = l[i + 1].s;
  return l.filter((n) => n.e > n.s).map((n) => ({ ...n }));
}

// Lisibilité : chaque nouvelle attaque termine les notes tenues (accords successifs),
// et les petits trous (≤ un pas de grille) sont comblés.
export function homophonique(q, u) {
  const attaques = [...new Set(q.map((n) => n.s))].sort((a, b) => a - b);
  const suivante = (t) => {
    let lo = 0, hi = attaques.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (attaques[m] > t) hi = m; else lo = m + 1; }
    return lo < attaques.length ? attaques[lo] : Infinity;
  };
  return q.map((n) => {
    const nx = suivante(n.s);
    let e = Math.min(n.e, nx);
    if (nx !== Infinity && nx - e <= u) e = nx;
    return { ...n, e };
  });
}

function limiterPolyphonie(q, max) {
  const pts = [...new Set(q.map((n) => n.s))];
  const retirer = new Set();
  for (const t of pts) {
    const act = q.filter((n) => !retirer.has(n) && n.s <= t && n.e > t);
    if (act.length > max) {
      act.sort((a, b) => a.a - b.a);
      for (let i = 0; i < act.length - max; i++) if (act[i].s === t) retirer.add(act[i]);
    }
  }
  return q.filter((n) => !retirer.has(n));
}

/* ---------------- Découpage en événements (accords / silences) ---------------- */

/** notes quantifiées (une portée) -> événements contigus de 0 à fin */
export function evenements(q, fin) {
  const pts = new Set([0, fin]);
  for (const n of q) { if (n.s < fin) pts.add(n.s); if (n.e < fin) pts.add(n.e); }
  const P = [...pts].sort((a, b) => a - b);
  const ev = [];
  for (let i = 0; i < P.length - 1; i++) {
    const a = P[i], b = P[i + 1];
    const act = q.filter((n) => n.s <= a && n.e > a);
    const h = [...new Set(act.map((n) => n.p))].sort((x, y) => x - y);
    const prec = new Set(act.filter((n) => n.s < a).map((n) => n.p));
    const suiv = new Set(act.filter((n) => n.e > b).map((n) => n.p));
    const last = ev[ev.length - 1];
    if (!h.length && last && !last.h.length) { last.d += b - a; continue; }
    ev.push({ t: a, d: b - a, h, prec, suiv });
  }
  return ev;
}

/** Événements de batterie : coups [{s, sons:[...]}] -> événements sans liaisons */
export function evenementsBatterie(coups, fin, beatTicks) {
  const parT = new Map();
  for (const c of coups) {
    if (c.s < 0 || c.s >= fin) continue;
    if (!parT.has(c.s)) parT.set(c.s, new Set());
    parT.get(c.s).add(c.son);
  }
  const T = [...parT.keys()].sort((a, b) => a - b);
  const ev = [];
  let pos = 0;
  for (let i = 0; i < T.length; i++) {
    const t = T[i];
    if (t > pos) ev.push({ t: pos, d: t - pos, h: [], prec: new Set(), suiv: new Set() });
    const next = i + 1 < T.length ? T[i + 1] : fin;
    // durée : jusqu'au coup suivant, au plus jusqu'au temps suivant
    const finTemps = (Math.floor(t / beatTicks) + 1) * beatTicks;
    const d = Math.max(1, Math.min(next, finTemps) - t);
    ev.push({ t, d, h: [...parT.get(t)], prec: new Set(), suiv: new Set(), batterie: true });
    pos = t + d;
  }
  if (pos < fin) ev.push({ t: pos, d: fin - pos, h: [], prec: new Set(), suiv: new Set() });
  return ev;
}

/* ---------------- Écriture MusicXML ---------------- */

const TYPES = { 16: ["whole", 0], 12: ["half", 1], 8: ["half", 0], 6: ["quarter", 1], 4: ["quarter", 0], 3: ["eighth", 1], 2: ["eighth", 0], 1: ["16th", 0] };
const VALEURS = [16, 12, 8, 6, 4, 3, 2, 1];

// Découpe une durée (ticks) commençant à `pos` dans la mesure en valeurs écrivables.
function decouper(pos, d, beatTicks, mesureTicks) {
  const res = [];
  while (d > 0) {
    let v = 1;
    for (const c of VALEURS) {
      if (c > d || c > mesureTicks) continue;
      const dansTemps = pos % beatTicks;
      const align = c === 3 || c === 6 || c === 12 ? c / 3 : c;
      const ok = (dansTemps + c <= beatTicks && pos % align === 0)
        || (dansTemps === 0 && c >= beatTicks && pos + c <= mesureTicks);
      if (ok) { v = c; break; }
    }
    res.push(v); pos += v; d -= v;
  }
  return res;
}

const BATTERIE = {
  grosse: { step: "F", octave: 4, tete: null },
  claire: { step: "C", octave: 5, tete: null },
  charley: { step: "G", octave: 5, tete: "x" },
  cymbale: { step: "A", octave: 5, tete: "x" },
  tom: { step: "E", octave: 5, tete: null },
};

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function clefXML(c, num) {
  const n = num ? ` number="${num}"` : "";
  switch (c) {
    case "F": return `<clef${n}><sign>F</sign><line>4</line></clef>`;
    case "G8": return `<clef${n}><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>`;
    case "perc": return `<clef${n}><sign>percussion</sign></clef>`;
    default: return `<clef${n}><sign>G</sign><line>2</line></clef>`;
  }
}

/**
 * parties : [{nom, ecritOctave (0 ou 12), portees: [{clef, ev}] }]
 * mesure : {num, den}
 */
export function ecrireMusicXML({ titre, bpm, mesure, fifths, mode, parties, nbMesures }) {
  const mesureTicks = Math.round((mesure.num * 4 * DIV) / mesure.den);
  const compose = mesure.den === 8 && mesure.num % 3 === 0;
  const beatTicks = compose ? 3 * (DIV / 2) : (4 * DIV) / mesure.den;
  const L = [];
  L.push('<?xml version="1.0" encoding="UTF-8"?>');
  L.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  L.push('<score-partwise version="4.0">');
  L.push(`<movement-title>${esc(titre)}</movement-title>`);
  L.push("<identification><encoding><software>Partitions (transcription automatique)</software></encoding></identification>");
  L.push("<part-list>");
  parties.forEach((p, i) => {
    L.push(`<score-part id="P${i + 1}"><part-name>${esc(p.nom)}</part-name></score-part>`);
  });
  L.push("</part-list>");

  parties.forEach((p, ip) => {
    L.push(`<part id="P${ip + 1}">`);
    const multi = p.portees.length > 1;
    // index de lecture dans les événements de chaque portée
    const curseurs = p.portees.map(() => ({ i: 0, reste: null }));
    for (let m = 0; m < nbMesures; m++) {
      const m0 = m * mesureTicks, m1 = m0 + mesureTicks;
      L.push(`<measure number="${m + 1}">`);
      if (m === 0) {
        let at = `<attributes><divisions>${DIV}</divisions>`;
        const perc = p.portees[0].clef === "perc";
        if (!perc) at += `<key><fifths>${fifths}</fifths><mode>${mode}</mode></key>`;
        else at += `<key print-object="no"><fifths>0</fifths></key>`;
        at += `<time><beats>${mesure.num}</beats><beat-type>${mesure.den}</beat-type></time>`;
        if (multi) at += `<staves>${p.portees.length}</staves>`;
        p.portees.forEach((po, k) => { at += clefXML(po.clef, multi ? k + 1 : 0); });
        if (p.ecritOctave) at += `<transpose><diatonic>0</diatonic><chromatic>0</chromatic><octave-change>-1</octave-change></transpose>`;
        at += "</attributes>";
        L.push(at);
        if (ip === 0) {
          const unite = compose ? "<beat-unit>quarter</beat-unit><beat-unit-dot/>" : "<beat-unit>quarter</beat-unit>";
          L.push(`<direction placement="above"><direction-type><metronome>${unite}<per-minute>${Math.round(bpm)}</per-minute></metronome></direction-type><sound tempo="${Math.round(compose ? bpm * 1.5 : bpm)}"/></direction>`);
        }
      }
      p.portees.forEach((po, k) => {
        if (k > 0) L.push(`<backup><duration>${mesureTicks}</duration></backup>`);
        const voix = k === 0 ? 1 : 5;
        const staff = multi ? `<staff>${k + 1}</staff>` : "";
        const ev = po.ev;
        // événements qui recouvrent la mesure
        const morceaux = [];
        for (const e of ev) {
          const a = Math.max(e.t, m0), b = Math.min(e.t + e.d, m1);
          if (b <= a) continue;
          morceaux.push({ e, a, b, debutEv: a === e.t, finEv: b === e.t + e.d });
        }
        const vide = morceaux.every((x) => !x.e.h.length);
        if (vide) {
          L.push(`<note><rest measure="yes"/><duration>${mesureTicks}</duration><voice>${voix}</voice>${staff}</note>`);
          return;
        }
        for (const mc of morceaux) {
          const vals = decouper(mc.a - m0, mc.b - mc.a, beatTicks, mesureTicks);
          vals.forEach((v, iv) => {
            const [type, dot] = TYPES[v];
            const dots = dot ? "<dot/>" : "";
            if (!mc.e.h.length) {
              L.push(`<note><rest/><duration>${v}</duration><voice>${voix}</voice><type>${type}</type>${dots}${staff}</note>`);
              return;
            }
            const premier = mc.debutEv && iv === 0;
            const dernier = mc.finEv && iv === vals.length - 1;
            if (mc.e.batterie) {
              if (!premier) { // pas de liaison en batterie : complément en silence
                L.push(`<note><rest/><duration>${v}</duration><voice>${voix}</voice><type>${type}</type>${dots}${staff}</note>`);
                return;
              }
              mc.e.h.forEach((son, ih) => {
                const b = BATTERIE[son] || BATTERIE.claire;
                L.push(`<note>${ih ? "<chord/>" : ""}<unpitched><display-step>${b.step}</display-step><display-octave>${b.octave}</display-octave></unpitched><duration>${v}</duration><voice>${voix}</voice><type>${type}</type>${dots}<stem>up</stem>${b.tete ? `<notehead>${b.tete}</notehead>` : ""}${staff}</note>`);
              });
              return;
            }
            mc.e.h.forEach((midi, ih) => {
              const ecrit = midi + (p.ecritOctave || 0);
              const sp = epeler(ecrit, fifths);
              const stop = !premier || mc.e.prec.has(midi);
              const start = !dernier || mc.e.suiv.has(midi);
              let ties = "", tied = "";
              if (stop) { ties += '<tie type="stop"/>'; tied += '<tied type="stop"/>'; }
              if (start) { ties += '<tie type="start"/>'; tied += '<tied type="start"/>'; }
              const alter = sp.alter ? `<alter>${sp.alter}</alter>` : "";
              L.push(`<note>${ih ? "<chord/>" : ""}<pitch><step>${sp.step}</step>${alter}<octave>${sp.octave}</octave></pitch><duration>${v}</duration>${ties}<voice>${voix}</voice><type>${type}</type>${dots}${staff}${tied ? `<notations>${tied}</notations>` : ""}</note>`);
            });
          });
        }
      });
      if (m === nbMesures - 1) L.push('<barline location="right"><bar-style>light-heavy</bar-style></barline>');
      L.push("</measure>");
    }
    L.push("</part>");
  });
  L.push("</score-partwise>");
  return L.join("\n");
}

/* ---------------- Modèle de partie (éditable) ---------------- */

const NOMS_TON_MAJ = { "-7": "do♭", "-6": "sol♭", "-5": "ré♭", "-4": "la♭", "-3": "mi♭", "-2": "si♭", "-1": "fa", 0: "do", 1: "sol", 2: "ré", 3: "la", 4: "mi", 5: "si", 6: "fa♯", 7: "do♯" };
const NOMS_TON_MIN = { "-7": "la♭", "-6": "mi♭", "-5": "si♭", "-4": "fa", "-3": "do", "-2": "sol", "-1": "ré", 0: "la", 1: "mi", 2: "si", 3: "fa♯", 4: "do♯", 5: "sol♯", 6: "ré♯", 7: "la♯" };
export function nomTonalite(fifths, mode) {
  return mode === "minor" ? `${NOMS_TON_MIN[fifths]} mineur` : `${NOMS_TON_MAJ[fifths]} majeur`;
}

/**
 * Prépare une partie mélodique : choix des portées et simplification.
 * Retourne {id, nom, ecritOctave, clefs:[...], notes:[{s, e, p, st}]}
 */
export function preparerMelodique(id, nom, q, profil, u = 1) {
  const ecrit = profil.ecritOctave || 0;
  const simplifier = (l) => (profil.monophonique ? l : homophonique(l, u));
  let mode = profil.portees || "auto";
  if (mode === "auto" && q.length) {
    const hs = q.map((n) => n.p + ecrit).sort((a, b) => a - b);
    const med = hs[Math.floor(hs.length / 2)];
    const bas = hs.filter((h) => h < 55).length / hs.length;
    const haut = hs.filter((h) => h > 64).length / hs.length;
    if (bas > 0.25 && haut > 0.25) mode = "grand";
    else mode = med >= 57 ? (profil.clefSol || "G") : "F";
  }
  if (mode === "auto") mode = "G";
  const net = (l, st) => simplifier(l).map((n) => ({ s: n.s, e: n.e, p: n.p, st }));
  if (mode === "grand") {
    const coupe = 60 - ecrit;
    return {
      id, nom, ecritOctave: ecrit, clefs: ["G", "F"],
      notes: [...net(q.filter((n) => n.p >= coupe), 0), ...net(q.filter((n) => n.p < coupe), 1)],
    };
  }
  return { id, nom, ecritOctave: ecrit, clefs: [mode], notes: net(q, 0) };
}

export function preparerBatterie(id, nom, coups) {
  return { id, nom, ecritOctave: 0, clefs: ["perc"], batterie: true, coups: coups.map((c) => ({ s: c.s, son: c.son })) };
}

/** Partie du modèle -> structure d'écriture (événements par portée). */
export function partiePourEcriture(pm, fin, beatTicks) {
  if (pm.batterie) {
    return { nom: pm.nom, ecritOctave: 0, portees: [{ clef: "perc", ev: evenementsBatterie(pm.coups, fin, beatTicks) }] };
  }
  return {
    nom: pm.nom, ecritOctave: pm.ecritOctave || 0,
    portees: pm.clefs.map((clef, st) => ({
      clef,
      ev: evenements(pm.notes.filter((n) => n.st === st).map((n) => ({ s: n.s, e: n.e, p: n.p })), fin),
    })),
  };
}
