"""CI check of the packaged checker: start pron-server.exe, send spoken words, expect them back."""
import json
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request

import numpy as np
import soundfile as sf

exe, clips = sys.argv[1], sys.argv[2:]
env = {**os.environ, "PRONUNCIADA_CACHE": os.path.join(os.path.dirname(exe), "cache")}
proc = subprocess.Popen([exe, "8799"], env=env, cwd=os.path.dirname(exe))
try:
    t0 = time.time()
    while True:
        try:
            urllib.request.urlopen("http://127.0.0.1:8799/health", timeout=2).read()
            break
        except Exception:
            if proc.poll() is not None or time.time() - t0 > 180:
                raise SystemExit("pron-server did not start")
            time.sleep(1)
    print(f"up after {time.time() - t0:.1f} s")
    bad = 0
    for spec in clips:  # path=lang:word1|word2|...  (the first word is the one said)
        path, rest = spec.split("=", 1)
        lang, words = rest.split(":", 1)
        wav, sr = sf.read(path, dtype="float32")
        if sr != 16000:
            raise SystemExit(f"{path}: expected 16 kHz")
        q = urllib.parse.urlencode({"lang": lang, "words": words})
        req = urllib.request.Request(f"http://127.0.0.1:8799/score?{q}", data=wav.astype("<f4").tobytes(), method="POST")
        out = json.loads(urllib.request.urlopen(req, timeout=60).read())
        ws = words.split("|")
        best = ws[int(np.argmax(out["post"]))]
        print(path, ws[0], "->", best, out)
        bad += best != ws[0]
    silent = np.zeros(16000, "<f4").tobytes()
    req = urllib.request.Request("http://127.0.0.1:8799/score?lang=en&words=cat|hat", data=silent, method="POST")
    print("silence ->", json.loads(urllib.request.urlopen(req, timeout=60).read()))
    if bad > 1:
        raise SystemExit(f"{bad} words not recognized")
finally:
    proc.kill()
