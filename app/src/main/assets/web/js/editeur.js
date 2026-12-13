// Édition graphique d'une partie : sélection au toucher, ajout de notes, palette d'outils.
// Les modifications portent sur le modèle (notes en ticks) ; la partition est ensuite réécrite.
import { DIV } from "./musicxml.js";
import { MESURES } from "./moteur.js";

const UNITE_PX = 10; // 1 unité OSMD = 10 px à 100 %
const TICKS_RONDE = 4 * DIV;

const ORDRE_DIESES = ["F", "C", "G", "D", "A", "E", "B"];
const ORDRE_BEMOLS = ["B", "E", "A", "D", "G", "C", "F"];
const LETTRES = ["C", "D", "E", "F", "G", "A", "B"];
const DEMI_TONS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// Ligne du haut de chaque clé, en index diatonique (octave*7 + lettre)
const LIGNE_HAUTE = { G: 5 * 7 + 3, G8: 5 * 7 + 3, F: 3 * 7 + 5, perc: 5 * 7 + 3 };
// Batterie : position (pas diatoniques sous la ligne du haut) -> son
const POS_BATTERIE = [[-2, "cymbale"], [-1, "charley"], [1, "tom"], [3, "claire"], [7, "grosse"]];
const MIDI_BATTERIE = { grosse: 65, claire: 72, charley: 79, cymbale: 81, tom: 76 };
const CYCLE_BATTERIE = ["grosse", "claire", "tom", "charley", "cymbale"];

const NOMS_NOTES = ["do", "do♯", "ré", "mi♭", "mi", "fa", "fa♯", "sol", "la♭", "la", "si♭", "si"];
const NOMS_SONS = { grosse: "grosse caisse", claire: "caisse claire", charley: "charleston", cymbale: "cymbale", tom: "tom" };
const NOMS_DUREES = { 1: "double croche", 2: "croche", 3: "croche pointée", 4: "noire", 6: "noire pointée", 8: "blanche", 12: "blanche pointée", 16: "ronde", 24: "ronde pointée" };

function alteration(lettre, fifths) {
  if (fifths > 0 && ORDRE_DIESES.slice(0, fifths).includes(lettre)) return 1;
  if (fifths < 0 && ORDRE_BEMOLS.slice(0, -fifths).includes(lettre)) return -1;
  return 0;
}

export class Editeur {
  /**
   * opts : { zone (conteneur défilant), osmd: () => instance, obtenir: () => {modele, partie}, appliquer: async (raison) => void, statut: (texte) => void }
   */
  constructor(opts) {
    this.o = opts;
    this.actif = false;
    this.outil = "selection"; // ou "ajout"
    this.duree = 4;
    this.pointee = false;
    this.sel = null; // note (objet du modèle) ou coup de batterie
    this.annulations = [];
    this.retablissements = [];
  }

  get partie() { return this.o.obtenir().partie; }
  get modele() { return this.o.obtenir().modele; }
  get dureeTicks() { return this.pointee ? this.duree * 1.5 : this.duree; }

  activer(oui) {
    this.actif = oui;
    this.sel = null;
    this.annulations = []; this.retablissements = [];
    this.majStatut();
  }

  /* ---------------- Historique ---------------- */
  instantane() {
    const p = this.partie;
    return JSON.stringify({ notes: p.notes, coups: p.coups, fifths: this.modele.fifths, mode: this.modele.mode, sel: this.cleSel() });
  }
  restaurer(json) {
    const e = JSON.parse(json), p = this.partie;
    if (e.notes) p.notes = e.notes;
    if (e.coups) p.coups = e.coups;
    this.modele.fifths = e.fifths; this.modele.mode = e.mode;
    this.sel = this.trouverParCle(e.sel);
  }
  async modifier(fn, raison) {
    const avant = this.instantane();
    if (fn() === false) return;
    this.annulations.push(avant);
    if (this.annulations.length > 100) this.annulations.shift();
    this.retablissements = [];
    await this.o.appliquer(raison);
  }
  async annuler() {
    if (!this.annulations.length) return;
    this.retablissements.push(this.instantane());
    this.restaurer(this.annulations.pop());
    await this.o.appliquer("annuler");
  }
  async retablir() {
    if (!this.retablissements.length) return;
    this.annulations.push(this.instantane());
    this.restaurer(this.retablissements.pop());
    await this.o.appliquer("rétablir");
  }

  cleSel() {
    const n = this.sel;
    if (!n) return null;
    return this.partie.batterie ? { s: n.s, son: n.son } : { s: n.s, p: n.p, st: n.st };
  }
  trouverParCle(c) {
    if (!c) return null;
    const p = this.partie;
    if (p.batterie) return p.coups.find((x) => x.s === c.s && x.son === c.son) || null;
    return p.notes.find((x) => x.s === c.s && x.p === c.p && x.st === c.st) || null;
  }

