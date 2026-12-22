/* Subtitle Splitter - CEP panel logic */
(function () {
  var cs = window.__adobe_cep__;
  var req = (typeof require !== "undefined") ? require : window.cep_node.require;
  var fs = req("fs"), path = req("path"), os = req("os"), cp = req("child_process");
  var mac = process.platform === "darwin";
  // apps opened from Finder get a bare PATH without Homebrew, where ffmpeg and python3 live
  if (mac) process.env.PATH = "/opt/homebrew/bin:/usr/local/bin:" + process.env.PATH;
  var venvPython = path.join(os.homedir(), "Library", "Application Support", "SubtitleSplitter", "venv", "bin", "python"); // made by install.command
  var $ = function (id) { return document.getElementById(id); };

  var scan = null, cues = [], checked = [], running = false, srtText = null;
  var FIELDS = ["srt", "maxWords", "maxLetters", "linesPerCue", "model", "lang", "device", "py", "ff", "outDir"];
  var CHECKS = ["keepUnselected", "useWhisper", "localOnly"];

  function extRoot() {
    var p = decodeURIComponent(cs.getSystemPath("extension")).replace(/^file:\/\//, "");
    if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
    return p;
  }
  function pythonCmd() {
    var v = $("py").value.trim();
    if (v && v !== "python") return v; // "python" is the field's default; macOS has no such command
    if (!mac) return "python";
    return fs.existsSync(venvPython) ? venvPython : "python3";
  }
  function evalJS(code) { return new Promise(function (res) { cs.evalScript(code, res); }); }
  function log(msg) { var el = $("log"); el.textContent += msg + "\n"; el.scrollTop = el.scrollHeight; }
  function clearLog() { $("log").textContent = ""; }
  function pct(x) { $("barFill").style.width = Math.round(Math.max(0, Math.min(1, x)) * 100) + "%"; }

  function pick(opts, cb) {
    var r = window.cep.fs.showOpenDialogEx(false, !!opts.dir, opts.title || "Select", "", opts.types || []);
    if (r && r.data && r.data.length) cb(r.data[0]);
  }

  function saveSettings() {
    var o = {};
    FIELDS.forEach(function (k) { o[k] = $(k).value; });
    CHECKS.forEach(function (k) { o[k] = $(k).checked; });
    o.scope = scopeMode();
    try { localStorage.setItem("ss.settings.v1", JSON.stringify(o)); } catch (e) {}
  }

  function loadSettings() {
    try {
      var o = JSON.parse(localStorage.getItem("ss.settings.v1") || "{}");
      // Older versions saved this default. Windows may empty Temp, so use the SRT's own folder instead.
      if (o.outDir === path.join(os.tmpdir(), "SubtitleSplitter")) o.outDir = "";
      FIELDS.forEach(function (k) { if (o[k] !== undefined && o[k] !== "") $(k).value = o[k]; });
      CHECKS.forEach(function (k) { if (o[k] !== undefined) $(k).checked = !!o[k]; });
      if (o.scope) {
        var r = document.querySelector("input[name=scope][value=" + o.scope + "]");
        if (r) r.checked = true;
      }
    } catch (e) {}
    refreshLabels();
  }

  function refreshLabels() {
    var mw = +$("maxWords").value, mc = +$("maxLetters").value;
    $("mwVal").textContent = mw ? (mw + " words") : "off";
    $("mcVal").textContent = mc ? (mc + " chars") : "off";
  }

  function scopeMode() {
    var sc = document.querySelector("input[name=scope]:checked");
    return sc ? sc.value : "all";
  }

  // null = no limit, false = a scope was chosen but the timeline has none
  function activeRange() {
    var mode = scopeMode();
    if (mode === "all") return null;
    if (mode === "sel" && scan && scan.selStart !== null && scan.selEnd !== null) return [scan.selStart, scan.selEnd];
    if (mode === "io" && scan && scan.hasInOut) return [scan.inSec, scan.outSec];
    return false;
  }

  function inRange(cue, rng) {
    if (!rng) return rng === null;
    var mid = (cue.start + cue.end) / 2;
    return mid >= rng[0] - 0.05 && mid <= rng[1] + 0.05;
  }

  function applyScopeChecks() {
    var rng = activeRange();
    checked = cues.map(function (c) { return inRange(c, rng); });
    renderCueList();
  }

  function renderCueList() {
    var box = $("cueList");
    box.innerHTML = "";
    if (!cues.length) {
      $("cueSummary").textContent = "No SRT loaded";
      return;
    }
    var mw = +$("maxWords").value, mc = +$("maxLetters").value, lpc = +$("linesPerCue").value;
    var rng = activeRange();
    var selCnt = 0, splitCnt = 0, outCnt = 0;

    cues.forEach(function (c, idx) {
      var isSel = !!checked[idx];
      var outOfScope = !inRange(c, rng);
      if (isSel) selCnt++;
      var parts = SSSplit.previewSplitCue(c.text, mw, mc, lpc);
      var willSplit = parts.length > 1 || (lpc > 1 && parts[0].indexOf("\n") >= 0);
      if (isSel && parts.length > 1) splitCnt++;
      if (isSel) outCnt += parts.length;
      else if ($("keepUnselected").checked) outCnt += 1;

      var row = document.createElement("div");
      row.className = "cue" + (outOfScope ? " out" : "");
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = isSel;
      cb.onchange = function () { checked[idx] = cb.checked; renderCueList(); box.children[idx].firstChild.focus(); };

      var meta = document.createElement("div");
      meta.className = "meta";
      var tm = document.createElement("div");
      tm.className = "tm";
      tm.textContent = "#" + (idx + 1) + " · " + SSSplit.fmtTs(c.start).slice(0, 8) + " → " + SSSplit.fmtTs(c.end).slice(0, 8) +
        (parts.length > 1 ? (" · splits into " + parts.length + " cues") : (willSplit ? " · 2-line wrap" : ""));
      var txt = document.createElement("div");
      txt.className = "txt";
      txt.textContent = c.text;
      meta.appendChild(tm);
      meta.appendChild(txt);

      if (isSel && willSplit) {
        var pv = document.createElement("div");
        pv.className = "pv";
        pv.textContent = parts.map(function (p, k) { return "[" + (k + 1) + "] " + p.replace(/\n/g, " / "); }).join("\n");
        meta.appendChild(pv);
      }

      row.appendChild(cb);
      row.appendChild(meta);
      box.appendChild(row);
    });
    var none = rng === false ? (scopeMode() === "sel" ? "No clip selected" : "No In–Out range") + " in the timeline. Set it, then scan again. " : "";
    $("cueSummary").textContent = none + selCnt + "/" + cues.length + " selected (" + splitCnt + " will split → " + outCnt + " total cues)";
  }

  function loadSrt() {
    cues = []; checked = []; srtText = null;
    var p = $("srt").value.trim();
    if (p && fs.existsSync(p)) {
      try {
        srtText = fs.readFileSync(p, "utf8");
        cues = SSSplit.parseSrt(srtText);
      } catch (e) { log("Could not read SRT: " + e.message); }
    }
    applyScopeChecks();
  }

  function checkCachedModels() {
    var py = pythonCmd();
    var script = path.join(extRoot(), "python", "split_engine.py");
    cp.execFile(py, [script, "--list-cached"], { windowsHide: true }, function (err, stdout) {
      if (err) { $("cacheInfo").textContent = "Could not query Python cache (" + err.message + ")"; return; }
      var list = [];
      try { list = JSON.parse(stdout || "[]"); } catch (e) {}
      if (!list.length) {
        $("cacheInfo").textContent = "No cached faster-whisper models found in ~/.cache/huggingface/hub.";
        return;
      }
      var names = list.map(function (m) { return m.name; });
      $("cacheInfo").textContent = "Cached locally: " + names.join(", ");
      var sel = $("model"), i;
      for (i = 0; i < sel.options.length; i++) {
        var opt = sel.options[i];
        var base = opt.value;
        opt.textContent = names.indexOf(base) >= 0 ? (base + " (cached)") : base;
      }
    });
  }

  function doScan(keepTicks) {
    return evalJS("ss_scan()").then(function (r) {
      var o;
      try { o = JSON.parse(r); } catch (e) { o = { error: "Could not talk to Premiere (" + r + ")" }; }
      if (o.error) {
        $("seqInfo").textContent = o.error;
        $("seqInfo").className = "info err";
        scan = null;
        if (!keepTicks && scopeMode() !== "all") applyScopeChecks();
        return null;
      }
      scan = o;
      var parts = [o.name, o.clips.length + " audio clip(s)"];
      if (o.selStart !== null) parts.push("selected " + o.selStart.toFixed(1) + "–" + o.selEnd.toFixed(1) + "s");
      if (o.hasInOut) parts.push("In/Out " + o.inSec.toFixed(1) + "–" + o.outSec.toFixed(1) + "s");
      $("seqInfo").textContent = parts.join(" · ");
      $("seqInfo").className = "info";
      if (o.warnings && o.warnings.length) o.warnings.forEach(log);
      if (!keepTicks && scopeMode() !== "all") applyScopeChecks();
      return o;
    });
  }

  function runSplit(createTrack) {
    if (running) return;
    var srtPath = $("srt").value.trim();
    if (!srtPath || !fs.existsSync(srtPath)) { log("Select a valid .srt file first."); return; }
    // The job names cues by position, so the list on screen must match the file.
    var nowText = null;
    try { nowText = fs.readFileSync(srtPath, "utf8"); } catch (e) { log("Could not read SRT: " + e.message); return; }
    if (nowText !== srtText) { loadSrt(); log("The SRT file changed, so the list was reloaded. Check the ticks and run again."); return; }
    var selectedIndices = [];
    checked.forEach(function (v, i) { if (v) selectedIndices.push(i); });
    if (!selectedIndices.length) { log("No cues selected."); return; }

    var outDir = $("outDir").value.trim() || path.dirname(srtPath);
    var base = path.basename(srtPath, path.extname(srtPath));
    var stamp = new Date().toISOString().replace(/\D/g, ""); // to the millisecond, so no two runs share a file
    var outSrt = path.join(outDir, base + "_split_" + stamp + ".srt");
    var jobPath = path.join(os.tmpdir(), "ss_job_" + stamp + ".json");
    // Find out now, not after minutes of audio work, that the folder cannot be written.
    try {
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(outSrt, "");
      fs.unlinkSync(outSrt);
    } catch (e) { log("Cannot write to the output folder (" + e.message + "). Choose another one under Setup."); return; }

    running = true;
    $("btnRunCreate").disabled = true;
    $("btnRunSrt").disabled = true;
    clearLog(); pct(0); saveSettings();

    var before = scan, seqId = null;
    doScan(true).then(function (sc) {
      if (!sc && createTrack) throw new Error($("seqInfo").textContent);
      if (sc && before && sc.seqId !== before.seqId) {
        applyScopeChecks();
        throw new Error("Another sequence is active than the one you scanned. Check the ticks and run again.");
      }
      if (sc) seqId = sc.seqId;
      var job = {
        srt: srtPath,
        outSrt: outSrt,
        maxWords: +$("maxWords").value,
        maxLetters: +$("maxLetters").value,
        linesPerCue: +$("linesPerCue").value,
        selectedIndices: selectedIndices,
        keepUnselected: $("keepUnselected").checked,
        clips: (sc && sc.clips) ? sc.clips : [],
        ffmpeg: $("ff").value.trim() || "ffmpeg",
        whisper: {
          enabled: $("useWhisper").checked,
          model: $("model").value,
          language: $("lang").value,
          device: $("device").value,
          localOnly: $("localOnly").checked
        }
      };
      fs.writeFileSync(jobPath, JSON.stringify(job, null, 2), "utf8");
      log("Splitting " + selectedIndices.length + " selected cue(s)...");

      return new Promise(function (resolve, reject) {
        var py = pythonCmd();
        var script = path.join(extRoot(), "python", "split_engine.py");
        var proc = cp.spawn(py, [script, jobPath], { windowsHide: true, env: Object.assign({}, process.env, { PYTHONIOENCODING: "utf-8" }) });
        var buf = "", errTail = "", result = null;
        proc.stdout.setEncoding("utf8");
        proc.stderr.setEncoding("utf8");
        proc.stdout.on("data", function (d) {
          buf += d;
          var lines = buf.split(/\r?\n/); buf = lines.pop();
          lines.forEach(function (ln) {
            if (ln.indexOf("LOG ") === 0) log(ln.slice(4));
            else if (ln.indexOf("PROGRESS ") === 0) pct(parseFloat(ln.slice(9)) || 0);
            else if (ln.indexOf("RESULT ") === 0) { try { result = JSON.parse(ln.slice(7)); } catch (e) {} }
          });
        });
        proc.stderr.on("data", function (d) { errTail = (errTail + d).slice(-1500); });
        proc.on("error", function (e) { reject(new Error("Could not start Python: " + e.message)); });
        proc.on("close", function (code) {
          try { fs.unlinkSync(jobPath); } catch (e) {}
          if (code !== 0 || !result) reject(new Error(errTail || "Engine exited with code " + code));
          else resolve(result);
        });
      });
    }).then(function (res) {
      pct(1);
      var st = res.stats || {};
      log("Done: split " + (st.splitInput || 0) + " cue(s) into " + (st.splitOutput || 0) + " (total output: " + (st.totalOut || 0) + ").");
      log("Saved SRT: " + res.outSrt);
      if (!createTrack) return;
      return evalJS("ss_importCaptions(" + JSON.stringify(res.outSrt) + "," + JSON.stringify(seqId) + ")").then(function (r) {
        var o = {}; try { o = JSON.parse(r); } catch (e) { o = { error: r }; }
        log(o.ok ? "Created new Caption Track in sequence." : ("Import note: " + o.error));
      });
    }).catch(function (e) {
      log("ERROR: " + (e.message || e));
    }).then(function () {
      running = false;
      $("btnRunCreate").disabled = false;
      $("btnRunSrt").disabled = false;
    });
  }

  // Events
  ["maxWords", "maxLetters"].forEach(function (id) {
    $(id).oninput = function () { refreshLabels(); renderCueList(); };
    $(id).onchange = saveSettings;
  });
  $("linesPerCue").onchange = function () { saveSettings(); renderCueList(); };
  $("keepUnselected").onchange = function () { saveSettings(); renderCueList(); };
  $("srt").onchange = function () { saveSettings(); loadSrt(); };
  $("py").onchange = function () { saveSettings(); checkCachedModels(); };
  ["model", "lang", "device", "ff", "outDir", "useWhisper", "localOnly"].forEach(function (id) {
    $(id).onchange = saveSettings;
  });
  document.querySelectorAll("input[name=scope]").forEach(function (r) {
    r.onchange = function () { saveSettings(); applyScopeChecks(); };
  });

  $("btnScan").onclick = function () { doScan(); };
  $("btnSrtBrowse").onclick = function () { pick({ title: "Select exported SRT", types: ["srt"] }, function (p) { $("srt").value = p; saveSettings(); loadSrt(); }); };
  $("btnOutBrowse").onclick = function () { pick({ title: "Output folder", dir: true }, function (p) { $("outDir").value = p; saveSettings(); }); };
  $("btnSelAll").onclick = function () { checked = cues.map(function () { return true; }); renderCueList(); };
  $("btnSelNone").onclick = function () { checked = cues.map(function () { return false; }); renderCueList(); };
  $("btnRunCreate").onclick = function () { runSplit(true); };
  $("btnRunSrt").onclick = function () { runSplit(false); };

  loadSettings();
  loadSrt();
  checkCachedModels();
  doScan();
})();
