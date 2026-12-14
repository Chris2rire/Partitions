// Interface de l'application Partitions.
import * as pont from "./pont.js";
import * as db from "./stockage.js";
import { generer, rendreModele, SR } from "./moteur.js";
import { Editeur } from "./editeur.js";
import { nomTonalite } from "./musicxml.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

function lireLocal(k, def) { try { const v = localStorage.getItem(k); return v === null ? def : JSON.parse(v); } catch { return def; } }
function ecrireLocal(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* stockage indisponible */ } }

let toastT = null;
function toast(msg, ms = 3500) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), ms);
}

/* ---------------- Navigation ---------------- */
let vueCourante = "biblio";
function afficher(v) {
  $$(".vue").forEach((e) => e.classList.toggle("active", e.id === "vue-" + v));
  vueCourante = v;
  if (v === "biblio") rafraichirBiblio();
  pont.ecranAllume(v === "traitement" || v === "lecteur");
}
window.retour = () => {
  if (!$("#fond-reglages").hidden) { $("#fond-reglages").hidden = true; return true; }
  if (vueCourante === "lecteur" && edition.actif) { quitterEdition(); return true; }
  if (vueCourante === "lecteur" && $("#vue-lecteur").classList.contains("immersion")) { basculerImmersion(false); return true; }
  if (vueCourante === "nouveau" && dossier.pile.length > 1) { dossier.pile.pop(); listerCourant(); return true; }
  if (vueCourante === "traitement") return true; // on ne quitte pas pendant le calcul
  if (vueCourante !== "biblio") { arreterAudio(); afficher("biblio"); return true; }
  return false;
};
$$("[data-retour]").forEach((b) => b.addEventListener("click", () => window.retour()));

