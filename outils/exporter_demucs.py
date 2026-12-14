"""
Exporte le modèle de séparation Demucs (htdemucs_6s) au format ONNX pour l'appli.

Le STFT / iSTFT (nombres complexes) n'est pas exportable proprement en ONNX :
il est donc fait côté application (JavaScript, voir web/js/demucs.js).
Le « cœur » exporté reçoit :
    mag : spectrogramme complexe rangé en canaux  (1, 4, 2048, 336)
    mix : signal stéréo d'un segment de 7,8 s     (1, 2, 343980)
et renvoie :
    spec : sortie de la branche fréquentielle      (1, S, 4, 2048, 336)
    wave : sortie de la branche temporelle         (1, S, 2, 343980)

Usage :
    python exporter_demucs.py --sortie ../app/src/main/assets/web/models/htdemucs_6s.onnx
    python exporter_demucs.py --aleatoire --sortie test.onnx   (test sans télécharger les poids)
"""
import argparse
import math
import json
import sys

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F


class CoeurDemucs(nn.Module):
    def __init__(self, m):
        super().__init__()
        self.m = m

    def forward(self, mag, mix):
        m = self.m
        x = mag
        B, C, Fq, T = x.shape
        mean = x.mean(dim=(1, 2, 3), keepdim=True)
        std = x.std(dim=(1, 2, 3), keepdim=True)
        x = (x - mean) / (1e-5 + std)
        xt = mix
        meant = xt.mean(dim=(1, 2), keepdim=True)
        stdt = xt.std(dim=(1, 2), keepdim=True)
        xt = (xt - meant) / (1e-5 + stdt)

        saved, saved_t, lengths, lengths_t = [], [], [], []
        for idx, encode in enumerate(m.encoder):
            lengths.append(x.shape[-1])
            inject = None
            if idx < len(m.tencoder):
                lengths_t.append(xt.shape[-1])
                tenc = m.tencoder[idx]
                xt = tenc(xt)
                if not tenc.empty:
                    saved_t.append(xt)
                else:
                    inject = xt
            x = encode(x, inject)
            if idx == 0 and m.freq_emb is not None:
                frs = torch.arange(x.shape[-2], device=x.device)
                emb = m.freq_emb(frs).t()[None, :, :, None].expand_as(x)
                x = x + m.freq_emb_scale * emb
            saved.append(x)

        if m.crosstransformer:
            if m.bottom_channels:
                b, c, f, t = x.shape
                x = x.reshape(b, c, f * t)
                x = m.channel_upsampler(x)
                x = x.reshape(b, -1, f, t)
                xt = m.channel_upsampler_t(xt)
            x, xt = m.crosstransformer(x, xt)
            if m.bottom_channels:
                b, c, f, t = x.shape
                x = x.reshape(b, c, f * t)
                x = m.channel_downsampler(x)
                x = x.reshape(b, -1, f, t)
                xt = m.channel_downsampler_t(xt)

        for idx, decode in enumerate(m.decoder):
            skip = saved.pop(-1)
            x, pre = decode(x, skip, lengths.pop(-1))
            offset = m.depth - len(m.tdecoder)
            if idx >= offset:
                tdec = m.tdecoder[idx - offset]
                length_t = lengths_t.pop(-1)
                if tdec.empty:
                    pre = pre[:, :, 0]
                    xt, _ = tdec(pre, None, length_t)
                else:
                    skip = saved_t.pop(-1)
                    xt, _ = tdec(xt, skip, length_t)

        S = len(m.sources)
        x = x.view(B, S, -1, Fq, T)
        x = x * std[:, None] + mean[:, None]
        L = mix.shape[-1]
        xt = xt.view(B, S, -1, L)
        xt = xt * stdt[:, None] + meant[:, None]
        return x, xt


# ---------- Réimplémentation NumPy du STFT de Demucs (référence pour le JS) ----------
def hann(n):
    return 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(n) / n)


