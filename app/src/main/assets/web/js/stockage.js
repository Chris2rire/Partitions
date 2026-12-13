// Bibliothèque locale (IndexedDB) : morceaux traités + pistes audio.
const NOM = "partitions", VERSION = 1;
let _db = null;

function db() {
  if (_db) return Promise.resolve(_db);
  return new Promise((ok, ko) => {
    const r = indexedDB.open(NOM, VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains("morceaux")) d.createObjectStore("morceaux", { keyPath: "id" });
      if (!d.objectStoreNames.contains("audio")) d.createObjectStore("audio");
    };
    r.onsuccess = () => { _db = r.result; ok(_db); };
    r.onerror = () => ko(r.error);
  });
}

function req(store, mode, f) {
  return db().then((d) => new Promise((ok, ko) => {
    const tx = d.transaction(store, mode);
    const r = f(tx.objectStore(store));
    tx.oncomplete = () => ok(r && "result" in r ? r.result : undefined);
    tx.onerror = () => ko(tx.error);
    tx.onabort = () => ko(tx.error || new Error("transaction annulée"));
  }));
}

export const listerMorceaux = () => req("morceaux", "readonly", (s) => s.getAll())
  .then((l) => l.map(({ brut, resultat, ...m }) => ({ ...m, nbParties: resultat?.parties?.length || 0 }))
    .sort((a, b) => b.date - a.date));
export const lireMorceau = (id) => req("morceaux", "readonly", (s) => s.get(id));
export const ecrireMorceau = (m) => req("morceaux", "readwrite", (s) => s.put(m));
export const ecrireAudio = (cle, blob) => req("audio", "readwrite", (s) => s.put(blob, cle));
export const lireAudio = (cle) => req("audio", "readonly", (s) => s.get(cle));

export async function supprimerMorceau(id) {
  await req("morceaux", "readwrite", (s) => s.delete(id));
  await req("audio", "readwrite", (s) => s.delete(IDBKeyRange.bound(id + "/", id + "/￿")));
}

/** Float32Array mono -> Blob WAV 16 bits */
export function versWav(x, sr) {
  const n = x.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, "data"); v.setUint32(40, n * 2, true);
  let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(x[i]));
  const g = peak > 0.99 ? 0.99 / peak : 1;
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(x[i] * g * 32767))), true);
  return new Blob([buf], { type: "audio/wav" });
}