/* ---------------- Bibliothèque ---------------- */
function formatDuree(s) { s = Math.round(s); return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")}`; }

async function rafraichirBiblio() {
  const l = await db.listerMorceaux();
  const c = $("#liste-morceaux");
  c.innerHTML = "";
  $("#biblio-vide").hidden = l.length > 0;
  for (const m of l) {
    const d = document.createElement("div");
    d.className = "carte";
    const date = new Date(m.date).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
    d.innerHTML = `<p class="etiquette">${date}</p><h3></h3><p class="meta"></p><div class="instr"></div>`;
    d.querySelector("h3").textContent = m.titre;
    d.querySelector(".meta").textContent = `${formatDuree(m.duree)} · ${m.tonalite || ""} · ${m.bpm || "?"} BPM`;
    for (const n of m.instruments || []) { const s = document.createElement("span"); s.textContent = n; d.querySelector(".instr").append(s); }
    d.addEventListener("click", () => ouvrirMorceau(m.id));
    c.append(d);
  }
}
$("#btn-nouveau").addEventListener("click", ouvrirNouveau);
$("#btn-nouveau-2").addEventListener("click", ouvrirNouveau);

/* ---------------- Choix du fichier ---------------- */
const dossier = { racine: null, pile: [] }; // pile : [{uri, nom}]
let fichierChoisi = null;
let demucsDispo = false;

const ICONE_DOSSIER = '<svg viewBox="0 0 24 24"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" fill="currentColor" opacity=".8"/></svg>';
const ICONE_AUDIO = '<svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v13" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="6" cy="18" r="3" fill="currentColor"/><circle cx="17" cy="16" r="3" fill="currentColor"/></svg>';

async function ouvrirNouveau() {
  afficher("nouveau");
  if (!dossier.racine) {
    const d = await pont.dernierDossier().catch(() => null);
    if (d) { dossier.racine = d; dossier.pile = [d]; }
  }
  if (dossier.racine) listerCourant();
  else montrerVideFichiers("Touchez « Choisir un dossier… » pour parcourir la musique enregistrée sur la tablette.");
}

function montrerVideFichiers(msg) {
  $("#liste-fichiers").innerHTML = ""; $("#fil").innerHTML = "";
  const v = $("#fichiers-vide"); v.textContent = msg; v.hidden = false;
}

$("#btn-dossier").addEventListener("click", async () => {
  try {
    const d = await pont.choisirDossier();
    if (!d) return;
    dossier.racine = d; dossier.pile = [d];
    listerCourant();
  } catch (e) { toast("Impossible d’ouvrir le dossier : " + e.message); }
});

async function listerCourant() {
  const cur = dossier.pile[dossier.pile.length - 1];
  const fil = $("#fil"); fil.innerHTML = "";
  dossier.pile.forEach((p, i) => {
    if (i) { const s = document.createElement("span"); s.className = "sep"; s.textContent = "›"; fil.append(s); }
    const b = document.createElement("button"); b.textContent = p.nom;
    b.onclick = () => { dossier.pile = dossier.pile.slice(0, i + 1); listerCourant(); };
    fil.append(b);
  });
  let items = [];
  try { items = await pont.lister(cur.uri); } catch (e) { montrerVideFichiers("Lecture du dossier impossible : " + e.message); return; }
  items.sort((a, b) => (b.dossier - a.dossier) || a.nom.localeCompare(b.nom, "fr", { numeric: true }));
  const ul = $("#liste-fichiers"); ul.innerHTML = "";
  let nbAudio = 0;
  for (const it of items) {
    if (it.nom.startsWith(".")) continue;
    const audio = !it.dossier && pont.EXT_AUDIO.test(it.nom);
    if (!it.dossier && !audio) continue;
    if (audio) nbAudio++;
    const li = document.createElement("li");
    li.className = it.dossier ? "dossier" : "audio";
    li.innerHTML = (it.dossier ? ICONE_DOSSIER : ICONE_AUDIO) + '<span class="nom"></span><span class="taille"></span>';
    li.querySelector(".nom").textContent = it.nom;
    if (it.taille) li.querySelector(".taille").textContent = (it.taille / 1048576).toFixed(1) + " Mo";
    if (fichierChoisi && fichierChoisi.uri === it.uri) li.classList.add("choisi");
    li.addEventListener("click", () => {
      if (it.dossier) { dossier.pile.push({ uri: it.uri, nom: it.nom }); listerCourant(); return; }
      fichierChoisi = it;
      $$(".liste-fichiers li").forEach((x) => x.classList.remove("choisi"));
      li.classList.add("choisi");
      $("#fichier-choisi").textContent = it.nom;
      $("#btn-lancer").disabled = false;
    });
    ul.append(li);
  }
  const v = $("#fichiers-vide");
  v.hidden = ul.children.length > 0;
  if (!ul.children.length) v.textContent = "Aucun fichier audio ni sous-dossier ici.";
  else if (!nbAudio) { v.hidden = false; v.textContent = "Aucun fichier audio dans ce dossier : ouvrez un sous-dossier."; }
}

// Segments (boutons à choix unique)
function valeurSegment(el) { return el.querySelector(".actif")?.dataset.v; }
$$(".segments:not(.pal)").forEach((seg) => seg.addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  seg.querySelectorAll("button").forEach((x) => x.classList.toggle("actif", x === b));
}));

/* ---------------- Traitement ---------------- */
let worker = null;
function obtenirWorker() {
  if (!worker) {
    worker = new Worker(new URL("./travail.js", import.meta.url), { type: "module" });
    worker.addEventListener("message", relaisNatif);
  }
  return worker;
}

// Le worker demande des calculs natifs : la page relaie vers le pont Android.
window.progresNatif = (f) => worker && worker.postMessage({ type: "natifProgres", f });
async function relaisNatif(e) {
  const m = e.data;
  if (m.type === "journal") { console.warn(m.message); return; }
  if (m.type !== "natif") return;
  try {
    let resultat = null, transfert = [];
    if (m.op === "envoyer") await pont.envoyerFichier(m.args.nom, m.args.buffer);
    else if (m.op === "lire") { resultat = await pont.lireNatif(m.args.nom); transfert = [resultat]; }
    else resultat = await pont.appel(m.op, m.args);
    worker.postMessage({ type: "natifRetour", id: m.id, resultat }, transfert);
  } catch (err) {
    worker.postMessage({ type: "natifRetour", id: m.id, erreur: String(err && err.message || err) });
  }
}
// Au démarrage sur Android : mémoire de la tablette, et calcul interrompu la fois précédente ?
let infoTablette = null;
if (pont.estAndroid) {
  pont.appel("infoNatif").then((info) => {
    infoTablette = info;
    const go = (info.memoireTotale / 1073741824).toFixed(1).replace(".", ",");
    const aide = $("#aide-separation");
    if (aide && !$("#opt-separation").disabled) aide.textContent += ` Mémoire de cette tablette : ${go} Go (6 Go ou plus conseillés).`;
    if (info.separationInterrompue) {
      toast("La séparation précédente s’est arrêtée brutalement, sans doute par manque de mémoire. "
        + "Fermez les autres applications puis réessayez, ou décochez « Séparer les instruments ».", 12000);
    } else if (info.affichageInterrompu) {
      toast("L’affichage a été relancé après un manque de mémoire.", 8000);
    }
  }).catch(() => {});
}

