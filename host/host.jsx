// Subtitle Splitter - ExtendScript host (Premiere Pro)
var SS_TICKS = 254016000000;

function ssJ(o) {
  if (o === null || o === undefined) return "null";
  var t = typeof o, i, a;
  if (t === "number") return isFinite(o) ? String(o) : "null";
  if (t === "boolean") return o ? "true" : "false";
  if (t === "string") {
    return '"' + o.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t") + '"';
  }
  if (o instanceof Array) {
    a = [];
    for (i = 0; i < o.length; i++) a.push(ssJ(o[i]));
    return "[" + a.join(",") + "]";
  }
  a = [];
  for (i in o) if (o.hasOwnProperty(i)) a.push(ssJ(i) + ":" + ssJ(o[i]));
  return "{" + a.join(",") + "}";
}

function ssSecs(t) { try { return t.seconds; } catch (e) { return null; } }

function ss_scan() {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return ssJ({ error: "No active sequence. Click the timeline first." });
    var end = parseFloat(seq.end) / SS_TICKS; // seq.end is a string of ticks
    var info = { name: String(seq.name), seqId: String(seq.sequenceID), clips: [], warnings: [] };

    var t, c, trk, clip, p, speed;
    for (t = 0; t < seq.audioTracks.numTracks; t++) {
      trk = seq.audioTracks[t];
      try { if (trk.isMuted()) continue; } catch (e1) {}
      for (c = 0; c < trk.clips.numItems; c++) {
        clip = trk.clips[c];
        p = "";
        try { p = clip.projectItem.getMediaPath(); } catch (e2) {}
        if (!p) {
          info.warnings.push("A" + (t + 1) + " clip '" + clip.name + "' has no media path - skipped");
          continue;
        }
        speed = 1;
        try { speed = clip.isSpeedReversed() ? -1 : clip.getSpeed(); } catch (e5) {}
        info.clips.push({
          speed: speed,
          track: t,
          start: clip.start.seconds,
          end: clip.end.seconds,
          "in": clip.inPoint.seconds,
          path: String(p)
        });
      }
    }

    var a = null, b = null;
    try { a = ssSecs(seq.getInPointAsTime()); b = ssSecs(seq.getOutPointAsTime()); } catch (e3) {}
    info.hasInOut = (a !== null && b !== null && b > a && !(a < 0.001 && b >= end - 0.001));
    info.inSec = a;
    info.outSec = b;

    var sel = [], s0 = null, s1 = null, i;
    try { sel = seq.getSelection(); } catch (e4) {}
    for (i = 0; i < sel.length; i++) {
      var s = ssSecs(sel[i].start), e = ssSecs(sel[i].end);
      if (s === null || e === null) continue;
      if (s0 === null || s < s0) s0 = s;
      if (s1 === null || e > s1) s1 = e;
    }
    info.selStart = s0;
    info.selEnd = s1;
    return ssJ(info);
  } catch (err) {
    return ssJ({ error: String(err) });
  }
}

function ssNormPath(p) { return String(p).replace(/\\/g, "/").toLowerCase(); }

function ssFindItem(bin, target) {
  if (!bin || !bin.children) return null;
  for (var i = 0; i < bin.children.numItems; i++) {
    var ch = bin.children[i];
    if (ch.type === ProjectItemType.BIN) {
      var r = ssFindItem(ch, target);
      if (r) return r;
    } else {
      try { if (ssNormPath(ch.getMediaPath()) === target) return ch; } catch (e) {}
    }
  }
  return null;
}

function ss_importCaptions(srtPath, seqId) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return ssJ({ error: "No active sequence." });
    if (String(seq.sequenceID) !== seqId) return ssJ({ error: "The active sequence changed during the run, so nothing was imported. Import the saved SRT into the right sequence." });
    var bin = app.project.getInsertionBin();
    app.project.importFiles([srtPath], true, bin, false);
    var norm = ssNormPath(srtPath);
    var item = ssFindItem(bin, norm) || ssFindItem(app.project.rootItem, norm);
    if (!item) return ssJ({ error: "Imported SRT, but could not locate it in project. Drag onto timeline: " + srtPath });

    var t = new Time();
    t.seconds = 0;
    var attempts = [
      function () { return seq.createCaptionTrack(item, t, Sequence.CAPTION_FORMAT_SUBTITLE); },
      function () { return seq.createCaptionTrack(item, 0, Sequence.CAPTION_FORMAT_SUBTITLE); },
      function () { return seq.createCaptionTrack(item, 0); }
    ];
    var lastErr = "";
    for (var i = 0; i < attempts.length; i++) {
      try {
        if (attempts[i]() !== false) return ssJ({ ok: true });
        lastErr = "Premiere returned false";
      } catch (e) {
        lastErr = String(e);
      }
    }
    return ssJ({ error: "SRT imported into project, but createCaptionTrack failed (" + lastErr + "). Drag it onto the timeline manually." });
  } catch (err) {
    return ssJ({ error: String(err) });
  }
}
