/* Pure JS SRT + chunking helper (mirrors python/split_engine.py for instant live preview). */
(function (root) {
  var SENT = /[.!?\u3002\uff01\uff1f\u2026]+["'\u201d\u2019)\]]*$/;
  var CLAUSE = /[,;:\u2014\u2013\u3001\uff0c]+["'\u201d\u2019)\]]*$/;
  var CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g;

  function parseTs(s) {
    var p = s.trim().replace(",", ".").split(":");
    return (+p[0]) * 3600 + (+p[1]) * 60 + parseFloat(p[2]);
  }

  function fmtTs(sec) {
    var ms = Math.round(Math.max(0, sec) * 1000);
    var h = Math.floor(ms / 3600000); ms -= h * 3600000;
    var m = Math.floor(ms / 60000); ms -= m * 60000;
    var s = Math.floor(ms / 1000); ms -= s * 1000;
    function p2(n) { return (n < 10 ? "0" : "") + n; }
    return p2(h) + ":" + p2(m) + ":" + p2(s) + "," + ("00" + ms).slice(-3);
  }

  function parseSrt(raw) {
    var out = [];
    String(raw || "").replace(/^\ufeff/, "").replace(/\r\n/g, "\n").trim().split(/\n\s*\n/).forEach(function (b) {
      var lines = b.split("\n").filter(function (l) { return l.trim() !== ""; });
      var idx = -1, i;
      for (i = 0; i < lines.length; i++) if (lines[i].indexOf("-->") >= 0) { idx = i; break; }
      if (idx < 0) return;
      var parts = lines[idx].split("-->");
      var s = parseTs(parts[0]), e = parseTs(parts[1].trim().split(/\s+/)[0]);
      if (!(e > s) || isNaN(s) || isNaN(e)) return;
      var text = lines.slice(idx + 1).join(" ").replace(/<[^>]+>|\{\\[^}]*\}/g, "").replace(/\s+/g, " ").trim();
      if (text) out.push({ start: s, end: e, text: text });
    });
    return out;
  }

  function tokenize(text) {
    var t = text.split(" ").filter(Boolean);
    if (t.length === 1) {
      var m = text.match(CJK);
      if (m && m.length > 0.6 * text.length) t = Array.from(text);
    }
    return t;
  }

  function fits(g, mw, mc) { return (!mw || g.length <= mw) && (!mc || g.join(" ").length <= mc); }

  function splitN(s, n) {
    if (n <= 1) return [s];
    var cum = [0], i, k;
    for (i = 0; i < s.length; i++) cum.push(cum[cum.length - 1] + s[i].length + 1);
    var total = cum[cum.length - 1], cuts = [], prev = 0;
    for (k = 1; k < n; k++) {
      var target = total * k / n, best = null, bd = null;
      for (i = prev + 1; i < s.length - (n - k) + 1; i++) {
        var d = Math.abs(cum[i] - target);
        if (CLAUSE.test(s[i - 1])) d -= 6;
        if (bd === null || d < bd) { best = i; bd = d; }
      }
      cuts.push(best); prev = best;
    }
    var out = [], a = 0;
    cuts.concat([s.length]).forEach(function (c) { out.push(s.slice(a, c)); a = c; });
    return out;
  }

  function balanced(s, mw, mc) {
    var n = 1;
    if (mw) n = Math.max(n, Math.ceil(s.length / mw));
    if (mc) n = Math.max(n, Math.ceil(s.join(" ").length / mc));
    n = Math.min(n, s.length);
    for (;;) {
      var groups = splitN(s, n);
      if (n >= s.length || groups.every(function (g) { return fits(g, mw, mc); })) return groups;
      n++;
    }
  }

  function chunkTokens(toks, mw, mc) {
    if (!mw && !mc) return [toks];
    var sentences = [], cur = [];
    toks.forEach(function (t) { cur.push(t); if (SENT.test(t)) { sentences.push(cur); cur = []; } });
    if (cur.length) sentences.push(cur);
    var pieces = [];
    sentences.forEach(function (sn) { pieces = pieces.concat(fits(sn, mw, mc) ? [sn] : balanced(sn, mw, mc)); });
    var out = []; cur = [];
    pieces.forEach(function (p) {
      if (cur.length && fits(cur.concat(p), mw, mc)) cur = cur.concat(p);
      else { if (cur.length) out.push(cur); cur = p; }
    });
    if (cur.length) out.push(cur);
    return out;
  }

  function previewSplitCue(text, mw, mc, lpc) {
    var groups = chunkTokens(tokenize(text), mw, mc);
    var step = Math.max(1, lpc || 1), cues = [], i;
    for (i = 0; i < groups.length; i += step) {
      cues.push(groups.slice(i, i + step).map(function (g) { return g.join(" "); }).join("\n"));
    }
    return cues;
  }

  var api = { parseSrt: parseSrt, fmtTs: fmtTs, tokenize: tokenize, chunkTokens: chunkTokens, previewSplitCue: previewSplitCue };
  root.SSSplit = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : this);