(function verifierModeles() {
  const w = obtenirWorker();
  const h = (e) => {
    if (e.data.type !== "info") return;
    w.removeEventListener("message", h);
    demucsDispo = e.data.demucs;
    if (!demucsDispo) {
      $("#opt-separation").checked = false; $("#opt-separation").disabled = true;
      $("#aide-separation").textContent = "Le modèle de séparation n’est pas inclus dans cette version de l’application : une seule partition de réduction sera produite.";
    }
  };
  w.addEventListener("message", h);
  w.postMessage({ type: "info" });
})();

function setProgres(f, msg) {
  $("#trait-barre").style.width = (f * 100).toFixed(1) + "%";
  if (msg) $("#trait-message").textContent = msg;
}

let debutTraitement = 0, minuterie = null, enCours = false;

$("#btn-lancer").addEventListener("click", lancer);

async function lancer() {
  if (!fichierChoisi || enCours) return;
  enCours = true;
  const titre = fichierChoisi.nom.replace(/\.[^.]+$/, "");
  const options = {
    separation: $("#opt-separation").checked && demucsDispo,
    sensibilite: valeurSegment($('[data-option="sensibilite"]')) || "normale",
    mesure: $("#opt-mesure").value,
    grille: parseFloat(valeurSegment($('[data-option="grille"]')) || "0.25"),
  };
  afficher("traitement");
  $("#trait-titre").textContent = titre;
  $("#trait-temps").textContent = "";
  setProgres(0, "Lecture du fichier audio…");
  debutTraitement = Date.now();
  let dernierF = 0;
  clearInterval(minuterie);
  minuterie = setInterval(() => {
    const ecoule = (Date.now() - debutTraitement) / 1000;
    let t = `Temps écoulé : ${formatDuree(ecoule)}`;
    if (dernierF > 0.04) t += ` · reste environ ${formatDuree(Math.max(0, ecoule * (1 - dernierF) / dernierF))}`;
    $("#trait-temps").textContent = t;
  }, 1000);

  try {
    const buf = await pont.lireFichier(fichierChoisi.uri);
    setProgres(0, "Décodage de l’audio…");
    const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 44100 });
    const audio = await ctx.decodeAudioData(buf);
    ctx.close();
    const gauche = audio.getChannelData(0).slice();
    const droite = audio.numberOfChannels > 1 ? audio.getChannelData(1).slice() : gauche.slice();
    if (audio.duration > 20 * 60) throw new Error("fichier trop long (plus de 20 minutes)");

    const w = obtenirWorker();
    const brut = await new Promise((ok, ko) => {
      const h = (e) => {
        const m = e.data;
        if (m.type === "progres") { dernierF = m.f; setProgres(m.f, m.msg); }
        else if (m.type === "fini") { w.removeEventListener("message", h); ok(m.brut); }
        else if (m.type === "erreur") { w.removeEventListener("message", h); ko(new Error(m.message)); }
      };
      w.addEventListener("message", h);
      w.postMessage({ type: "analyser", gauche, droite, separation: options.separation, sensibilite: options.sensibilite, natif: pont.estAndroid }, [gauche.buffer, droite.buffer]);
    });

    setProgres(1, "Écriture des partitions…");
    const id = "m" + Date.now().toString(36);
    await db.ecrireAudio(id + "/mix", db.versWav(brut.mix, SR));
    for (const s of brut.sources) { if (s.id !== "mix") await db.ecrireAudio(id + "/" + s.id, db.versWav(s.audio, SR)); delete s.audio; }
    delete brut.mix;
    if (!brut.sources.length) throw new Error("aucune note n’a été détectée dans ce fichier");
    const reglages = { mesure: options.mesure, grille: options.grille, tempo: 1, decalage: 0, titre };
    const { modele, ...resultat } = generer(brut, reglages);
    const morceau = {
      id, titre, fichier: fichierChoisi.nom, dossierUri: dossier.racine?.uri || null,
      date: Date.now(), duree: brut.duree, brut, reglages, resultat, modele, modifie: false,
      tonalite: resultat.tonalite, bpm: resultat.bpm, instruments: resultat.parties.map((p) => p.nom),
    };
    await db.ecrireMorceau(morceau);
    clearInterval(minuterie); enCours = false;
    await ouvrirMorceau(id);
  } catch (e) {
    clearInterval(minuterie); enCours = false;
    const annule = /annul/.test(e.message);
    afficher("nouveau");
    toast(annule ? "Traitement annulé." : "Échec du traitement : " + e.message, 6000);
  }
}

