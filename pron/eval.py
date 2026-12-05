"""Offline check of the pronunciation checker on synthetic speech (CI, Linux, espeak-ng).

For every English and Korean family in lib/sets.ts: say each word with espeak-ng, score the clip
against every word in its family, and count how often the spoken word wins, plus silence/noise.
"""
import os
import re
import subprocess
import sys
import tempfile
import time

import numpy as np
import soundfile as sf

sys.path.insert(0, os.path.dirname(__file__))
from pron_server import score_words  # noqa: E402

src = open(os.path.join(os.path.dirname(__file__), "..", "lib", "sets.ts"), encoding="utf-8").read()


def families(name: str):
    block = re.search(rf"const {name}: Card\[\]\[\] = \[(.*?)\n\];", src, re.S).group(1)
    return [re.findall(r"c\('([^']+)'", line) for line in block.splitlines() if "c('" in line]


def say(word: str, voice: str, speed: int) -> np.ndarray:
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "w.wav")
        subprocess.run(["espeak-ng", "-v", voice, "-s", str(speed), "-w", p, word], check=True)
        wav, sr = sf.read(p, dtype="float32")
    from pronunciada.audio import load_audio
    wav = load_audio((wav, sr))
    pad = np.zeros(2400, np.float32)
    return np.concatenate([pad, wav, pad])


total = {}
for lang, name, voice in (("en", "EN", "en-us"), ("ko", "KO", "ko")):
    ok = n = 0
    margins, times = [], []
    for fam in families(name):
        for speed in (140, 190):
            for i, w in enumerate(fam):
                wav = say(w, voice, speed)
                t0 = time.perf_counter()
                p = score_words(lang, wav, fam)
                times.append((time.perf_counter() - t0) * 1000)
                best = int(np.argmax(p))
                other = max([q for j, q in enumerate(p) if j != i] or [0])
                hit = best == i and p[i] >= 0.5
                ok += hit
                n += 1
                margins.append(p[i] - other)
                print(f"{lang} {speed} {w:8s} {'OK ' if hit else 'BAD'} " + " ".join(f"{x}:{q:.2f}" for x, q in zip(fam, p)))
    sil = score_words(lang, np.zeros(16000, np.float32), families(name)[0])
    noise = score_words(lang, (np.random.default_rng(0).standard_normal(16000) * 0.02).astype(np.float32), families(name)[0])
    print(f"== {lang}: {ok}/{n} correct word wins with p>=0.5; median margin {np.median(margins):.2f}; "
          f"median {np.median(times):.0f} ms per family; silence {sil}; noise {noise}")
    total[lang] = (ok, n)
print("SUMMARY", total)
