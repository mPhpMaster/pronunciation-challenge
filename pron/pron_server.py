"""Local pronunciation checker for the Windows app (started by electron/main.js).

Uses Pronunciada (https://github.com/moglearn/pronunciada, Apache-2.0; ZIPA model CC BY 4.0):
it hears the *sounds* in a clip and gives, for a given word, the probability that a human rater
would accept the clip as that word. The game sends one beat of audio and the round's look-alike
words (cat, hat, bat, rat) and gets one probability per word back.

POST /score?lang=en&words=cat|hat|bat   body: float32 little-endian mono samples at 16 kHz
  -> {"probs": [0.91, 0.12, 0.08], "ms": 41}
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


def score_words(lang: str, wav: np.ndarray, words: list[str]) -> list[float]:
    s = scorer(lang)
    out = []
    for w in words:
        try:
            out.append(round(float(s.score(wav, w).prob), 4))
        except Exception as e:  # a word the text front-end cannot read: never a match
            print(f"score {w!r} failed: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
            out.append(0.0)
    return out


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
            probs = score_words(lang, wav, words)
        except Exception as e:
            return self._send(500, {"error": f"{type(e).__name__}: {e}"})
        self._send(200, {"probs": probs, "ms": round((time.perf_counter() - t0) * 1000)})

    def log_message(self, fmt, *args):  # keep the app log short
        pass


def warm(lang: str) -> None:
    t = np.arange(16000) / 16000.0
    tone = (0.2 * np.sin(np.pi * t) * np.sin(2 * np.pi * 220 * t)).astype(np.float32)
    score_words(lang, tone, ["cat" if lang == "en" else "곰"])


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