$("#btn-annuler").addEventListener("click", () => {
  if (worker) worker.postMessage({ type: "annuler" });
  if (pont.estAndroid) pont.appel("annuler").catch(() => {});
  $("#trait-message").textContent = "Annulation…";
});

/* ---------------- Lecteur ---------------- */
let morceau = null, partieCourante = null, osmd = null, transpo = 0;
let zoom = lireLocal("zoom", 1);

function creerOSMD() {
  if (osmd) return osmd;
  const O = window.opensheetmusicdisplay;
  osmd = new O.OpenSheetMusicDisplay("osmd", {
    autoResize: true, backend: "svg", drawTitle: true, drawSubtitle: false, drawComposer: false,
    drawLyricist: false, drawCredits: false, drawPartNames: true, autoBeam: true,
    drawMeasureNumbers: true, measureNumberInterval: 4, followCursor: false,
  });
  try { osmd.TransposeCalculator = new O.TransposeCalculator(); } catch { /* transposition indisponible */ }
  return osmd;
}

async function ouvrirMorceau(id) {
  morceau = await db.lireMorceau(id);
  if (!morceau) return;
  if (!morceau.modele) {
    const { modele, ...resultat } = generer(morceau.brut, morceau.reglages);
    morceau.modele = modele; morceau.resultat = resultat;
  }
  quitterEdition();
  afficher("lecteur");
  basculerImmersion(false);
  $("#lect-titre").textContent = morceau.titre;
  majInfos();
  construirePuces();
  const aide = $("#aide-page"); aide.classList.remove("cache");
  setTimeout(() => aide.classList.add("cache"), 4000);
  await choisirPartie(morceau.resultat.parties[0]?.id || "conducteur");
}

function majInfos() {
  const r = morceau.resultat;
  $("#lect-infos").textContent = `${r.tonalite} · ${r.mesure} · ${r.bpm} BPM · ${r.nbMesures} mesures`;
}

function construirePuces() {
  const c = $("#puces-instruments"); c.innerHTML = "";
  const liste = morceau.resultat.parties.map((p) => ({ id: p.id, nom: p.nom }));
  if (morceau.resultat.conducteur) liste.push({ id: "conducteur", nom: "Conducteur (tous)" });
  for (const p of liste) {
    const b = document.createElement("button");
    b.textContent = p.nom; b.dataset.id = p.id;
    b.addEventListener("click", () => choisirPartie(p.id));
    c.append(b);
  }
}

function xmlPartie(id) {
  if (id === "conducteur") return morceau.resultat.conducteur;
  return morceau.resultat.parties.find((p) => p.id === id)?.xml;
}

async function choisirPartie(id) {
  if (edition.actif && id === "conducteur") { toast("Le conducteur ne se modifie pas directement : choisissez un instrument."); return; }
  partieCourante = id;
  edition.sel = null;
  $$("#puces-instruments button").forEach((b) => b.classList.toggle("actif", b.dataset.id === id));
  $("#sel-pupitre").disabled = id === "drums" || edition.actif;
  arreterAudio();
  await rendre(true);
  $("#zone-partition").scrollTop = 0;
  if (edition.actif) { edition.surligner(); edition.majStatut(); majPalette(); }
}

