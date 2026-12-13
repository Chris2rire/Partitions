// Pont entre l'interface web et Android (choix de dossier, lecture/écriture de fichiers).
// Hors Android (navigateur de bureau, tests), un mode de secours utilise les sélecteurs du navigateur.

export const EXT_AUDIO = /\.(mp3|wav|flac|ogg|oga|m4a|aac|opus|wma|aif|aiff|3gp|amr|webm)$/i;
const natif = typeof window !== "undefined" && window.Android && typeof window.Android.appel === "function";
export const estAndroid = !!natif;

let compteur = 0;
const attente = new Map();
window.pontRetour = (id, json, erreur) => {
  const p = attente.get(id);
  if (!p) return;
  attente.delete(id);
  if (erreur) p.ko(new Error(erreur)); else p.ok(json ? JSON.parse(json) : null);
};

export function appel(methode, args = {}) {
  return new Promise((ok, ko) => {
    const id = ++compteur;
    attente.set(id, { ok, ko });
    window.Android.appel(id, methode, JSON.stringify(args));
  });
}

/* ---------- Secours navigateur ---------- */
let fichiersNav = []; // File[] avec webkitRelativePath

function choisirDossierNavigateur() {
  return new Promise((ok) => {
    const inp = document.createElement("input");
    inp.type = "file"; inp.webkitdirectory = true; inp.multiple = true;
    inp.onchange = () => {
      fichiersNav = [...inp.files];
      const racine = fichiersNav[0]?.webkitRelativePath.split("/")[0] || "Dossier";
      ok(fichiersNav.length ? { uri: racine, nom: racine } : null);
    };
    inp.click();
  });
}

function listerNavigateur(chemin) {
  const pre = chemin + "/";
  const dossiers = new Set(), fichiers = [];
  for (const f of fichiersNav) {
    if (!f.webkitRelativePath.startsWith(pre)) continue;
    const reste = f.webkitRelativePath.slice(pre.length);
    const i = reste.indexOf("/");
    if (i >= 0) dossiers.add(reste.slice(0, i));
    else fichiers.push({ nom: reste, uri: f.webkitRelativePath, dossier: false, taille: f.size });
  }
  return [...[...dossiers].map((d) => ({ nom: d, uri: pre + d, dossier: true })), ...fichiers];
}

/* ---------- API ---------- */
export const choisirDossier = () => (natif ? appel("choisirDossier") : choisirDossierNavigateur());
export const dernierDossier = () => (natif ? appel("dernierDossier") : Promise.resolve(null));
export const lister = (uri) => (natif ? appel("lister", { uri }) : Promise.resolve(listerNavigateur(uri)));

export async function lireFichier(uri) {
  if (natif) {
    const r = await fetch("https://appassets.androidplatform.net/fichier?uri=" + encodeURIComponent(uri));
    if (!r.ok) throw new Error("Lecture impossible (" + r.status + ")");
    return await r.arrayBuffer();
  }
  const f = fichiersNav.find((x) => x.webkitRelativePath === uri);
  if (!f) throw new Error("Fichier introuvable");
  return await f.arrayBuffer();
}

/** Enregistre un fichier texte dans le sous-dossier « Partitions » du dossier choisi. */
export async function enregistrer(dossierUri, nom, mime, contenu) {
  if (natif && dossierUri) return appel("enregistrer", { uri: dossierUri, nom, mime, contenu });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([contenu], { type: mime }));
  a.download = nom; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return { chemin: "Téléchargements/" + nom };
}

export function ecranAllume(oui) {
  if (natif) appel("ecranAllume", { oui }).catch(() => {});
  else if (oui && navigator.wakeLock) navigator.wakeLock.request("screen").catch(() => {});
}

export function pleinEcran(oui) {
  if (natif) appel("pleinEcran", { oui }).catch(() => {});
}

/* ---------- Calcul natif (Android) ---------- */

/** Copie un ArrayBuffer dans le dossier de travail natif (par blocs base64). */
export async function envoyerFichier(nom, buffer) {
  await appel("ouvrirFichier", { nom });
  const octets = new Uint8Array(buffer);
  const BLOC = 3 * 1024 * 1024; // multiple de 3 : pas de remplissage base64 au milieu
  for (let i = 0; i < octets.length; i += BLOC) {
    const morceau = octets.subarray(i, Math.min(i + BLOC, octets.length));
    let bin = "";
    for (let k = 0; k < morceau.length; k += 0x8000) bin += String.fromCharCode.apply(null, morceau.subarray(k, k + 0x8000));
    const err = window.Android.ajouter(btoa(bin));
    if (err) throw new Error(err);
    await new Promise((r) => setTimeout(r, 0));
  }
  await appel("fermerFichier");
}

export async function lireNatif(nom) {
  const r = await fetch("https://appassets.androidplatform.net/natif/" + encodeURIComponent(nom));
  if (!r.ok) throw new Error("fichier natif introuvable : " + nom);
  return await r.arrayBuffer();
}
