package fr.partitions.app;

import java.io.BufferedOutputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.MappedByteBuffer;
import java.nio.ShortBuffer;
import java.nio.channels.FileChannel;
import java.util.HashMap;
import java.util.Map;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OnnxValue;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;

/**
 * Calculs lourds en natif (ONNX Runtime Android, multi-cœurs) :
 *  - séparation des instruments (Demucs htdemucs_6s, STFT/iSTFT faits ici) ;
 *  - inférence du modèle de transcription Basic Pitch.
 * Ce fichier n'utilise aucune API Android : il est testable sur un PC.
 */
public final class Moteur {

    public interface Progres {
        void maj(double fraction);
        boolean annule();
    }

    private static final int NFFT = 4096, HOP = 1024, NB = 2048;
    private final OrtEnvironment env = OrtEnvironment.getEnvironment();
    private final int threads;
    private OrtSession demucs, basicPitch;
    private String[] sources;
    private int segment, frames;

    public Moteur(int threads) {
        this.threads = Math.max(1, threads);
    }

    private OrtSession.SessionOptions options(boolean economeMemoire) throws OrtException {
        OrtSession.SessionOptions so = new OrtSession.SessionOptions();
        so.setIntraOpNumThreads(threads);
        so.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
        if (economeMemoire) {
            // Sans ces deux réglages, le pic de mémoire de Demucs double (≈ 2,9 Go au lieu de 1,5 Go)
            // et Android ferme l'application.
            so.setCPUArenaAllocator(false);
            so.setMemoryPatternOptimization(false);
        }
        return so;
    }

    public void chargerDemucs(String cheminModele, String[] sources, int segment, int frames) throws OrtException {
        if (demucs == null) demucs = env.createSession(cheminModele, options(true));
        this.sources = sources;
        this.segment = segment;
        this.frames = frames;
    }

    public void chargerBasicPitch(byte[] modele) throws OrtException {
        if (basicPitch == null) basicPitch = env.createSession(modele, options(false));
    }

    // ------------------------------------------------------------------ FFT

    private static final class FFT {
        final int n;
        final int[] rev;
        final double[] cos, sin;

        FFT(int n) {
            this.n = n;
            int lg = Integer.numberOfTrailingZeros(n);
            rev = new int[n];
            for (int i = 0; i < n; i++) rev[i] = Integer.reverse(i) >>> (32 - lg);
            cos = new double[n / 2];
            sin = new double[n / 2];
            for (int i = 0; i < n / 2; i++) {
                cos[i] = Math.cos(2 * Math.PI * i / n);
                sin[i] = Math.sin(2 * Math.PI * i / n);
            }
        }

        void run(double[] re, double[] im, boolean inverse) {
            for (int i = 0; i < n; i++) {
                int j = rev[i];
                if (j > i) {
                    double t = re[i]; re[i] = re[j]; re[j] = t;
                    t = im[i]; im[i] = im[j]; im[j] = t;
                }
            }
            double sgn = inverse ? 1 : -1;
            for (int size = 2; size <= n; size <<= 1) {
                int half = size >> 1, step = n / size;
                for (int start = 0; start < n; start += size) {
                    for (int k = 0; k < half; k++) {
                        double wr = cos[k * step], wi = sgn * sin[k * step];
                        int a = start + k, b = a + half;
                        double xr = re[b] * wr - im[b] * wi;
                        double xi = re[b] * wi + im[b] * wr;
                        re[b] = re[a] - xr; im[b] = im[a] - xi;
                        re[a] += xr; im[a] += xi;
                    }
                }
            }
        }
    }

    private static final FFT FFT4096 = new FFT(NFFT);
    private static final double[] HANN = new double[NFFT];
    static {
        for (int i = 0; i < NFFT; i++) HANN[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / NFFT);
    }

    private static int refl(int i, int len) {
        if (len == 1) return 0;
        int p = 2 * (len - 1);
        i = ((i % p) + p) % p;
        return i < len ? i : p - i;
    }

    /** STFT de Demucs : x = [gauche | droite] (2*L) -> (4, 2048, le). */
    static float[] specDemucs(float[] x, int L) {
        int le = (L + HOP - 1) / HOP;
        int pad = HOP / 2 * 3;
        int lp = L + 2 * pad + le * HOP - L;
        float[] out = new float[4 * NB * le];
        double[] re = new double[NFFT], im = new double[NFFT];
        double norm = 1 / Math.sqrt(NFFT);
        for (int c = 0; c < 2; c++) {
            int off = c * L;
            for (int t = 0; t < le; t++) {
                int base = (t + 2) * HOP;
                for (int i = 0; i < NFFT; i++) {
                    int k = refl(base + i - NFFT / 2, lp);
                    re[i] = x[off + refl(k - pad, L)] * HANN[i];
                    im[i] = 0;
                }
                FFT4096.run(re, im, false);
                int oRe = (c * 2) * NB * le, oIm = (c * 2 + 1) * NB * le;
                for (int f = 0; f < NB; f++) {
                    out[oRe + f * le + t] = (float) (re[f] * norm);
                    out[oIm + f * le + t] = (float) (im[f] * norm);
                }
            }
        }
        return out;
    }