async function rendre(recharger) {
  const xml = xmlPartie(partieCourante);
  if (!xml) return;
  const o = creerOSMD();
  $("#chargement-partition").hidden = false;
  await new Promise((r) => setTimeout(r, 30));
  try {
    if (recharger) {
      o.setOptions({ drawPartNames: partieCourante === "conducteur", drawPartAbbreviations: partieCourante === "conducteur" });
      await o.load(xml);
    }
    o.zoom = zoom;
    if (o.TransposeCalculator && o.Sheet) {
      o.Sheet.Transpose = partieCourante === "drums" ? 0 : transpo;
      o.updateGraphic();
    }
    o.render();
  } catch (e) {
    toast("Affichage impossible : " + e.message, 6000);
  }
  $("#chargement-partition").hidden = true;
  $("#zoom-val").textContent = Math.round(zoom * 100) + " %";
}

$("#btn-zoom-plus").addEventListener("click", () => { zoom = Math.min(2.5, +(zoom + 0.1).toFixed(2)); ecrireLocal("zoom", zoom); rendre(false); });
$("#btn-zoom-moins").addEventListener("click", () => { zoom = Math.max(0.4, +(zoom - 0.1).toFixed(2)); ecrireLocal("zoom", zoom); rendre(false); });
$("#sel-pupitre").addEventListener("change", (e) => { transpo = parseInt(e.target.value, 10); rendre(true); });

// Tourner les pages : toucher à droite / à gauche, ou pédale Bluetooth (flèches, Page suivante, Espace)
function tournerPage(sens) {
  const z = $("#zone-partition");
  z.scrollBy({ top: sens * z.clientHeight * 0.85, behavior: "smooth" });
}
function basculerImmersion(force) {
  const v = $("#vue-lecteur");
  const on = typeof force === "boolean" ? force : !v.classList.contains("immersion");
  v.classList.toggle("immersion", on);
  pont.pleinEcran(on);
  if (osmd && osmd.Sheet) setTimeout(() => rendre(false), 50);
}
let toucheDebut = null;
$("#zone-partition").addEventListener("pointerdown", (e) => { toucheDebut = { x: e.clientX, y: e.clientY, t: Date.now() }; });
$("#zone-partition").addEventListener("pointerup", (e) => {
  if (!toucheDebut) return;
  const dx = Math.abs(e.clientX - toucheDebut.x), dy = Math.abs(e.clientY - toucheDebut.y);
  const court = Date.now() - toucheDebut.t < 350;
  toucheDebut = null;
  if (dx > 10 || dy > 10 || !court) return; // c'était un défilement
  if (edition.actif) { edition.toucher(e).then(majPalette); return; }
  const r = e.currentTarget.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width;
  if (x > 0.66) tournerPage(1); else if (x < 0.34) tournerPage(-1); else basculerImmersion();
});
document.addEventListener("keydown", (e) => {
  if (vueCourante !== "lecteur" || !$("#fond-reglages").hidden) return;
  if (edition.actif) {
    if (e.target.tagName === "SELECT") return;
    const k = e.key;
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? edition.retablir() : edition.annuler(); return; }
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "y") { e.preventDefault(); edition.retablir(); return; }
    const act = { ArrowUp: () => edition.hauteur(e.shiftKey ? 12 : 1), ArrowDown: () => edition.hauteur(e.shiftKey ? -12 : -1),
      ArrowLeft: () => edition.deplacer(-1), ArrowRight: () => edition.deplacer(1), Delete: () => edition.supprimer(), Backspace: () => edition.supprimer() }[k];
    if (act) { e.preventDefault(); act(); }
    return;
  }
  if (["ArrowRight", "ArrowDown", "PageDown", " "].includes(e.key)) { e.preventDefault(); tournerPage(1); }
  if (["ArrowLeft", "ArrowUp", "PageUp"].includes(e.key)) { e.preventDefault(); tournerPage(-1); }
});

// Écoute de la piste isolée
const audioEl = $("#audio");
let urlAudio = null;
function arreterAudio() {
  audioEl.pause();
  $(".ic-play").hidden = false; $(".ic-pause").hidden = true;
}
audioEl.addEventListener("ended", arreterAudio);
$("#btn-ecouter").addEventListener("click", async () => {
  if (!audioEl.paused) { arreterAudio(); return; }
  const cle = morceau.id + "/" + (partieCourante === "conducteur" ? "mix" : partieCourante);
  if (audioEl.dataset.cle !== cle) {
    const blob = await db.lireAudio(cle);
    if (!blob) { toast("Piste audio indisponible."); return; }
    if (urlAudio) URL.revokeObjectURL(urlAudio);
    urlAudio = URL.createObjectURL(blob);
    audioEl.src = urlAudio; audioEl.dataset.cle = cle;
  }
  await audioEl.play().catch(() => {});
  $(".ic-play").hidden = true; $(".ic-pause").hidden = false;
});