  /* ---------------- Géométrie ---------------- */
  versUnites(ev) {
    const svg = this.o.zone.querySelector("svg");
    if (!svg) return null;
    const r = svg.getBoundingClientRect();
    const o = this.o.osmd();
    const z = o.zoom * UNITE_PX;
    return { x: (ev.clientX - r.left) / z, y: (ev.clientY - r.top) / z };
  }

  *notesGraphiques() {
    const gs = this.o.osmd().GraphicSheet;
    for (const ligne of gs.MeasureList) for (const gm of ligne) {
      if (!gm) continue;
      for (const se of gm.staffEntries) for (const ve of se.graphicalVoiceEntries) for (const gn of ve.notes) yield { gn, gm };
    }
  }

  infoNote(gn) {
    const sn = gn.sourceNote;
    const st = sn.ParentStaff ? sn.ParentStaff.idInMusicSheet : 0;
    const tick = Math.round(sn.getAbsoluteTimestamp().RealValue * TICKS_RONDE);
    return { st, tick, rest: sn.isRest(), midi: sn.isRest() ? null : sn.halfTone + 12 };
  }

  noteModelePour(gn) {
    const i = this.infoNote(gn);
    if (i.rest) return null;
    const p = this.partie;
    if (p.batterie) {
      const son = Object.keys(MIDI_BATTERIE).find((k) => MIDI_BATTERIE[k] === i.midi);
      return p.coups.find((c) => c.s === i.tick && (!son || c.son === son)) || null;
    }
    const midi = i.midi - (p.ecritOctave || 0);
    return p.notes.find((n) => n.st === i.st && n.p === midi && n.s <= i.tick && i.tick < n.e) || null;
  }

