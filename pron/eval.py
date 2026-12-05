"""Offline check of the pronunciation checker on synthetic speech (CI, Linux, espeak-ng).

For every word family in lib/sets.ts and the "Don't read" colors: say each word with espeak-ng and match the clip
against its family; also a word from another family, silence and noise (must be rejected).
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
from pron_server import match_words  # noqa: E402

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


COLORS = ["red", "yellow", "blue", "green", "pink", "orange", "purple"]

for lang, name, voice in (("en", "EN", "en-us"), ("en", "COLORS", "en-us")):
    fams = [COLORS] if name == "COLORS" else families(name)
    good_gap, wrong_gap, rej_gap, times = [], [], [], []
    top = n = 0
    for fi, fam in enumerate(fams):
        for speed in (140, 190):
            for i, w in enumerate(fam):
                wav = say(w, voice, speed)
                t0 = time.perf_counter()
                r = match_words(lang, wav, fam)
                times.append((time.perf_counter() - t0) * 1000)
                best = int(np.argmax(r["post"]))
                top += best == i
                n += 1
                good_gap.append(r["gap"][i])
                print(f"{lang} {speed} {w:8s} {'OK ' if best == i else 'BAD'} gap {r['gap'][i]:.2f} "
                      + " ".join(f"{x}:{q:.2f}" for x, q in zip(fam, r["post"])))
            other = fams[(fi + 3) % len(fams)][0] if len(fams) > 1 else "window"
            r = match_words(lang, say(other, voice, speed), fam)
            wrong_gap.append(min(r["gap"]))
            print(f"{lang} {speed} other '{other}' vs {fam}: min gap {min(r['gap']):.2f}")
    rng = np.random.default_rng(0)
    for clip in (np.zeros(20000, np.float32), (rng.standard_normal(20000) * 0.02).astype(np.float32),
                 (rng.standard_normal(20000) * 0.1).astype(np.float32)):
        r = match_words(lang, clip, fams[0])
        rej_gap.append(min(r["gap"]))
    q = lambda a, p: float(np.percentile(a, p))  # noqa: E731
    print(f"== {name}: right word on top {top}/{n}; {np.median(times):.0f} ms per clip\n"
          f"   gap of the said word: median {q(good_gap, 50):.2f}, 90% {q(good_gap, 90):.2f}, max {max(good_gap):.2f}\n"
          f"   gap for a word from another family: min {min(wrong_gap):.2f}, 10% {q(wrong_gap, 10):.2f}, median {q(wrong_gap, 50):.2f}\n"
          f"   gap for silence / noise: {rej_gap}")
