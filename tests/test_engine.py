"""Engine checks without Premiere, ffmpeg or a Whisper model. Needs node for the preview comparison."""
import json
import os
import random
import subprocess
import sys
import tempfile

import numpy as np

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, os.path.join(ROOT, "python"))
import split_engine as e

e.run_self_test()
TMP = tempfile.TemporaryDirectory()
SRT, OUT = os.path.join(TMP.name, "in.srt"), os.path.join(TMP.name, "out.srt")
logs = []
real_log, e.log = e.log, logs.append
e.progress = lambda x: None
e.print = lambda *a, **k: None  # hides the RESULT line


def clip(track, start, end, path, src_in=0, speed=1):
    return {"track": track, "start": start, "end": end, "path": path, "in": src_in, "speed": speed}


# Fake media: each file is a list of (source second, word); a word is a 0.3 s burst whose level names it.
MEDIA = {}
VOCAB = []


def fake_audio(ff, path, start, dur):
    out = np.full(int(dur * e.SR), 0.001, np.float32)
    for at, word in MEDIA[path]:
        if word not in VOCAB:
            VOCAB.append(word)
        a, b = int((at - start) * e.SR), int((at + 0.3 - start) * e.SR)
        if a >= 0:
            out[a:b] = 0.1 + VOCAB.index(word) / 100
    return out


class FakeWhisper:
    calls, broken = 0, False

    def __init__(self, cfg):
        self.model = 1 if cfg.get("enabled", True) else None

    def words(self, audio, lang):
        FakeWhisper.calls += 1
        if FakeWhisper.broken:
            raise RuntimeError("Library cublas64_12.dll is not found")
        loud = np.concatenate([[0], audio > 0.05, [0]]).astype(int)
        on, off = np.flatnonzero(np.diff(loud) == 1), np.flatnonzero(np.diff(loud) == -1)
        return [(a / e.SR, b / e.SR, VOCAB[int(round((audio[(a + b) // 2] - 0.1) * 100))]) for a, b in zip(on, off)], "en"


e.read_audio, e.WhisperAligner = fake_audio, FakeWhisper


def run(cues, clips, **job):
    e.write_srt(SRT, [{"start": a, "end": b, "text": t} for a, b, t in cues])
    logs.clear()
    FakeWhisper.calls = 0
    e.time_and_split(dict({"srt": SRT, "outSrt": OUT, "maxWords": 2, "maxLetters": 0, "clips": clips}, **job))
    return e.parse_srt(OUT)


def near(x, y):
    assert abs(x - y) < 0.05, (x, y, logs)


# Text without spaces is joined without spaces; tags survive when nothing changes
out = run([(0, 2, "今日は"), (2, 4, "<i>Short one</i>")], [], maxWords=5)
assert [c["raw"] for c in out] == ["今日は", "<i>Short one</i>"]

# Music on the first track must not win over the voice, which speaks late in the cue
MEDIA["voice"] = [(3.0, "one"), (3.4, "two"), (4.0, "three"), (4.4, "four")]
MEDIA["music"] = [(x / 2, "la") for x in range(200)]
CUE = [(1, 5, "one two three four")]
for tracks in ((0, 1), (1, 0)):
    out = run(CUE, [clip(tracks[0], 0, 60, "music"), clip(tracks[1], 0, 60, "voice")])
    near(out[1]["start"], 4.0)

# A cue across a cut hears both clips, not the removed source
MEDIA["cut"] = [(1.0, "one"), (1.4, "two"), (2.5, "removed"), (13.0, "three"), (13.4, "four")]
out = run(CUE, [clip(0, 0, 2, "cut"), clip(0, 2, 10, "cut", 12)])
near(out[1]["start"], 3.0)

# Changed clip speed: even timing, and the log says so
out = run(CUE, [clip(0, 0, 60, "voice", speed=2)])
near(out[1]["start"], e.split_cue({"start": 1, "end": 5, "text": CUE[0][2]}, 2, 0, 1)[1]["start"])
assert "speed" in logs[-1], logs

# Whisper breaking mid-run falls back to loudness, not to even timing
FakeWhisper.broken = True
out = run(CUE, [clip(0, 0, 60, "voice")])
FakeWhisper.broken = False
assert "voiced" in logs[-1], logs
assert 3.9 < out[1]["start"] < 4.3, out  # inside the second pair of words

# Neighbouring cues share one Whisper run, and each still gets its own times
MEDIA["long"] = [(i * 4 + d, w + str(i)) for i in range(10) for d, w in ((1, "a"), (1.4, "b"), (3, "c"), (3.4, "d"))]
out = run([(i * 4, i * 4 + 4, " ".join(w + str(i) for w in "abcd")) for i in range(10)], [clip(0, 0, 60, "long")])
assert FakeWhisper.calls == 2, FakeWhisper.calls
for i in range(10):
    near(out[2 * i + 1]["start"], i * 4 + 3)

# The distil model is never taken for the full one
snap = os.path.join(TMP.name, "models--Systran--faster-distil-whisper-large-v3", "snapshots", "x")
os.makedirs(snap)
open(os.path.join(snap, "model.bin"), "wb").close()
assert e.find_cached_model("large-v3", [TMP.name]) is None
assert e.find_cached_model("distil-large-v3", [TMP.name]) == snap
assert e.list_cached_models([TMP.name])[0]["name"] == "distil-large-v3"

# client/split.js previews exactly what the engine writes
random.seed(1)
words = ["a", "the", "hello,", "world.", "subtitle", "Really?", "extraordinary", "ok;", "日本語", "😀😀", "no…"]
cases = [["今日は、とても長い字幕です。分けてください", w, n, l] for w in (0, 5) for n in (0, 8) for l in (1, 2)]
for _ in range(1000):
    text = " ".join(random.choice(words) for _ in range(random.randint(1, 25)))
    cases.append([text, random.randint(0, 15), random.randint(0, 80), random.choice([1, 2])])
js = ("const s=require(process.argv[1]),c=JSON.parse(require('fs').readFileSync(0,'utf8'));"
      "console.log(JSON.stringify(c.map(x=>s.previewSplitCue(...x))))")
p = subprocess.run(["node", "-e", js, os.path.abspath(os.path.join(ROOT, "client", "split.js"))],
                   input=json.dumps(cases).encode(), stdout=subprocess.PIPE, check=True)
for case, preview in zip(cases, json.loads(p.stdout)):
    assert [c["text"] for c in e.split_cue({"start": 0, "end": 60, "text": case[0]}, *case[1:])] == preview, case

TMP.cleanup()
print("test_engine: OK")