// Exporter en MusicXML (ouvrable dans MuseScore, Finale, Sibelius…)
$("#btn-exporter").addEventListener("click", async () => {
  const xml = xmlPartie(partieCourante);
  const nomPartie = partieCourante === "conducteur" ? "Conducteur" : morceau.resultat.parties.find((p) => p.id === partieCourante)?.nom;
  const nom = `${morceau.titre} - ${nomPartie}.musicxml`.replace(/[\\/:*?"<>|]/g, "_");
  try {
    const r = await pont.enregistrer(morceau.dossierUri, nom, "application/vnd.recordare.musicxml+xml", xml);
    toast("Partition enregistrée : " + (r?.chemin || nom), 5000);
  } catch (e) { toast("Enregistrement impossible : " + e.message, 6000); }
});

/* ---------------- Réglages ---------------- */
let regTemp = null;
function majSegmentsReglages() {
  $$("[data-reglage]").forEach((seg) => {
    const v = String(regTemp[seg.dataset.reglage]);
    seg.querySelectorAll("button").forEach((b) => b.classList.toggle("actif", b.dataset.v === v));
  });
  $("#reg-mesure").value = regTemp.mesure;
  $("#reg-dec").textContent = (regTemp.decalage > 0 ? "+" : "") + regTemp.decalage;
  $("#reg-bpm").textContent = `(détecté : ${Math.round(morceau.brut.bpm)} BPM)`;
}
$("#btn-reglages").addEventListener("click", () => {
  regTemp = { ...morceau.reglages };
  majSegmentsReglages();
  $("#fond-reglages").hidden = false;
});
$$("[data-reglage]").forEach((seg) => seg.addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  regTemp[seg.dataset.reglage] = parseFloat(b.dataset.v);
  majSegmentsReglages();
}));
$("#reg-mesure").addEventListener("change", (e) => { regTemp.mesure = e.target.value; });
$("#reg-dec-moins").addEventListener("click", () => { regTemp.decalage--; majSegmentsReglages(); });
$("#reg-dec-plus").addEventListener("click", () => { regTemp.decalage++; majSegmentsReglages(); });
$("#btn-reg-fermer").addEventListener("click", () => ($("#fond-reglages").hidden = true));
$("#fond-reglages").addEventListener("click", (e) => { if (e.target.id === "fond-reglages") e.target.hidden = true; });
$("#btn-reg-appliquer").addEventListener("click", async () => {
  if (morceau.modifie && !confirm("Ces réglages réécrivent les partitions : vos modifications manuelles seront perdues. Continuer ?")) return;
  $("#fond-reglages").hidden = true;
  quitterEdition();
  morceau.reglages = { ...regTemp };
  const { modele, ...resultat } = generer(morceau.brut, morceau.reglages);
  morceau.modele = modele; morceau.resultat = resultat; morceau.modifie = false;
  morceau.tonalite = morceau.resultat.tonalite; morceau.bpm = morceau.resultat.bpm;
  await db.ecrireMorceau(morceau);
  majInfos();
  await rendre(true);
  toast("Partitions mises à jour.");
});
$("#btn-supprimer").addEventListener("click", async () => {
  if (!confirm(`Supprimer « ${morceau.titre} » de la bibliothèque ?`)) return;
  $("#fond-reglages").hidden = true;
  await db.supprimerMorceau(morceau.id);
  /* ---------------- Mode édition ---------------- */
const edition = new Editeur({
  zone: $("#zone-partition"),
  osmd: () => osmd,
  obtenir: () => ({ modele: morceau.modele, partie: morceau.modele.parties.find((p) => p.id === partieCourante) }),
  statut: (t) => ($("#pal-statut").textContent = t),
  appliquer: async () => {
    const z = $("#zone-partition"), haut = z.scrollTop;
    morceau.resultat = rendreModele(morceau.modele);
    morceau.tonalite = morceau.resultat.tonalite;
    morceau.modifie = true;
    majInfos();
    await rendre(true);
    z.scrollTop = haut;
    edition.surligner(); edition.majStatut(); majPalette();
    db.ecrireMorceau(morceau).catch((e) => toast("Enregistrement impossible : " + e.message));
  },
});

function majPalette() {
  const sel = !!edition.sel, bat = edition.partie && edition.partie.batterie;
  $$("#palette [data-action]").forEach((b) => {
    const a = b.dataset.action;
    if (a === "annuler") b.disabled = !edition.annulations.length;
    else if (a === "retablir") b.disabled = !edition.retablissements.length;
    else if (a === "octHaut" || a === "octBas") b.disabled = !sel || bat;
    else b.disabled = !sel;
  });
  $$("#pal-durees [data-duree]").forEach((b) => b.classList.toggle("actif", +b.dataset.duree === edition.duree));
  $("#pal-point").classList.toggle("actif", edition.pointee);
  $$("#pal-outil button").forEach((b) => b.classList.toggle("actif", b.dataset.outil === edition.outil));
  const arm = $("#pal-armure");
  arm.value = `${morceau.modele.fifths}|${morceau.modele.mode}`;
  arm.disabled = !!bat;
}

(function remplirArmures() {
  const sel = $("#pal-armure");
  for (const mode of ["major", "minor"]) for (let f = -7; f <= 7; f++) {
    const o = document.createElement("option");
    o.value = `${f}|${mode}`;
    const sig = f === 0 ? "aucune altération" : `${Math.abs(f)} ${f > 0 ? "♯" : "♭"}`;
    o.textContent = `${nomTonalite(f, mode)} (${sig})`;
    sel.append(o);
  }
})();

function entrerEdition() {
  if (partieCourante === "conducteur") {
    const p = morceau.resultat.parties[0];
    if (!p) return;
    choisirPartie(p.id);
  }
  transpo = 0; $("#sel-pupitre").value = "0"; $("#sel-pupitre").disabled = true;
  edition.activer(true);
  $("#vue-lecteur").classList.add("edition");
  $("#palette").hidden = false;
  $("#btn-modifier").textContent = "Terminer"; $("#btn-modifier").classList.add("actif");
  $$('#puces-instruments button[data-id="conducteur"]').forEach((b) => (b.disabled = true));
  rendre(true).then(() => { edition.majStatut(); majPalette(); });
}
function quitterEdition() {
  if (!edition.actif) return;
  edition.activer(false);
  edition.surligner();
  $("#vue-lecteur").classList.remove("edition");
  $("#palette").hidden = true;
  $("#btn-modifier").textContent = "Modifier"; $("#btn-modifier").classList.remove("actif");
  $("#sel-pupitre").disabled = partieCourante === "drums";
  $$('#puces-instruments button[data-id="conducteur"]').forEach((b) => (b.disabled = false));
}
$("#btn-modifier").addEventListener("click", () => (edition.actif ? quitterEdition() : entrerEdition()));
$("#pal-outil").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  edition.outil = b.dataset.outil; edition.majStatut(); majPalette();
});
$("#pal-durees").addEventListener("click", async (e) => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.id === "pal-point") await edition.basculerPointee();
  else await edition.fixerDuree(+b.dataset.duree);
  majPalette();
});
$("#palette").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-action]"); if (!b || b.disabled) return;
  const a = b.dataset.action;
  if (a === "haut") await edition.hauteur(1);
  else if (a === "bas") await edition.hauteur(-1);
  else if (a === "octHaut") await edition.hauteur(12);
  else if (a === "octBas") await edition.hauteur(-12);
  else if (a === "gauche") await edition.deplacer(-1);
  else if (a === "droite") await edition.deplacer(1);
  else if (a === "supprimer") await edition.supprimer();
  else if (a === "annuler") await edition.annuler();
  else if (a === "retablir") await edition.retablir();
  majPalette();
});
$("#pal-armure").addEventListener("change", async (e) => {
  const [f, mode] = e.target.value.split("|");
  await edition.armure(parseInt(f, 10), mode);
});

