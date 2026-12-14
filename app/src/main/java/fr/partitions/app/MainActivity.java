package fr.partitions.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.ActivityManager;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.content.pm.ApplicationInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {

    private static final String HOTE = "appassets.androidplatform.net";
    private static final int REQ_DOSSIER = 41;

    private WebView web;
    private SharedPreferences prefs;
    private final ExecutorService fond = Executors.newSingleThreadExecutor();
    private final ExecutorService calcul = Executors.newSingleThreadExecutor();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private int idDossierEnAttente = -1;
    private volatile boolean annuler = false;
    private Moteur moteur;
    private File dossierNatif;
    private OutputStream fichierEnCours;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("partitions", MODE_PRIVATE);
        dossierNatif = new File(getCacheDir(), "natif");
        dossierNatif.mkdirs();

        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setTextZoom(100);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new Client());
        web.addJavascriptInterface(new Pont(), "Android");
        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else web.loadUrl("https://" + HOTE + "/web/index.html");
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        web.evaluateJavascript("(window.retour && window.retour()) ? '1' : '0'", v -> {
            if (!"\"1\"".equals(v)) MainActivity.super.onBackPressed();
        });
    }

    // ------------------------------------------------------------ Fichiers servis à la WebView

    private final class Client extends WebViewClient {
        /** Si le moteur d'affichage s'arrête (manque de mémoire), on le relance au lieu de fermer l'appli. */
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            prefs.edit().putBoolean("affichage_interrompu", true).apply();
            if (view.getParent() instanceof ViewGroup) ((ViewGroup) view.getParent()).removeView(view);
            view.destroy();
            ui.post(MainActivity.this::recreate);
            return true;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !HOTE.equals(request.getUrl().getHost());
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri u = request.getUrl();
            if (!HOTE.equals(u.getHost())) return null;
            String chemin = u.getPath() == null ? "/" : u.getPath();
            try {
                InputStream is;
                String mime;
                if (chemin.startsWith("/fichier")) {
                    is = getContentResolver().openInputStream(Uri.parse(u.getQueryParameter("uri")));
                    mime = "application/octet-stream";
                } else if (chemin.startsWith("/natif/")) {
                    File f = new File(dossierNatif, new File(chemin).getName());
                    is = new FileInputStream(f);
                    mime = "application/octet-stream";
                } else {
                    String asset = chemin.substring(1);
                    if (asset.contains("..")) return erreur(403);
                    is = getAssets().open(asset, android.content.res.AssetManager.ACCESS_STREAMING);
                    mime = typeMime(asset);
                }
                Map<String, String> h = new HashMap<>();
                h.put("Cross-Origin-Opener-Policy", "same-origin");
                h.put("Cross-Origin-Embedder-Policy", "require-corp");
                h.put("Cross-Origin-Resource-Policy", "same-origin");
                h.put("Cache-Control", "no-store");
                boolean texte = mime.startsWith("text/") || mime.endsWith("json") || mime.endsWith("javascript");
                return new WebResourceResponse(mime, texte ? "utf-8" : null, 200, "OK", h, is);
            } catch (Exception e) {
                return erreur(404);
            }
        }
    }

    private static WebResourceResponse erreur(int code) {
        WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8",
                new java.io.ByteArrayInputStream(new byte[0]));
        r.setStatusCodeAndReasonPhrase(code, code == 404 ? "Not Found" : "Forbidden");
        return r;
    }

    private static String typeMime(String nom) {
        String n = nom.toLowerCase();
        if (n.endsWith(".html")) return "text/html";
        if (n.endsWith(".js") || n.endsWith(".mjs")) return "text/javascript";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".wasm")) return "application/wasm";
        if (n.endsWith(".json")) return "application/json";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    // ------------------------------------------------------------ Pont JavaScript

    private void repondre(int id, Object resultat, String erreur) {
        final String js;
        if (erreur != null) {
            js = "window.pontRetour(" + id + ", null, " + JSONObject.quote(erreur) + ")";
        } else {
            String json = resultat == null ? "null" : resultat.toString();
            js = "window.pontRetour(" + id + ", " + JSONObject.quote(json) + ", null)";
        }
        ui.post(() -> web.evaluateJavascript(js, null));
    }

    private void progres(double f) {
        ui.post(() -> web.evaluateJavascript("window.progresNatif && window.progresNatif(" + f + ")", null));
    }

    public final class Pont {
        @JavascriptInterface
        public void appel(final int id, final String methode, final String argsJson) {
            if ("annuler".equals(methode)) { annuler = true; repondre(id, null, null); return; }
            ExecutorService ex = ("separer".equals(methode) || "transcrire".equals(methode)) ? calcul : fond;
            ex.execute(() -> {
                try {
                    JSONObject a = argsJson == null || argsJson.isEmpty() ? new JSONObject() : new JSONObject(argsJson);
                    Object r = executer(id, methode, a);
                    if (r != ATTENTE) repondre(id, r, null);
                } catch (Throwable t) {
                    repondre(id, null, t.getMessage() == null ? t.toString() : t.getMessage());
                }
            });
        }

        /** Ajoute un bloc (base64) au fichier ouvert par « ouvrirFichier ». Appel synchrone. */
        @JavascriptInterface
        public String ajouter(String b64) {
            try {
                fichierEnCours.write(Base64.decode(b64, Base64.DEFAULT));
                return "";
            } catch (Exception e) {
                return e.toString();
            }
        }
    }

    private static final Object ATTENTE = new Object();

    private Object executer(int id, String m, JSONObject a) throws Exception {
        switch (m) {
            case "choisirDossier": {
                idDossierEnAttente = id;
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
                ui.post(() -> startActivityForResult(i, REQ_DOSSIER));
                return ATTENTE;
            }
            case "dernierDossier": {
                String t = prefs.getString("arbre", null);
                if (t == null) return null;
                Uri arbre = Uri.parse(t);
                for (UriPermission p : getContentResolver().getPersistedUriPermissions()) {
                    if (p.getUri().equals(arbre) && p.isReadPermission()) return infoDossier(arbre);
                }
                return null;
            }
            case "lister":
                return lister(Uri.parse(a.getString("uri")));
            case "enregistrer":
                return enregistrer(Uri.parse(a.getString("uri")), a.getString("nom"), a.getString("mime"), a.getString("contenu"));
            case "ecranAllume": {
                final boolean oui = a.optBoolean("oui");
                ui.post(() -> {
                    if (oui) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                });
                return null;
            }
            case "pleinEcran": {
                final boolean oui = a.optBoolean("oui");
                ui.post(() -> pleinEcran(oui));
                return null;
            }
            case "infoNatif": {
                JSONObject r = new JSONObject();
                r.put("coeurs", Runtime.getRuntime().availableProcessors());
                boolean demucs;
                try (InputStream is = getAssets().open("web/models/htdemucs_6s.json")) { demucs = is != null; }
                catch (IOException e) { demucs = false; }
                r.put("demucs", demucs);
                ActivityManager am = (ActivityManager) getSystemService(ACTIVITY_SERVICE);
                ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
                am.getMemoryInfo(mi);
                r.put("memoireTotale", mi.totalMem);
                r.put("memoireDispo", mi.availMem);
                File marque = new File(getFilesDir(), "separation_en_cours");
                r.put("separationInterrompue", marque.exists());
                marque.delete();
                r.put("affichageInterrompu", prefs.getBoolean("affichage_interrompu", false));
                prefs.edit().putBoolean("affichage_interrompu", false).apply();
                return r;
            }
            case "ouvrirFichier": {
                fermerFichier();
                fichierEnCours = new java.io.BufferedOutputStream(
                        new FileOutputStream(new File(dossierNatif, nomSur(a.getString("nom")))), 1 << 16);
                return null;
            }
            case "fermerFichier":
                fermerFichier();
                return null;
            case "separer": {
                annuler = false;
                Moteur mo = moteur();
                JSONObject meta = new JSONObject(lireAsset("web/models/htdemucs_6s.json"));
                JSONArray src = meta.getJSONArray("sources");
                String[] sources = new String[src.length()];
                for (int i = 0; i < sources.length; i++) sources[i] = src.getString(i);
                progres(0);
                // Marque posée pendant le calcul : si Android ferme l'appli, on le saura au redémarrage.
                File marque = new File(getFilesDir(), "separation_en_cours");
                try (FileOutputStream fm = new FileOutputStream(marque)) { fm.write('1'); }
                try {
                    mo.chargerDemucs(modeleDemucs().getAbsolutePath(), sources, meta.getInt("segment"), meta.getInt("frames"));
                    mo.separer(new File(dossierNatif, "entree.pcm"), a.getInt("n"), dossierNatif, suivi());
                } finally {
                    marque.delete();
                }
                JSONObject r = new JSONObject();
                r.put("sources", src);
                return r;
            }
            case "transcrire": {
                annuler = false;
                Moteur mo = moteur();
                mo.chargerBasicPitch(lireAssetOctets("web/models/nmp.onnx"));
                String nom = nomSur(a.getString("fichier"));
                int n = mo.transcrire(new File(dossierNatif, nom), new File(dossierNatif, "bp_" + nom), suivi());
                JSONObject r = new JSONObject();
                r.put("n", n);
                r.put("fichier", "bp_" + nom);
                return r;
            }
            case "nettoyer": {
                File[] fs = dossierNatif.listFiles();
                if (fs != null) for (File f : fs) if (!f.getName().endsWith(".onnx")) f.delete();
                return null;
            }
            default:
                throw new IllegalArgumentException("méthode inconnue : " + m);
        }
    }

    private Moteur.Progres suivi() {
        return new Moteur.Progres() {
            long dernier = 0;
            @Override public void maj(double f) {
                long t = System.currentTimeMillis();
                if (t - dernier > 300 || f >= 1) { dernier = t; progres(f); }
            }
            @Override public boolean annule() { return annuler; }
        };
    }

    private synchronized Moteur moteur() {
        if (moteur == null) {
            int c = Runtime.getRuntime().availableProcessors();
            moteur = new Moteur(Math.max(1, Math.min(6, c - 1)));
        }
        return moteur;
    }

    /** Copie le modèle Demucs des ressources vers le stockage interne (une seule fois). */
    private File modeleDemucs() throws IOException {
        File f = new File(getFilesDir(), "htdemucs_6s.onnx");
        long taille;
        try (android.content.res.AssetFileDescriptor fd = getAssets().openFd("web/models/htdemucs_6s.onnx")) {
            taille = fd.getLength();
        } catch (IOException e) {
            taille = -1;
        }
        if (f.exists() && (taille < 0 || f.length() == taille)) return f;
        File tmp = new File(getFilesDir(), "htdemucs_6s.onnx.tmp");
        try (InputStream is = getAssets().open("web/models/htdemucs_6s.onnx");
             OutputStream os = new FileOutputStream(tmp)) {
            byte[] buf = new byte[1 << 20];
            int n;
            while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
        }
        if (!tmp.renameTo(f)) throw new IOException("copie du modèle impossible");
        return f;
    }

    private String lireAsset(String nom) throws IOException {
        return new String(lireAssetOctets(nom), StandardCharsets.UTF_8);
    }

    private byte[] lireAssetOctets(String nom) throws IOException {
        try (InputStream is = getAssets().open(nom)) {
            java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = is.read(buf)) > 0) bo.write(buf, 0, n);
            return bo.toByteArray();
        }
    }

    private void fermerFichier() throws IOException {
        if (fichierEnCours != null) {
            fichierEnCours.close();
            fichierEnCours = null;
        }
    }

    private static String nomSur(String n) {
        return n.replaceAll("[^A-Za-z0-9._-]", "_");
    }

    @SuppressWarnings("deprecation")
    private void pleinEcran(boolean oui) {
        View d = getWindow().getDecorView();
        if (oui) {
            d.setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        } else {
            d.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
        }
    }

    // ------------------------------------------------------------ Dossiers (Storage Access Framework)

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_DOSSIER) return;
        final int id = idDossierEnAttente;
        idDossierEnAttente = -1;
        if (resultCode != RESULT_OK || data == null || data.getData() == null) {
            repondre(id, null, null);
            return;
        }
        final Uri arbre = data.getData();
        fond.execute(() -> {
            try {
                getContentResolver().takePersistableUriPermission(arbre,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            } catch (SecurityException e) {
                try {
                    getContentResolver().takePersistableUriPermission(arbre, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } catch (SecurityException ignored) { /* permission temporaire seulement */ }
            }
            prefs.edit().putString("arbre", arbre.toString()).apply();
            try {
                repondre(id, infoDossier(arbre), null);
            } catch (Exception e) {
                repondre(id, null, e.getMessage());
            }
        });
    }

    private JSONObject infoDossier(Uri arbre) throws Exception {
        Uri doc = DocumentsContract.buildDocumentUriUsingTree(arbre, DocumentsContract.getTreeDocumentId(arbre));
        JSONObject r = new JSONObject();
        r.put("uri", doc.toString());
        r.put("nom", nomDocument(doc));
        return r;
    }

    private String nomDocument(Uri doc) {
        try (Cursor c = getContentResolver().query(doc,
                new String[]{DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (Exception ignored) { }
        return "Dossier";
    }

    private static Uri arbreDe(Uri doc) {
        return DocumentsContract.buildTreeDocumentUri(doc.getAuthority(), DocumentsContract.getTreeDocumentId(doc));
    }

    private JSONArray lister(Uri doc) throws Exception {
        Uri arbre = arbreDe(doc);
        Uri enfants = DocumentsContract.buildChildDocumentsUriUsingTree(arbre, DocumentsContract.getDocumentId(doc));
        JSONArray l = new JSONArray();
        ContentResolver cr = getContentResolver();
        try (Cursor c = cr.query(enfants, new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE}, null, null, null)) {
            if (c == null) return l;
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                String idEnfant = c.getString(0);
                boolean dossier = DocumentsContract.Document.MIME_TYPE_DIR.equals(c.getString(2));
                o.put("uri", DocumentsContract.buildDocumentUriUsingTree(arbre, idEnfant).toString());
                o.put("nom", c.getString(1));
                o.put("dossier", dossier);
                o.put("mime", c.getString(2));
                if (!c.isNull(3)) o.put("taille", c.getLong(3));
                l.put(o);
            }
        }
        return l;
    }

    private JSONObject enregistrer(Uri dossier, String nom, String mime, String contenu) throws Exception {
        ContentResolver cr = getContentResolver();
        Uri sous = null;
        JSONArray l = lister(dossier);
        for (int k = 0; k < l.length(); k++) {
            JSONObject o = l.getJSONObject(k);
            if (o.getBoolean("dossier") && "Partitions".equals(o.getString("nom"))) sous = Uri.parse(o.getString("uri"));
        }
        if (sous == null) sous = DocumentsContract.createDocument(cr, dossier, DocumentsContract.Document.MIME_TYPE_DIR, "Partitions");
        if (sous == null) throw new IOException("création du dossier « Partitions » impossible");
        Uri f = DocumentsContract.createDocument(cr, sous, mime, nom);
        if (f == null) throw new IOException("création du fichier impossible");
        try (OutputStream os = cr.openOutputStream(f)) {
            if (os == null) throw new IOException("écriture impossible");
            os.write(contenu.getBytes(StandardCharsets.UTF_8));
        }
        JSONObject r = new JSONObject();
        r.put("chemin", nomDocument(dossier) + "/Partitions/" + nomDocument(f));
        return r;
    }

    @Override
    protected void onDestroy() {
        fond.shutdownNow();
        calcul.shutdownNow();
        super.onDestroy();
    }
}
