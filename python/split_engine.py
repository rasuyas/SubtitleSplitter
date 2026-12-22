#!/usr/bin/env python3
"""
Subtitle Splitter engine
------------------------
Splits selected SRT captions into balanced cues / line breaks obeying max words
and max letters per line, with word-accurate timing via:
  1. Local cached faster-whisper model (aligned or rhythm-anchored)
  2. Audio voiced-envelope timing (numpy RMS)
  3. Syllable-weighted even fallback

Usage:
  python split_engine.py --list-cached
  python split_engine.py --self-test
  python split_engine.py job.json
"""
import argparse
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import unicodedata
from difflib import SequenceMatcher

import numpy as np

NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
SR = 16000
PAD = 0.25  # seconds of audio read around each cue
WINDOW = 30.0  # Whisper always processes 30 s at a time, so neighbouring cues share one run
MATCH = 0.55  # from this similarity on, the heard words are the caption's words
CJK = re.compile(r"[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]")
SENT_END = re.compile(r"[.!?\u3002\uff01\uff1f\u2026]+[\"'\u201d\u2019)\]]*$")
CLAUSE_END = re.compile(r"[,;:\u2014\u2013\u3001\uff0c]+[\"'\u201d\u2019)\]]*$")

MODEL_REPOS = {
    "large-v3-turbo": [
        "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
        "deepdml/faster-whisper-large-v3-turbo-ct2",
        "Systran/faster-whisper-large-v3-turbo",
    ],
    "large-v3": ["Systran/faster-whisper-large-v3"],
    "distil-large-v3": ["Systran/faster-distil-whisper-large-v3"],
    "medium": ["Systran/faster-whisper-medium"],
    "small": ["Systran/faster-whisper-small"],
    "base": ["Systran/faster-whisper-base"],
}


def log(msg):
    print("LOG " + str(msg), flush=True)


def progress(x):
    print("PROGRESS %.4f" % max(0.0, min(1.0, x)), flush=True)


# ----------------------------------------------------------------- SRT / text
def parse_ts(s):
    s = s.strip().replace(",", ".")
    h, m, r = s.split(":")
    return int(h) * 3600 + int(m) * 60 + float(r)