    /** iSTFT de Demucs pour une source (4, 2048, le) lue dans spec à partir de off. */
    static float[][] ispecDemucs(FloatBuffer spec, int off, int le, int length) {
        int pad = HOP / 2 * 3;
        int nfr = le + 4;
        int tot = NFFT + HOP * (nfr - 1);
        double[] re = new double[NFFT], im = new double[NFFT];
        double s = Math.sqrt(NFFT) / NFFT;
        double[] env = new double[tot];
        for (int i = 0; i < nfr; i++) for (int k = 0; k < NFFT; k++) env[i * HOP + k] += HANN[k] * HANN[k];
        float[][] res = new float[2][];
        for (int c = 0; c < 2; c++) {
            double[] acc = new double[tot];
            int oRe = off + (c * 2) * NB * le, oIm = off + (c * 2 + 1) * NB * le;
            for (int i = 0; i < nfr; i++) {
                int t = i - 2;
                if (t < 0 || t >= le) continue;
                for (int f = 0; f < NB; f++) {
                    re[f] = spec.get(oRe + f * le + t);
                    im[f] = spec.get(oIm + f * le + t);
                }
                re[NB] = 0; im[NB] = 0; im[0] = 0;
                for (int f = 1; f < NB; f++) { re[NFFT - f] = re[f]; im[NFFT - f] = -im[f]; }
                FFT4096.run(re, im, true);
                int b = i * HOP;
                for (int k = 0; k < NFFT; k++) acc[b + k] += re[k] * s * HANN[k];
            }
            float[] o = new float[length];
            int st = NFFT / 2 + pad;
            for (int k = 0; k < length; k++) {
                int j = st + k;
                o[k] = env[j] > 1e-11 ? (float) (acc[j] / env[j]) : 0f;
            }
            res[c] = o;
        }
        return res;
    }

    // ------------------------------------------------------------ Décimation ×2

    /** Passe-bas + décimation par 2, écrit en float32 little-endian, retard compensé. */
    static final class Decimateur {
        private static final double[] H = noyau(129, 0.23);
        private final double[] hist = new double[H.length - 1];
        private long compte = 0, ecrits = 0, aSauter = (H.length - 1) / 4;
        private final DataOutputStream sortie;
        private final ByteBuffer bb = ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN);

        Decimateur(OutputStream os) { sortie = new DataOutputStream(new BufferedOutputStream(os, 1 << 16)); }