afficher("biblio");
});

/* ---------------- Mode édition ---------------- */
const edition = new Editeur({
  zone: $("#zone-partition"),
  osmd: () => osmd,
  obtenir: () => ({ modele: morceau.modele, partie: morceau.modele.parties.find((p) => p.id === partieCourante) }),
  statut: (t) => ($("#pal-statut").textContent = t),
  appliquer: async () => {
    const z = $("#zone-partition"), haut = z.scrollTop;
    morceau.resultat = rendreModele(morceau.modele);
    morceau.tonalite = morceau.resultat.tonalite;
    morceau.modifie = true;
    majInfos();
    await rendre(true);
    z.scrollTop = haut;
    edition.surligner(); edition.majStatut(); majPalette();
    db.ecrireMorceau(morceau).catch((e) => toast("Enregistrement impossible : " + e.message));
  },
});

function majPalette() {
  const sel = !!edition.sel, bat = edition.partie && edition.partie.batterie;
  $$("#palette [data-action]").forEach((b) => {
    const a = b.dataset.action;
    if (a === "annuler") b.disabled = !edition.annulations.length;
    else if (a === "retablir") b.disabled = !edition.retablissements.length;
    else if (a === "octHaut" || a === "octBas") b.disabled = !sel || bat;
    else b.disabled = !sel;
  });
  $$("#pal-durees [data-duree]").forEach((b) => b.classList.toggle("actif", +b.dataset.duree === edition.duree));
  $("#pal-point").classList.toggle("actif", edition.pointee);
  $$("#pal-outil button").forEach((b) => b.classList.toggle("actif", b.dataset.outil === edition.outil));
  const arm = $("#pal-armure");
  arm.value = `${morceau.modele.fifths}|${morceau.modele.mode}`;
  arm.disabled = !!bat;
}