  noteProche(u, maxDist = 1.6) {
    let best = null, d0 = Infinity;
    for (const { gn } of this.notesGraphiques()) {
      if (gn.sourceNote.isRest()) continue;
      const a = gn.PositionAndShape.AbsolutePosition;
      const dx = (u.x - (a.x + 0.6)) * 0.8, dy = u.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d < d0) { d0 = d; best = gn; }
    }
    return d0 <= maxDist ? best : null;
  }

  /** Position (mesure, portée, temps, hauteur) sous le doigt, pour ajouter une note. */
  positionAjout(u) {
    const gs = this.o.osmd().GraphicSheet;
    const p = this.partie;
    let best = null, d0 = Infinity;
    for (const ligne of gs.MeasureList) {
      ligne.forEach((gm, st) => {
        if (!gm) return;
        const a = gm.PositionAndShape.AbsolutePosition, w = gm.PositionAndShape.Size.width;
        if (u.x < a.x || u.x > a.x + w) return;
        const d = Math.abs(u.y - (a.y + 2));
        if (d < d0 && d < 7) { d0 = d; best = { gm, st }; }
      });
    }
    if (!best) return null;
    const { gm, st } = best;
    const M = MESURES[this.modele.mesure] || MESURES["4/4"];
    const mesureTicks = Math.round(((M.num * 4) / M.den) * DIV);
    const debutMesure = Math.round(gm.parentSourceMeasure.AbsoluteTimestamp.RealValue * TICKS_RONDE);
    // temps : entrée la plus proche, ou interpolation entre deux entrées
    const pts = gm.staffEntries.map((se) => ({
      x: se.PositionAndShape.AbsolutePosition.x,
      t: Math.round(se.relInMeasureTimestamp.RealValue * TICKS_RONDE),
    })).sort((a, b) => a.x - b.x);
    let t = 0;
    if (pts.length) {
      const fin = { x: gm.PositionAndShape.AbsolutePosition.x + gm.PositionAndShape.Size.width, t: mesureTicks };
      const tous = [...pts, fin];
      let k = 0;
      while (k < tous.length - 1 && tous[k + 1].x <= u.x) k++;
      const A = tous[k], B = tous[Math.min(k + 1, tous.length - 1)];
      if (Math.abs(u.x - (A.x + 0.6)) < 1.2 || B === A) t = A.t;
      else if (u.x < A.x) t = 0;
      else {
        const f = (u.x - A.x) / Math.max(0.01, B.x - A.x);
        t = A.t + f * (B.t - A.t);
      }
    }
    const g = this.modele.grille || 1;
    t = Math.max(0, Math.min(mesureTicks - g, Math.round(t / g) * g));
    const clef = p.clefs[st] || "G";
    const pas = Math.round((u.y - gm.PositionAndShape.AbsolutePosition.y) / 0.5);
    if (p.batterie) {
      let son = "claire", dmin = Infinity;
      for (const [pp, s] of POS_BATTERIE) if (Math.abs(pp - pas) < dmin) { dmin = Math.abs(pp - pas); son = s; }
      return { s: debutMesure + t, son, st };
    }
    const idx = LIGNE_HAUTE[clef] - pas;
    const lettre = LETTRES[((idx % 7) + 7) % 7], octave = Math.floor(idx / 7);
    const ecrit = (octave + 1) * 12 + DEMI_TONS[lettre] + alteration(lettre, this.modele.fifths);
    return { s: debutMesure + t, p: ecrit - (p.ecritOctave || 0), st };
  }

  /* ---------------- Toucher sur la partition ---------------- */
  async toucher(ev) {
    const u = this.versUnites(ev);
    if (!u) return;
    if (this.outil === "selection") {
      const gn = this.noteProche(u);
      this.sel = gn ? this.noteModelePour(gn) : null;
      this.surligner();
      this.majStatut();
      return;
    }
    // ajout
    const pos = this.positionAjout(u);
    if (!pos) return;
    const p = this.partie;
    await this.modifier(() => {
      if (p.batterie) {
        if (p.coups.some((c) => c.s === pos.s && c.son === pos.son)) return false;
        const c = { s: pos.s, son: pos.son };
        p.coups.push(c); this.sel = c;
      } else {
        if (pos.p < 21 || pos.p > 108) return false;
        if (p.notes.some((n) => n.st === pos.st && n.p === pos.p && n.s === pos.s)) return false;
        const n = { s: pos.s, e: pos.s + this.dureeTicks, p: pos.p, st: pos.st };
        p.notes.push(n); this.sel = n;
      }
    }, "ajout");
  }

  /* ---------------- Outils ---------------- */
  async hauteur(demiTons) {
    const n = this.sel; if (!n) return;
    const p = this.partie;
    await this.modifier(() => {
      if (p.batterie) {
        const i = CYCLE_BATTERIE.indexOf(n.son);
        n.son = CYCLE_BATTERIE[(i + (demiTons > 0 ? 1 : CYCLE_BATTERIE.length - 1)) % CYCLE_BATTERIE.length];
        return;
      }
      const np = n.p + demiTons;
      if (np < 21 || np > 108) return false;
      n.p = np;
    }, "hauteur");
  }

  async fixerDuree(ticks) {
    this.duree = ticks;
    const n = this.sel;
    if (!n || this.partie.batterie) { this.majStatut(); return; }
    await this.modifier(() => { n.e = n.s + this.dureeTicks; }, "durée");
  }

  async basculerPointee() {
    this.pointee = !this.pointee;
    const n = this.sel;
    if (!n || this.partie.batterie) { this.majStatut(); return; }
    await this.modifier(() => { n.e = n.s + this.dureeTicks; }, "durée");
  }

  async deplacer(sens) {
    const n = this.sel; if (!n) return;
    const g = this.modele.grille || 1;
    await this.modifier(() => {
      const d = sens * g;
      if (n.s + d < 0) return false;
      n.s += d;
      if (n.e !== undefined) n.e += d;
    }, "déplacement");
  }

  async supprimer() {
    const n = this.sel; if (!n) return;
    const p = this.partie;
    await this.modifier(() => {
      if (p.batterie) p.coups = p.coups.filter((c) => c !== n);
      else p.notes = p.notes.filter((x) => x !== n);
      this.sel = null;
    }, "suppression");
  }

  async armure(fifths, mode) {
    await this.modifier(() => { this.modele.fifths = fifths; this.modele.mode = mode; }, "armure");
  }

  /* ---------------- Affichage ---------------- */
  surligner() {
    const zone = this.o.zone;
    zone.querySelectorAll(".note-sel").forEach((g) => g.classList.remove("note-sel"));
    if (!this.sel || !this.actif) return;
    const p = this.partie, n = this.sel;
    for (const { gn } of this.notesGraphiques()) {
      if (gn.sourceNote.isRest()) continue;
      const i = this.infoNote(gn);
      let ok;
      if (p.batterie) ok = i.tick === n.s && i.midi === MIDI_BATTERIE[n.son];
      else ok = i.st === n.st && i.midi - (p.ecritOctave || 0) === n.p && n.s <= i.tick && i.tick < n.e;
      if (ok) {
        let els = [];
        try { els = (gn.getNoteheadSVGs && gn.getNoteheadSVGs()) || []; } catch { els = []; }
        if (!els.length && gn.getSVGGElement) els = [gn.getSVGGElement()];
        for (const el of els) if (el && el.classList) el.classList.add("note-sel");
      }
    }
  }

  majStatut() {
    let t;
    const n = this.sel, p = this.partie;
    if (!this.actif) t = "";
    else if (n && p && p.batterie) t = `Sélection : ${NOMS_SONS[n.son] || n.son}`;
    else if (n) {
      const d = n.e - n.s;
      t = `Sélection : ${NOMS_NOTES[n.p % 12]}${Math.floor(n.p / 12) - 1} · ${NOMS_DUREES[d] || d / DIV + " temps"}`;
    } else if (this.outil === "ajout") t = `Touchez la portée pour ajouter une ${NOMS_DUREES[this.dureeTicks] || "note"}`;
    else t = "Touchez une note pour la sélectionner";
    this.o.statut(t);
  }
}
