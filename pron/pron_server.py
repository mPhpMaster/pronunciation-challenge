"""Local pronunciation checker for the Windows app (started by electron/main.js).

Uses Pronunciada (https://github.com/moglearn/pronunciada, Apache-2.0; ZIPA model CC BY 4.0):
it hears the *sounds* in a clip and gives, for a given word, the probability that a human rater
would accept the clip as that word. The game sends one beat of audio and the round's look-alike
words (cat, hat, bat, rat) and gets one probability per word back.

POST /score?lang=en&words=cat|hat|bat   body: float32 little-endian mono samples at 16 kHz
  -> {"post": [0.91, 0.06, 0.03], "gap": [0.21, 0.35, 0.40], "frames": 60, "ms": 41}
GET  /health -> {"ok": true, "langs": ["en", "ko"]}
"""
import json
import sys
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer

import numpy as np
from pronunciada import Scorer

LANGS = ("en", "ko")
_scorers: dict = {}


def scorer(lang: str) -> Scorer:
    if lang not in _scorers:
        _scorers[lang] = Scorer(lang)
    return _scorers[lang]


_lat_cache: dict = {}


def _lattice(lang: str, word: str):
    key = (lang, word)
    if key not in _lat_cache:
        from pronunciada.lattice import build_lattice, slots_from_reference
        ref = scorer(lang).g2p(word)
        _lat_cache[key] = build_lattice(slots_from_reference(ref)) if ref.phones else None
    return _lat_cache[key]


def match_words(lang: str, wav: np.ndarray, words: list[str]) -> dict:
    """Which of `words` was said, from the sounds the speech model heard.

    For every word: the log-likelihood of the clip given that word's sounds (full CTC sum over
    alignments on Pronunciada's adapted posteriors). `post` is the share of each word among the
    candidates (the words compete with each other, like cat / hat / bat). `gap` is how far the
    best word is from the best sounds the model heard at all, per 20 ms frame: small when the
    clip really is one of the words, large for silence, noise or another word.
    """
    from pronunciada.align import emission_table, forward_log
    from pronunciada.audio import load_audio

    s = scorer(lang)
    wav = load_audio(np.asarray(wav, np.float32))
    lpa = s._posteriors(wav, {})[0]  # noqa: SLF001  (adapted log-posteriors, [T, V])
    T = int(lpa.shape[0])
    tab = emission_table(lpa)
    V = tab.shape[1] - 2
    free = float(tab[:, :V + 1].max(axis=1).sum())
    # frames where the model hears a sound rather than a pause: silence and hum give (almost) none
    voiced = int((tab[:, :V].max(axis=1) > tab[:, V]).sum())
    L = []
    for w in words:
        lat = _lattice(lang, w)
        L.append(float(forward_log(lat, tab)[0]) if lat is not None and T > 0 else float("-inf"))
    L = np.asarray(L)
    finite = np.isfinite(L)
    post = np.zeros(len(L))
    if finite.any():
        m = L[finite].max()
        e = np.where(finite, np.exp(L - m), 0.0)
        post = e / e.sum()
    gap = [round((free - x) / max(T, 1), 3) if np.isfinite(x) else 99.0 for x in L]
    return {"post": [round(float(p), 4) for p in post], "gap": gap, "frames": T, "voiced": voiced}


class Handler(BaseHTTPRequestHandler):
    def _send(self, code: int, obj) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/health"):
            return self._send(200, {"ok": True, "langs": list(LANGS)})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        if u.path != "/score":
            return self._send(404, {"error": "not found"})
        q = urllib.parse.parse_qs(u.query)
        lang = (q.get("lang") or ["en"])[0]
        words = [w for w in (q.get("words") or [""])[0].split("|") if w.strip()]
        if lang not in LANGS or not words:
            return self._send(400, {"error": "bad lang or words"})
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > 16000 * 4 * 30:
            return self._send(400, {"error": "bad audio"})
        wav = np.frombuffer(self.rfile.read(n), dtype="<f4").astype(np.float32)
        t0 = time.perf_counter()
        try:
            out = match_words(lang, wav, words)
        except Exception as e:
            return self._send(500, {"error": f"{type(e).__name__}: {e}"})
        out["ms"] = round((time.perf_counter() - t0) * 1000)
        self._send(200, out)

    def handle(self):  # a client that hung up early (health checks while loading) is not an error
        try:
            super().handle()
        except (ConnectionError, OSError):
            pass

    def log_message(self, fmt, *args):  # keep the app log short
        pass


def warm(lang: str) -> None:
    t = np.arange(16000) / 16000.0
    tone = (0.2 * np.sin(np.pi * t) * np.sin(2 * np.pi * 220 * t)).astype(np.float32)
    match_words(lang, tone, ["cat", "hat"] if lang == "en" else ["곰", "공"])


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    srv = HTTPServer(("127.0.0.1", port), Handler)
    for lang in LANGS:  # load the model and both languages before the player speaks
        t0 = time.perf_counter()
        warm(lang)
        print(f"pron warm {lang} {round((time.perf_counter() - t0) * 1000)} ms", file=sys.stderr, flush=True)
    print(f"pron ready on {port}", file=sys.stderr, flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