def fmt_ts(sec):
    ms = int(round(max(0.0, sec) * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return "%02d:%02d:%02d,%03d" % (h, m, s, ms)


def parse_srt(path):
    with open(path, "r", encoding="utf-8-sig", errors="replace") as f:
        raw = f.read().replace("\r\n", "\n")
    caps = []
    for block in re.split(r"\n\s*\n", raw.strip()):
        lines = [l for l in block.split("\n") if l.strip() != ""]
        idx = next((i for i, l in enumerate(lines) if "-->" in l), None)
        if idx is None:
            continue
        a, b = lines[idx].split("-->")[:2]
        try:
            s, e = parse_ts(a), parse_ts(b.split()[0])
        except Exception:
            continue
        raw_text = "\n".join(lines[idx + 1 :]).strip()
        clean = re.sub(r"<[^>]+>|\{\\[^}]*\}", "", raw_text)
        clean = re.sub(r"\s+", " ", clean).strip()
        if clean and e > s:
            caps.append({"start": s, "end": e, "text": clean, "raw": raw_text})
    return caps


def write_srt(path, cues):
    blocks = []
    for i, c in enumerate(cues, 1):
        blocks.append("%d\n%s --> %s\n%s\n" % (i, fmt_ts(c["start"]), fmt_ts(c["end"]), c["text"]))
    with open(path, "w", encoding="utf-8-sig") as f:
        f.write("\n".join(blocks))


def norm(w):
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", w).lower())


def joiner(text):
    """What goes between tokens: nothing for text written without spaces (Japanese, Chinese)."""
    return "" if " " not in text and len(CJK.findall(text)) > 0.6 * len(text) else " "


def tokenize(text):
    return [t for t in text.split(" ") if t] if joiner(text) else list(text)


def weight(tok):
    t = norm(tok)
    if not t:
        return 0.3
    cj = len(CJK.findall(t))
    if cj:
        return cj + 0.3
    syl = len(re.findall(r"[aeiouy]+", t))
    return max(1, syl) + 0.3


# ------------------------------------------------------- local Whisper cache
def hf_hub_dirs():
    dirs = []
    for env in ("HUGGINGFACE_HUB_CACHE", "HF_HUB_CACHE"):
        v = os.environ.get(env)
        if v:
            dirs.append(v)
    hf_home = os.environ.get("HF_HOME")
    if hf_home:
        dirs.append(os.path.join(hf_home, "hub"))
    dirs.append(os.path.join(os.path.expanduser("~"), ".cache", "huggingface", "hub"))
    seen, out = set(), []
    for d in dirs:
        nd = os.path.normcase(os.path.abspath(d))
        if nd not in seen and os.path.isdir(d):
            seen.add(nd)
            out.append(d)
    return out


def _snapshot_path(model_dir):
    snaps_root = os.path.join(model_dir, "snapshots")
    if not os.path.isdir(snaps_root):
        return None
    ref_main = os.path.join(model_dir, "refs", "main")
    candidates = []
    if os.path.isfile(ref_main):
        try:
            rev = open(ref_main, "r", encoding="utf-8").read().strip()
            if rev:
                candidates.append(os.path.join(snaps_root, rev))
        except Exception:
            pass
    try:
        for name in os.listdir(snaps_root):
            p = os.path.join(snaps_root, name)
            if p not in candidates:
                candidates.append(p)
    except Exception:
        pass
    for p in candidates:
        if os.path.isfile(os.path.join(p, "model.bin")):
            return p
    return None


def list_cached_models(hub_dirs=None):
    found = []
    for hub in (hub_dirs if hub_dirs is not None else hf_hub_dirs()):
        try:
            entries = sorted(os.listdir(hub))
        except Exception:
            continue
        for entry in entries:
            if not entry.startswith("models--") or "whisper" not in entry.lower():
                continue
            snap = _snapshot_path(os.path.join(hub, entry))
            if not snap:
                continue
            repo = entry[len("models--") :].replace("--", "/", 1)
            short = repo.split("/", 1)[-1]
            short = re.sub(r"^faster-(distil-)?whisper-", r"\1", short)
            found.append({"name": short, "repo": repo, "path": snap})
    return found


def find_cached_model(name, hub_dirs=None):
    if not name:
        return None
    if os.path.isdir(name) and os.path.isfile(os.path.join(name, "model.bin")):
        return name
    cached = list_cached_models(hub_dirs)
    low = name.strip().lower()
    # 1. Exact repo match
    for c in cached:
        if c["repo"].lower() == low:
            return c["path"]
    # 2. Known repo aliases
    for repo in MODEL_REPOS.get(low, []):
        for c in cached:
            if c["repo"].lower() == repo.lower():
                return c["path"]
    # 3. Exact short name match (e.g. "small", "large-v3", "large-v3-turbo")
    for c in cached:
        if c["name"].lower() == low:
            return c["path"]
    return None


# ----------------------------------------------------------------- audio I/O
def read_audio(ffmpeg, src, src_start, dur):
    cmd = [
        ffmpeg, "-v", "error",
        "-ss", "%.3f" % max(0.0, src_start),
        "-t", "%.3f" % dur,
        "-i", src, "-vn", "-ac", "1", "-ar", str(SR), "-f", "s16le", "-",
    ]
    pcm = subprocess.run(cmd, check=True, stdout=subprocess.PIPE, creationflags=NOWIN).stdout
    return np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0


def overlap(c, a, b):
    return min(b, c["end"]) - max(a, c["start"])


def retimed(c):
    return abs(c.get("speed", 1) - 1) > 0.0001


def track_audio(ffmpeg, clips, a, b):
    """One track as it plays from a to b on the timeline, silent where no usable clip plays. None if all silent."""
    out = np.zeros(int((b - a) * SR) + 1, np.float32)
    for c in clips:
        dur = overlap(c, a, b)
        if dur < 0.01 or retimed(c):
            continue
        s = max(a, c["start"])
        try:
            pcm = read_audio(ffmpeg, c["path"], c["in"] + s - c["start"], dur)
        except Exception as ex:
            log("Could not read audio of %s (%s)" % (os.path.basename(c["path"]), ex))
            continue
        i = int((s - a) * SR)
        pcm = pcm[: len(out) - i]
        out[i : i + len(pcm)] = pcm
    return out if out.any() else None


# --------------------------------------------------------------- word timing
def _spread_interval(wts, t0, t1):
    tot = sum(wts) or 1.0
    acc, out_s, out_e = 0.0, [], []
    span = max(0.0, t1 - t0)
    for w in wts:
        s = t0 + span * acc / tot
        acc += w
        e = t0 + span * acc / tot
        out_s.append(s)
        out_e.append(e)
    return out_s, out_e


def fill_gaps(starts, ends, wts, t0, t1):
    n = len(starts)
    known = [i for i, v in enumerate(starts) if v is not None]
    if not known:
        return _spread_interval(wts, t0, t1)
    i0 = known[0]
    if i0 > 0:
        ss, ee = _spread_interval(wts[:i0], t0, starts[i0])
        starts[:i0], ends[:i0] = ss, ee
    for a, b in zip(known, known[1:] + [None]):
        if b is None:
            idx = list(range(a + 1, n))
            g0, g1 = ends[a], max(ends[a], t1)
        else:
            idx = list(range(a + 1, b))
            g0, g1 = ends[a], max(ends[a], starts[b])
        if not idx:
            continue
        ss, ee = _spread_interval([wts[i] for i in idx], g0, g1)
        for k, i in enumerate(idx):
            starts[i], ends[i] = ss[k], ee[k]
    return starts, ends


def mode_aligned(toks, spoken, t0, t1):
    a = [norm(t) for t in toks]
    b = [norm(w[2]) for w in spoken]
    wts = [weight(t) for t in toks]
    starts, ends = [None] * len(toks), [None] * len(toks)
    for tag, i1, i2, j1, j2 in SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                starts[i1 + k] = spoken[j1 + k][0]
                ends[i1 + k] = spoken[j1 + k][1]
        elif tag == "replace":
            ta, tb = spoken[j1][0], spoken[j2 - 1][1]
            ss, ee = _spread_interval(wts[i1:i2], ta, max(ta, tb))
            starts[i1:i2], ends[i1:i2] = ss, ee
    return fill_gaps(starts, ends, wts, t0, t1)


def mode_anchored(toks, spoken):
    sw = [weight(w[2]) for w in spoken]
    st = sum(sw) or 1.0
    pts, acc = [], 0.0
    for w, x in zip(spoken, sw):
        pts.append((acc / st, w[0], (acc + x) / st, w[1]))
        acc += x

    def t_of(f):
        for fs, ts, fe, te in pts:
            if f <= fe + 1e-9:
                return ts + (te - ts) * ((f - fs) / (fe - fs) if fe > fs else 0.0)
        return pts[-1][3]

    cw = [weight(t) for t in toks]
    ct = sum(cw) or 1.0
    acc, out_s, out_e = 0.0, [], []
    for x in cw:
        out_s.append(t_of(acc / ct))
        acc += x
        out_e.append(t_of(acc / ct))
    return out_s, out_e


def voiced_mask(wav):
    hop = 160  # 10 ms @ 16 kHz
    n = len(wav) // hop
    if n < 10:
        return None
    fr = wav[: n * hop].reshape(n, hop)
    db = 20 * np.log10(np.sqrt((fr ** 2).mean(1)) + 1e-6)
    real = db > -100  # gaps between clips are pure digital silence, not the noise floor
    if not real.any():
        return None
    lo, hi = np.percentile(db[real], 10), np.percentile(db[real], 95)
    if hi - lo >= 8:
        v = real & (db > lo + 0.3 * (hi - lo))
    elif real.all():
        return None
    else:
        v = real
    vv = v.copy()
    i = 0
    while i < n:
        if not v[i]:
            j = i
            while j < n and not v[j]:
                j += 1
            if 0 < i and j < n and (j - i) < 12:
                vv[i:j] = True
            i = j
        else:
            i += 1
    return vv if vv.mean() >= 0.05 else None


def mode_voiced(toks, wav, t0, t1, wav_t0):
    vv = voiced_mask(wav)
    if vv is None:
        return None
    times = wav_t0 + (np.arange(len(vv)) + 0.5) * 0.01
    vt = times[(times >= t0) & (times <= t1) & vv]
    if len(vt) < 10:
        return None
    cw = [weight(t) for t in toks]
    ct = sum(cw) or 1.0
    acc, out_s, out_e = 0.0, [], []
    for x in cw:
        i0 = min(len(vt) - 1, int(len(vt) * acc / ct))
        acc += x
        i1 = min(len(vt) - 1, max(i0, int(len(vt) * acc / ct)))
        out_s.append(float(vt[i0]))
        out_e.append(float(vt[i1]) + 0.01)
    return out_s, out_e


class WhisperAligner:
    def __init__(self, cfg):
        self.model = None
        if not cfg.get("enabled", True):
            return
        name = cfg.get("model", "large-v3-turbo")
        try:
            from faster_whisper import WhisperModel
        except Exception as ex:
            log("faster-whisper unavailable (%s) - using audio/even timing" % ex)
            return

        dev = cfg.get("device", "auto")
        local_only = cfg.get("localOnly", True)
        cached_path = find_cached_model(name)

        targets = []
        if cached_path:
            log("Found cached local Whisper model: %s" % cached_path)
            targets.append((cached_path, True))
        elif not local_only:
            targets.append((name, False))
            for repo in MODEL_REPOS.get(name.lower(), []):
                targets.append((repo, False))

        dev_pairs = [("cuda", "float16"), ("cpu", "int8")] if dev == "auto" else [
            ("cuda", "float16") if dev == "cuda" else ("cpu", "int8")
        ]
        last_err = "not in the local cache"
        for tgt, lonly in targets:
            for d, ct in dev_pairs:
                try:
                    self.model = WhisperModel(tgt, device=d, compute_type=ct, local_files_only=lonly)
                    src_tag = "cached" if lonly else "downloaded"
                    log("Whisper ready (%s, %s, %s): %s" % (src_tag, d, ct, tgt))
                    return
                except Exception as ex:
                    last_err = ex
        log("Could not load Whisper model '%s' (%s) - falling back to audio/even timing" % (name, last_err))

    def words(self, audio, lang):
        segs, info = self.model.transcribe(
            audio,
            language=(None if lang in (None, "", "auto") else lang),
            word_timestamps=True,
            vad_filter=True,
            beam_size=5,
            condition_on_previous_text=False,
        )
        out = []
        for sg in segs:
            for w in (sg.words or []):
                txt = w.word.strip()
                if txt:
                    out.append((w.start, w.end, txt))
        return out, info.language


# -------------------------------------------------------- splitting & timing
def _fits(g, mw, mc, sep):
    return (not mw or len(g) <= mw) and (not mc or len(sep.join(g)) <= mc)


def _split_n(s, n, sep):
    if n <= 1:
        return [s]
    cum = [0]
    for t in s:
        cum.append(cum[-1] + len(t) + len(sep))
    total, cuts, prev = cum[-1], [], 0
    for k in range(1, n):
        target = total * k / n
        best, best_score = None, None
        for i in range(prev + 1, len(s) - (n - k) + 1):
            d = abs(cum[i] - target)
            # Soft bonus for breaking right after a clause punctuation token
            if CLAUSE_END.search(s[i - 1]):
                d -= 6.0
            if best_score is None or d < best_score:
                best, best_score = i, d
        cuts.append(best)
        prev = best
    out, a = [], 0
    for c in cuts + [len(s)]:
        out.append(s[a:c])
        a = c
    return out


def _balanced(s, mw, mc, sep):
    n = 1
    if mw:
        n = max(n, math.ceil(len(s) / mw))
    if mc:
        n = max(n, math.ceil(len(sep.join(s)) / mc))
    n = min(n, len(s))
    while True:
        groups = _split_n(s, n, sep)
        if n >= len(s) or all(_fits(g, mw, mc, sep) for g in groups):
            return groups
        n += 1


def chunk_tokens(toks, mw, mc, sep=" "):
    if not mw and not mc:
        return [toks]
    sentences, cur = [], []
    for t in toks:
        cur.append(t)
        if SENT_END.search(t):
            sentences.append(cur)
            cur = []
    if cur:
        sentences.append(cur)
    pieces = []
    for sn in sentences:
        pieces += [sn] if _fits(sn, mw, mc, sep) else _balanced(sn, mw, mc, sep)
    out, cur = [], []
    for p in pieces:
        if cur and _fits(cur + p, mw, mc, sep):
            cur = cur + p
        else:
            if cur:
                out.append(cur)
            cur = p
    if cur:
        out.append(cur)
    return out


def _normalize_word_bounds(starts, ends, t0, t1):
    fixed_s, fixed_e = [], []
    prev = t0
    for s, e in zip(starts, ends):
        s = min(max(s, prev), max(t0, t1 - 0.04))
        e = min(max(e, s + 0.03), t1)
        fixed_s.append(s)
        fixed_e.append(e)
        prev = min(e, t1 - 0.02)
    return fixed_s, fixed_e


def split_cue(cue, mw, mc, lines_per_cue, word_timing=None):
    toks = tokenize(cue["text"])
    if not toks:
        return []
    sep = joiner(cue["text"])
    line_groups = chunk_tokens(toks, mw, mc, sep)
    lpc = max(1, int(lines_per_cue or 1))
    cue_batches = [line_groups[i : i + lpc] for i in range(0, len(line_groups), lpc)]

    if len(cue_batches) == 1:
        text = "\n".join(sep.join(g) for g in cue_batches[0])
        return [{"start": cue["start"], "end": cue["end"], "text": text}]

    if word_timing is None:
        starts, ends = _spread_interval([weight(t) for t in toks], cue["start"], cue["end"])
    else:
        starts, ends = word_timing

    starts, ends = _normalize_word_bounds(starts, ends, cue["start"], cue["end"])
    out = []
    a = 0
    for bi, batch in enumerate(cue_batches):
        cnt = sum(len(g) for g in batch)
        b = a + cnt
        s0 = cue["start"] if bi == 0 else starts[a]
        if bi == len(cue_batches) - 1:
            e0 = cue["end"]
        else:
            w_end = ends[b - 1]
            nxt_s = starts[b]
            if nxt_s > w_end + 0.04:
                e0 = min(nxt_s, w_end + 0.06)
            else:
                e0 = nxt_s
            e0 = max(e0, s0 + 0.08)
        out.append({
            "start": s0,
            "end": max(e0, s0 + 0.08),
            "text": "\n".join(sep.join(g) for g in batch),
        })
        a = b
    return out


def cue_timings(caps, need, clips, ff, wh, lang):
    """Word times {cue index: (starts, ends)} from audio. Cues without usable audio are left out."""
    timings, last = {}, None
    tracks = sorted({c["track"] for c in clips})
    batches = []
    for i in sorted(need, key=lambda i: caps[i]["start"]):
        if batches and caps[i]["end"] - caps[batches[-1][0]]["start"] + 2 * PAD <= WINDOW:
            batches[-1].append(i)
        else:
            batches.append([i])

    for bn, batch in enumerate(batches):
        g0 = max(0.0, caps[batch[0]]["start"] - PAD)
        g1 = max(caps[i]["end"] for i in batch) + PAD
        cache = {}

        def audio(t):
            if t not in cache:
                cache[t] = track_audio(ff, [c for c in clips if c["track"] == t], g0, g1)
            return cache[t]

        # Voice and music sit on different tracks: keep, per cue, the track whose words match the caption best.
        heard = {}
        if wh and wh.model is not None:
            for t in sorted(tracks, key=lambda t: t != last):
                if audio(t) is None:
                    continue
                try:
                    words, dl = wh.words(audio(t), lang)
                except Exception as ex:
                    log("Whisper failed (%s) - using audio timing" % ex)
                    continue
                for i in batch:
                    c = caps[i]
                    sp = [(a + g0, b + g0, w) for a, b, w in words
                          if c["start"] - 0.08 <= g0 + (a + b) / 2 <= c["end"] + 0.08]
                    sim = SequenceMatcher(None, norm(c["text"]), norm("".join(w[2] for w in sp))).ratio() if sp else 0.0
                    if sim > (heard[i][0] if i in heard else 0.0):
                        heard[i] = (sim, sp, t, dl)
                if all(i in heard and heard[i][0] >= MATCH for i in batch):
                    break
            if heard:
                top = max(heard.values(), key=lambda h: h[0])
                if top[0] >= MATCH:
                    last = top[2]

        for i in batch:
            c, toks = caps[i], tokenize(caps[i]["text"])
            t0, t1 = c["start"], c["end"]
            sim, sp, _, dl = heard.get(i, (0.0, None, None, ""))
            if sp and sim >= MATCH:
                timings[i] = mode_aligned(toks, sp, t0, t1)
                how = "aligned, %s sim=%.2f" % (dl, sim)
            elif any(retimed(k) and overlap(k, t0, t1) > 0.05 for k in clips):
                how = "even, clip speed is not 100%"
            elif sp:
                timings[i] = mode_anchored(toks, sp)
                how = "anchored, %s sim=%.2f" % (dl, sim)
            else:
                how = "even"
                # shortcut: loudness cannot tell voice from music, mute music tracks when Whisper is off
                played = {t: sum(max(0.0, overlap(k, t0, t1)) for k in clips if k["track"] == t) for t in tracks}
                for t in sorted(tracks, key=lambda t: (t != last, -round(played[t], 2))):
                    if played[t] <= 0.05 or audio(t) is None:
                        continue
                    k0 = max(0, int((t0 - PAD - g0) * SR))
                    vt = mode_voiced(toks, audio(t)[k0 : int((t1 + PAD - g0) * SR)], t0, t1, g0 + k0 / SR)
                    if vt:
                        timings[i], how = vt, "voiced"
                        break
            log("Cue %d [%s]: %s" % (i + 1, how, c["text"][:45]))
        progress((bn + 1) / len(batches))
    return timings


def time_and_split(job):
    caps = parse_srt(job["srt"])
    mw = int(job.get("maxWords", 5) or 0)
    mc = int(job.get("maxLetters", 32) or 0)
    lpc = int(job.get("linesPerCue", 1) or 1)
    selected = set(job.get("selectedIndices", list(range(len(caps)))))
    keep_unselected = bool(job.get("keepUnselected", True))
    clips = job.get("clips") or []
    whisper = job.get("whisper") or {}

    line_cnt = {i: len(chunk_tokens(tokenize(c["text"]), mw, mc, joiner(c["text"])))
                for i, c in enumerate(caps) if i in selected}
    need = [i for i, n in line_cnt.items() if n > lpc]
    timings = {}
    if need and clips:
        timings = cue_timings(caps, need, clips, job.get("ffmpeg", "ffmpeg"), WhisperAligner(whisper),
                              whisper.get("language", "auto"))
    elif need:
        log("No timeline audio - using even timing")

    out_cues = []
    stats = {"splitInput": len(need), "splitOutput": 0}
    for idx, c in enumerate(caps):
        # An unselected cue, or one that is and stays a single line, keeps its text and tags as they are.
        if idx not in selected or (line_cnt[idx] == 1 and "\n" not in c["raw"]):
            if idx in selected or keep_unselected:
                out_cues.append({"start": c["start"], "end": c["end"], "text": c["raw"]})
            continue
        res = split_cue(c, mw, mc, lpc, timings.get(idx))
        out_cues.extend(res)
        if line_cnt[idx] > lpc:
            stats["splitOutput"] += len(res)

    # Guarantee strictly non-overlapping monotonic cues
    out_cues.sort(key=lambda x: (x["start"], x["end"]))
    for i in range(len(out_cues)):
        if out_cues[i]["end"] < out_cues[i]["start"] + 0.08:
            out_cues[i]["end"] = out_cues[i]["start"] + 0.08
    for i in range(len(out_cues) - 1):
        if out_cues[i]["end"] > out_cues[i + 1]["start"]:
            out_cues[i]["end"] = max(out_cues[i]["start"] + 0.04, out_cues[i + 1]["start"])
            if out_cues[i + 1]["start"] < out_cues[i]["end"]:
                out_cues[i + 1]["start"] = out_cues[i]["end"]
                if out_cues[i + 1]["end"] < out_cues[i + 1]["start"] + 0.04:
                    out_cues[i + 1]["end"] = out_cues[i + 1]["start"] + 0.04

    write_srt(job["outSrt"], out_cues)
    stats["totalOut"] = len(out_cues)
    progress(1.0)
    print("RESULT " + json.dumps({"outSrt": job["outSrt"], "stats": stats}), flush=True)


# ----------------------------------------------------------------- self-test
def run_self_test():
    with tempfile.TemporaryDirectory(prefix="ss_test_") as tmp:
        # 1. Local cache detection
        snap = os.path.join(tmp, "models--mobiuslabsgmbh--faster-whisper-large-v3-turbo", "snapshots", "abc123")
        os.makedirs(snap)
        open(os.path.join(snap, "model.bin"), "wb").close()
        assert find_cached_model("large-v3-turbo", [tmp]) == snap
        assert find_cached_model("large-v3", [tmp]) is None

        # 2. Chunking respects max words & max letters & long single words
        toks = tokenize("Hello world, this is a very long subtitle line to split cleanly.")
        groups = chunk_tokens(toks, 4, 24)
        assert len(groups) >= 3
        assert all(len(g) <= 4 and len(" ".join(g)) <= 24 for g in groups)
        assert chunk_tokens(tokenize("Supercalifragilisticexpialidocious ok"), 4, 10)[0] == ["Supercalifragilisticexpialidocious"]

        # 3. Cue splitting 1-line & 2-line + monotonic timing
        cue = {"start": 1.0, "end": 5.0, "text": "One two three four five six seven eight nine ten"}
        cues1 = split_cue(cue, 4, 24, 1)
        assert len(cues1) >= 3
        assert abs(cues1[0]["start"] - 1.0) < 1e-6 and abs(cues1[-1]["end"] - 5.0) < 1e-6
        for a, b in zip(cues1, cues1[1:]):
            assert a["start"] < a["end"] <= b["start"]

        cues2 = split_cue(cue, 4, 24, 2)
        assert len(cues2) == math.ceil(len(cues1) / 2)
        assert "\n" in cues2[0]["text"]

        # 4. SRT round-trip
        srt_p = os.path.join(tmp, "test.srt")
        write_srt(srt_p, cues2)
        parsed = parse_srt(srt_p)
        assert len(parsed) == len(cues2)
    print("SELF-TEST OK")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("job", nargs="?")
    ap.add_argument("--list-cached", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()

    if args.self_test:
        run_self_test()
        return
    if args.list_cached:
        print(json.dumps(list_cached_models()), flush=True)
        return
    if not args.job:
        ap.error("Provide job.json, --list-cached, or --self-test")

    with open(args.job, "r", encoding="utf-8") as f:
        job = json.load(f)
    time_and_split(job)


if __name__ == "__main__":
    main()