        static double[] noyau(int taps, double fc) {
            double[] h = new double[taps];
            double m = (taps - 1) / 2.0, s = 0;
            for (int i = 0; i < taps; i++) {
                double x = i - m;
                double sinc = x == 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
                double w = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (taps - 1));
                h[i] = sinc * w; s += h[i];
            }
            for (int i = 0; i < taps; i++) h[i] /= s;
            return h;
        }

        void pousser(float[] bloc, int n) throws IOException {
            int T = H.length;
            double[] buf = new double[T - 1 + n];
            System.arraycopy(hist, 0, buf, 0, T - 1);
            for (int i = 0; i < n; i++) buf[T - 1 + i] = bloc[i];
            int i0 = (compte % 2 == 0) ? 0 : 1;
            for (int i = i0; i < n; i += 2) {
                double s = 0;
                for (int k = 0; k < T; k++) s += H[k] * buf[i + k];
                if (aSauter > 0) { aSauter--; continue; }
                bb.clear(); bb.putFloat((float) s);
                sortie.write(bb.array(), 0, 4);
                ecrits++;
            }
            compte += n;
            System.arraycopy(buf, buf.length - (T - 1), hist, 0, T - 1);
        }

        void terminer(long total) throws IOException {
            pousser(new float[256], 256);
            // (les échantillons en trop sont tronqués par le lecteur, il manque au plus quelques zéros)
            while (ecrits < total) { bb.clear(); bb.putFloat(0f); sortie.write(bb.array(), 0, 4); ecrits++; }
            sortie.flush();
            sortie.close();
        }
    }

    // ------------------------------------------------------------ Séparation

    /**
     * entree : PCM 16 bits stéréo entrelacé à 44,1 kHz (n échantillons par canal).
     * Écrit dans dossier/sep_<source>.f32 (mono, 22 050 Hz, float32 LE).
     */
    public void separer(File entree, int n, File dossier, Progres p) throws Exception {
        if (demucs == null) throw new IllegalStateException("modèle de séparation non chargé");
        final int L = segment, S = sources.length, le = frames;
        try (RandomAccessFile raf = new RandomAccessFile(entree, "r"); FileChannel ch = raf.getChannel()) {
            MappedByteBuffer mb = ch.map(FileChannel.MapMode.READ_ONLY, 0, (long) n * 4);
            mb.order(ByteOrder.LITTLE_ENDIAN);
            ShortBuffer pcm = mb.asShortBuffer();
            final float k16 = 1f / 32768f;

            double m = 0;
            for (int i = 0; i < n; i++) m += (pcm.get(2 * i) + pcm.get(2 * i + 1)) * k16 / 2;
            m /= Math.max(1, n);
            double v = 0;
            for (int i = 0; i < n; i++) {
                double d = (pcm.get(2 * i) + pcm.get(2 * i + 1)) * k16 / 2 - m;
                v += d * d;
            }
            double sd = Math.sqrt(v / Math.max(1, n - 1));
            if (sd == 0) sd = 1;

            int stride = (int) (0.75 * L);
            float[] poids = new float[L];
            int h = L / 2;
            for (int i = 0; i < h; i++) poids[i] = i + 1;
            for (int i = h; i < L; i++) poids[i] = L - i;
            float pmax = 0;
            for (float w : poids) pmax = Math.max(pmax, w);
            for (int i = 0; i < L; i++) poids[i] /= pmax;

            int nSeg = (n + stride - 1) / stride;
            float[][] acc = new float[S][L];
            float[] somme = new float[L];
            Decimateur[] dec = new Decimateur[S];
            for (int s = 0; s < S; s++) dec[s] = new Decimateur(new FileOutputStream(new File(dossier, "sep_" + sources[s] + ".f32")));
            float[] bloc = new float[L];
            long base = 0;
            float[] mix = new float[2 * L];

            for (int kSeg = 0; kSeg < nSeg; kSeg++) {
                if (p.annule()) throw new InterruptedException("annulé");
                long o = (long) kSeg * stride;
                if (o > base) base = finaliser(acc, somme, dec, bloc, (int) (o - base), L, sd, m, base);
                int lenChunk = (int) Math.min(L, n - o);
                int delta = L - lenChunk;
                long debut = o - delta / 2;
                for (int i = 0; i < L; i++) {
                    long j = debut + i;
                    boolean ok = j >= 0 && j < n;
                    mix[i] = ok ? (float) ((pcm.get((int) (2 * j)) * k16 - m) / sd) : 0f;
                    mix[L + i] = ok ? (float) ((pcm.get((int) (2 * j + 1)) * k16 - m) / sd) : 0f;
                }
                float[] mag = specDemucs(mix, L);
                Map<String, OnnxTensor> in = new HashMap<>();
                OnnxTensor tMag = OnnxTensor.createTensor(env, FloatBuffer.wrap(mag), new long[]{1, 4, NB, le});
                OnnxTensor tMix = OnnxTensor.createTensor(env, FloatBuffer.wrap(mix), new long[]{1, 2, L});
                in.put("mag", tMag);
                in.put("mix", tMix);
                mag = null;
                FloatBuffer spec, wave;
                try (OrtSession.Result r = demucs.run(in)) {
                    spec = ((OnnxTensor) r.get(0)).getFloatBuffer();
                    wave = ((OnnxTensor) r.get(1)).getFloatBuffer();
                } finally {
                    tMag.close();
                    tMix.close();
                }
                int t0 = delta / 2;
                for (int s = 0; s < S; s++) {
                    float[][] gd = ispecDemucs(spec, s * 4 * NB * le, le, L);
                    int wg = s * 2 * L, wd = wg + L;
                    float[] a = acc[s];
                    for (int i = 0; i < lenChunk; i++) {
                        int j = t0 + i;
                        float val = ((gd[0][j] + wave.get(wg + j)) + (gd[1][j] + wave.get(wd + j))) / 2f;
                        a[i] += val * poids[i];
                    }
                }
                spec = null;
                wave = null;
                for (int i = 0; i < lenChunk; i++) somme[i] += poids[i];
                p.maj((kSeg + 1) / (double) nSeg);
            }
            finaliser(acc, somme, dec, bloc, (int) (n - base), L, sd, m, base);
            for (int s = 0; s < S; s++) dec[s].terminer(n / 2);
        }
    }

    private static long finaliser(float[][] acc, float[] somme, Decimateur[] dec, float[] bloc, int nb,
                                  int L, double sd, double m, long base) throws IOException {
        for (int s = 0; s < acc.length; s++) {
            float[] a = acc[s];
            for (int i = 0; i < nb; i++) bloc[i] = (float) ((somme[i] > 0 ? a[i] / somme[i] : 0) * sd + m);
            dec[s].pousser(bloc, nb);
            System.arraycopy(a, nb, a, 0, L - nb);
            java.util.Arrays.fill(a, L - nb, L, 0f);
        }
        System.arraycopy(somme, nb, somme, 0, L - nb);
        java.util.Arrays.fill(somme, L - nb, L, 0f);
        return base + nb;
    }

    // ------------------------------------------------------------ Basic Pitch

    private static final int BP_SR = 22050, BP_HOP = 256, BP_N = BP_SR * 2 - BP_HOP; // 43844
    private static final int BP_FR = (BP_SR / BP_HOP) * 2, BP_FPS = BP_SR / BP_HOP, BP_OL = 30, NP = 88;

    /**
     * entree : mono 22 050 Hz float32 LE. Écrit sortie : int32 n, puis note (n*88), onset (n*88) en float32 LE.
     */
    public int transcrire(File entree, File sortie, Progres p) throws Exception {
        if (basicPitch == null) throw new IllegalStateException("modèle de transcription non chargé");
        int orig = (int) (entree.length() / 4);
        float[] audio = new float[BP_OL * BP_HOP / 2 + orig];
        try (RandomAccessFile raf = new RandomAccessFile(entree, "r"); FileChannel ch = raf.getChannel()) {
            ByteBuffer bb = ch.map(FileChannel.MapMode.READ_ONLY, 0, (long) orig * 4).order(ByteOrder.LITTLE_ENDIAN);
            bb.asFloatBuffer().get(audio, BP_OL * BP_HOP / 2, orig);
        }
        int hop = BP_N - BP_OL * BP_HOP;
        int nWin = (audio.length + hop - 1) / hop;
        int nOl = BP_OL / 2, perWin = BP_FR - 2 * nOl;
        int nTot = (int) Math.floor(orig * ((double) BP_FPS / BP_SR));
        float[] note = new float[Math.max(0, nTot) * NP], onset = new float[Math.max(0, nTot) * NP];
        String nomEntree = basicPitch.getInputNames().iterator().next();
        final int LOT = 4;
        for (int w0 = 0; w0 < nWin; w0 += LOT) {
            if (p.annule()) throw new InterruptedException("annulé");
            int nb = Math.min(LOT, nWin - w0);
            float[] x = new float[nb * BP_N];
            for (int b = 0; b < nb; b++) {
                int s = (w0 + b) * hop;
                int len = Math.min(BP_N, audio.length - s);
                if (len > 0) System.arraycopy(audio, s, x, b * BP_N, len);
            }
            OnnxTensor t = OnnxTensor.createTensor(env, FloatBuffer.wrap(x), new long[]{nb, BP_N, 1});
            Map<String, OnnxTensor> in = new HashMap<>();
            in.put(nomEntree, t);
            try (OrtSession.Result r = basicPitch.run(in)) {
                FloatBuffer nt = ((OnnxTensor) valeur(r, "StatefulPartitionedCall:1")).getFloatBuffer();
                FloatBuffer on = ((OnnxTensor) valeur(r, "StatefulPartitionedCall:2")).getFloatBuffer();
                for (int b = 0; b < nb; b++) {
                    int w = w0 + b;
                    for (int f = 0; f < perWin; f++) {
                        int dst = w * perWin + f;
                        if (dst >= nTot) break;
                        int src = (b * BP_FR + f + nOl) * NP;
                        for (int q = 0; q < NP; q++) {
                            note[dst * NP + q] = nt.get(src + q);
                            onset[dst * NP + q] = on.get(src + q);
                        }
                    }
                }
            } finally {
                t.close();
            }
            p.maj(Math.min(1.0, (w0 + nb) / (double) nWin));
        }
        try (DataOutputStream os = new DataOutputStream(new BufferedOutputStream(new FileOutputStream(sortie), 1 << 16))) {
            ByteBuffer bb = ByteBuffer.allocate(4 + 8 * NP * Math.max(0, nTot)).order(ByteOrder.LITTLE_ENDIAN);
            bb.putInt(nTot);
            for (float f : note) bb.putFloat(f);
            for (float f : onset) bb.putFloat(f);
            os.write(bb.array());
        }
        return nTot;
    }

    private static OnnxValue valeur(OrtSession.Result r, String nom) {
        return r.get(nom).orElseThrow(() -> new IllegalStateException("sortie absente : " + nom));
    }
}