(function remplirArmures() {
  const sel = $("#pal-armure");
  for (const mode of ["major", "minor"]) for (let f = -7; f <= 7; f++) {
    const o = document.createElement("option");
    o.value = `${f}|${mode}`;
    const sig = f === 0 ? "aucune altération" : `${Math.abs(f)} ${f > 0 ? "♯" : "♭"}`;
    o.textContent = `${nomTonalite(f, mode)} (${sig})`;
    sel.append(o);
  }
})();

function entrerEdition() {
  if (partieCourante === "conducteur") {
    const p = morceau.resultat.parties[0];
    if (!p) return;
    choisirPartie(p.id);
  }
  transpo = 0; $("#sel-pupitre").value = "0"; $("#sel-pupitre").disabled = true;
  edition.activer(true);
  $("#vue-lecteur").classList.add("edition");
  $("#palette").hidden = false;
  $("#btn-modifier").textContent = "Terminer"; $("#btn-modifier").classList.add("actif");
  $$('#puces-instruments button[data-id="conducteur"]').forEach((b) => (b.disabled = true));
  rendre(true).then(() => { edition.majStatut(); majPalette(); });
}
function quitterEdition() {
  if (!edition.actif) return;
  edition.activer(false);
  edition.surligner();
  $("#vue-lecteur").classList.remove("edition");
  $("#palette").hidden = true;
  $("#btn-modifier").textContent = "Modifier"; $("#btn-modifier").classList.remove("actif");
  $("#sel-pupitre").disabled = partieCourante === "drums";
  $$('#puces-instruments button[data-id="conducteur"]').forEach((b) => (b.disabled = false));
}
$("#btn-modifier").addEventListener("click", () => (edition.actif ? quitterEdition() : entrerEdition()));
$("#pal-outil").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  edition.outil = b.dataset.outil; edition.majStatut(); majPalette();
});
$("#pal-durees").addEventListener("click", async (e) => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.id === "pal-point") await edition.basculerPointee();
  else await edition.fixerDuree(+b.dataset.duree);
  majPalette();
});
$("#palette").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-action]"); if (!b || b.disabled) return;
  const a = b.dataset.action;
  if (a === "haut") await edition.hauteur(1);
  else if (a === "bas") await edition.hauteur(-1);
  else if (a === "octHaut") await edition.hauteur(12);
  else if (a === "octBas") await edition.hauteur(-12);
  else if (a === "gauche") await edition.deplacer(-1);
  else if (a === "droite") await edition.deplacer(1);
  else if (a === "supprimer") await edition.supprimer();
  else if (a === "annuler") await edition.annuler();
  else if (a === "retablir") await edition.retablir();
  majPalette();
});
$("#pal-armure").addEventListener("change", async (e) => {
  const [f, mode] = e.target.value.split("|");
  await edition.armure(parseInt(f, 10), mode);
});

afficher("biblio");