def spec_np(x, nfft=4096, hl=1024):
    """x : (C, L) -> z complexe (C, 2048, le)"""
    L = x.shape[-1]
    le = int(math.ceil(L / hl))
    pad = hl // 2 * 3
    x = np.pad(x, ((0, 0), (pad, pad + le * hl - L)), mode="reflect")
    x = np.pad(x, ((0, 0), (nfft // 2, nfft // 2)), mode="reflect")  # center=True
    w = hann(nfft)
    nfr = 1 + (x.shape[-1] - nfft) // hl
    idx = np.arange(nfft)[None, :] + hl * np.arange(nfr)[:, None]
    fr = x[:, idx] * w  # C, nfr, nfft
    z = np.fft.rfft(fr, axis=-1) / np.sqrt(nfft)  # normalized=True
    z = z.transpose(0, 2, 1)[:, :-1, :]  # C, 2048, nfr
    return z[:, :, 2:2 + le]


def ispec_np(z, length, nfft=4096, hl=1024):
    """z : (..., 2048, le) complexe -> (..., length)"""
    sh = z.shape[:-2]
    z = z.reshape(-1, z.shape[-2], z.shape[-1])
    z = np.pad(z, ((0, 0), (0, 1), (2, 2)))
    pad = hl // 2 * 3
    le = hl * int(math.ceil(length / hl)) + 2 * pad
    w = hann(nfft)
    fr = np.fft.irfft(z.transpose(0, 2, 1), n=nfft, axis=-1) * np.sqrt(nfft)
    nfr = fr.shape[1]
    tot = nfft + hl * (nfr - 1)
    out = np.zeros((z.shape[0], tot))
    env = np.zeros(tot)
    for i in range(nfr):
        out[:, i * hl:i * hl + nfft] += fr[:, i] * w
        env[i * hl:i * hl + nfft] += w * w
    out = out[:, nfft // 2: nfft // 2 + le] / env[nfft // 2: nfft // 2 + le]
    out = out[:, pad:pad + length]
    return out.reshape(*sh, length)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sortie", required=True)
    ap.add_argument("--modele", default="htdemucs_6s")
    ap.add_argument("--aleatoire", action="store_true",
                    help="modèle à poids aléatoires (test hors ligne)")
    a = ap.parse_args()

    if a.aleatoire:
        from demucs.htdemucs import HTDemucs
        torch.manual_seed(0)
        from fractions import Fraction
        model = HTDemucs(sources=["drums", "bass", "other", "vocals", "guitar", "piano"], segment=Fraction(39, 5))
    else:
        from demucs.pretrained import get_model
        bag = get_model(a.modele)
        model = bag.models[0] if hasattr(bag, "models") else bag
    model.eval()

    sr = model.samplerate
    L = int(model.segment * sr)
    le = int(math.ceil(L / 1024))
    print("segment", L, "frames", le, "sources", model.sources, file=sys.stderr)

    rng = np.random.default_rng(1)
    t = np.arange(L) / sr
    mix = (0.3 * np.sin(2 * np.pi * 220 * t) + 0.2 * np.sin(2 * np.pi * 330 * t)
           + 0.05 * rng.standard_normal(L)).astype(np.float32)
    mix = np.stack([mix, np.roll(mix, 7) * 0.9]).astype(np.float32)

    z = spec_np(mix.astype(np.float64))
    mag = np.stack([z.real, z.imag], axis=1).reshape(1, 4, 2048, le).astype(np.float32)
    # ordre attendu : (canal, re/im) -> 4 canaux [c0re, c0im, c1re, c1im]

    coeur = CoeurDemucs(model).eval()
    with torch.no_grad():
        ref = model(torch.from_numpy(mix)[None]).numpy()[0]
        spec_out, wave_out = coeur(torch.from_numpy(mag), torch.from_numpy(mix)[None])

    # Vérifie que coeur + STFT NumPy == modèle complet
    so = spec_out.numpy()[0]  # S, 4, F, T
    S = so.shape[0]
    zc = so.reshape(S, 2, 2, 2048, le)
    zc = zc[:, :, 0] + 1j * zc[:, :, 1]
    rec = ispec_np(zc, L) + wave_out.numpy()[0]
    err = np.abs(rec - ref).max() / (np.abs(ref).max() + 1e-9)
    print("écart relatif coeur+STFT numpy / modèle complet :", err, file=sys.stderr)
    assert err < 1e-3, err

    kw = dict(input_names=["mag", "mix"], output_names=["spec", "wave"],
              opset_version=17, do_constant_folding=True)
    args = (torch.from_numpy(mag), torch.from_numpy(mix)[None])
    try:
        torch.onnx.export(coeur, args, a.sortie, dynamo=False, **kw)
    except TypeError:  # anciennes versions de PyTorch : pas de paramètre « dynamo »
        torch.onnx.export(coeur, args, a.sortie, **kw)

    # Rassemble les poids dans un seul fichier si l'export les a séparés
    import onnx
    m = onnx.load(a.sortie, load_external_data=True)
    onnx.save(m, a.sortie, save_as_external_data=False)

    import onnxruntime as ort
    sess = ort.InferenceSession(a.sortie, providers=["CPUExecutionProvider"])
    o_spec, o_wave = sess.run(None, {"mag": mag, "mix": mix[None]})
    wo = wave_out.numpy()

    def ecarts(a, b):
        l2 = float(np.linalg.norm(a - b) / (np.linalg.norm(b) + 1e-12))
        mx = float(np.abs(a - b).max() / (np.abs(b).max() + 1e-9))
        return l2, mx

    e2 = ecarts(o_spec, so)
    e3 = ecarts(o_wave, wo)
    # écart sur le signal final reconstruit (ce que l'appli utilise réellement)
    zo = o_spec[0].reshape(S, 2, 2, 2048, le)
    rec_onnx = ispec_np(zo[:, :, 0] + 1j * zo[:, :, 1], L) + o_wave[0]
    e4 = ecarts(rec_onnx, ref)
    print("écart ONNX / PyTorch (L2 relatif, max relatif) : spec", e2, "wave", e3, "signal final", e4, file=sys.stderr)
    # Les petites différences d'arrondi en float32 sont normales ; on vérifie l'écart global.
    assert e2[0] < 1e-2 and e3[0] < 1e-2 and e4[0] < 1e-2, (e2, e3, e4)
    assert e4[1] < 5e-2, e4

    meta = {"sources": list(model.sources), "samplerate": sr, "segment": L,
            "frames": le, "nfft": 4096, "hop": 1024}
    with open(a.sortie.rsplit(".", 1)[0] + ".json", "w") as f:
        json.dump(meta, f)
    print("OK", meta, file=sys.stderr)


if __name__ == "__main__":
    main()
