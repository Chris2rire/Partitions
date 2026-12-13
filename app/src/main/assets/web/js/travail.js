// Worker de calcul : analyse complète sans bloquer l'interface.
// Sur Android, les deux réseaux de neurones tournent en natif (ONNX Runtime, multi-cœurs) via la page ;
// sinon (ou en cas d'échec du natif) ils tournent ici en WebAssembly.
import * as ort from "../lib/ort/ort.wasm.min.mjs";
import { analyser, SR } from "./moteur.js";

ort.env.wasm.wasmPaths = new URL("../lib/ort/", import.meta.url).href;
const coeurs = self.navigator?.hardwareConcurrency || 4;
const sab = typeof SharedArrayBuffer !== "undefined";
ort.env.wasm.numThreads = sab ? Math.max(1, Math.min(6, coeurs - 1)) : 1;

let sessionBP = null, sessionDemucs = null, metaDemucs = null, annuler = false;

async function charger(url) {
  const r = await fetch(new URL(url, import.meta.url));
  if (!r.ok) throw new Error("introuvable : " + url);
  return new Uint8Array(await r.arrayBuffer());
}

async function lireMetaDemucs() {
  try {
    const r = await fetch(new URL("../models/htdemucs_6s.json", import.meta.url));
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

/* ---- Relais vers le code natif (via la page, seule à voir le pont Android) ---- */
let reqId = 0;
const reqs = new Map();
let progresNatifCb = null;
function natif(op, args = {}, transfert = []) {
  return new Promise((ok, ko) => {
    const id = ++reqId;
    reqs.set(id, { ok, ko });
    self.postMessage({ type: "natif", id, op, args }, transfert);
  });
}

function versInt16Entrelace(g, d) {
  const n = g.length, out = new Int16Array(2 * n);
  for (let i = 0; i < n; i++) {
    out[2 * i] = Math.max(-32768, Math.min(32767, Math.round(g[i] * 32767)));
    out[2 * i + 1] = Math.max(-32768, Math.min(32767, Math.round(d[i] * 32767)));
  }
  return out;
}

const fichiersNatifs = new Set();

async function separerNatif(g, d, prog) {
  const pcm = versInt16Entrelace(g, d);
  prog(0);
  await natif("envoyer", { nom: "entree.pcm", buffer: pcm.buffer }, [pcm.buffer]);
  progresNatifCb = prog;
  const r = await natif("separer", { n: g.length });
  progresNatifCb = null;
  const pistes = {};
  const n22 = Math.floor(g.length / 2);
  for (const s of r.sources) {
    const buf = await natif("lire", { nom: `sep_${s}.f32` });
    pistes[s] = new Float32Array(buf).slice(0, n22);
    fichiersNatifs.add(s);
  }
  return pistes;
}

async function inferenceNatif(id, audio, prog) {
  if (!fichiersNatifs.has(id)) {
    const copie = audio.slice();
    await natif("envoyer", { nom: `sep_${id}.f32`, buffer: copie.buffer }, [copie.buffer]);
    fichiersNatifs.add(id);
  }
  progresNatifCb = prog;
  const r = await natif("transcrire", { fichier: `sep_${id}.f32` });
  progresNatifCb = null;
  const buf = await natif("lire", { nom: r.fichier });
  const dv = new DataView(buf);
  const n = dv.getInt32(0, true);
  const note = new Float32Array(buf, 4, n * 88);
  const onset = new Float32Array(buf, 4 + n * 88 * 4, n * 88);
  return { note, onset, n };
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === "annuler") { annuler = true; return; }
  if (m.type === "natifRetour") {
    const r = reqs.get(m.id); if (!r) return;
    reqs.delete(m.id);
    if (m.erreur) r.ko(new Error(m.erreur)); else r.ok(m.resultat);
    return;
  }
  if (m.type === "natifProgres") { if (progresNatifCb) progresNatifCb(m.f); return; }
  if (m.type === "info") {
    const meta = await lireMetaDemucs();
    self.postMessage({ type: "info", demucs: !!meta, threads: ort.env.wasm.numThreads, sab });
    return;
  }
  if (m.type !== "analyser") return;
  annuler = false;
  fichiersNatifs.clear();
  const prog = (f, msg) => self.postMessage({ type: "progres", f, msg });

  const lancerJS = async () => {
    if (!sessionBP) {
      prog(0, "Chargement du modèle de transcription…");
      sessionBP = await ort.InferenceSession.create(await charger("../models/nmp.onnx"), { executionProviders: ["wasm"] });
    }
    if (m.separation && !sessionDemucs) {
      metaDemucs = await lireMetaDemucs();
      if (metaDemucs) {
        prog(0, "Chargement du modèle de séparation…");
        sessionDemucs = await ort.InferenceSession.create(await charger("../models/htdemucs_6s.onnx"), {
          executionProviders: ["wasm"], graphOptimizationLevel: "all", enableCpuMemArena: false, enableMemPattern: false,
        });
      }
    }
    return analyser({
      ort, sessionBP, sessionDemucs: m.separation ? sessionDemucs : null, metaDemucs,
      gauche: m.gauche, droite: m.droite, separation: m.separation, sensibilite: m.sensibilite,
      progres: prog, annule: () => annuler,
    });
  };

  try {
    let brut = null;
    if (m.natif) {
      try {
        brut = await analyser({
          gauche: m.gauche, droite: m.droite, separation: m.separation, sensibilite: m.sensibilite,
          separerFn: m.separation ? separerNatif : null, inferenceFn: inferenceNatif,
          progres: prog, annule: () => annuler,
        });
      } catch (err) {
        if (annuler || /annul/i.test(String(err && err.message))) throw err;
        prog(0, "Calcul natif indisponible, passage au mode intégré…");
        self.postMessage({ type: "journal", message: "natif : " + (err && err.message) });
        brut = null;
      } finally {
        natif("nettoyer").catch(() => {});
      }
    }
    if (!brut) brut = await lancerJS();
    const transf = [brut.mix.buffer, ...brut.sources.map((s) => s.audio.buffer)];
    self.postMessage({ type: "fini", brut }, [...new Set(transf)]);
  } catch (err) {
    self.postMessage({ type: "erreur", message: String(err && err.message || err) });
  }
};

export { SR };
