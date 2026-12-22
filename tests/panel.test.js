// Runs the real main.js on a small fake page, with the real Python engine, and host.jsx on a fake timeline.
var assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), vm = require("vm");
var root = path.join(__dirname, ".."), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ss_test_"));
var TICKS = 254016000000;

function list(a) { a.numItems = a.numTracks = a.length; return a; }
function host(opt) {
  var imported = [], T = function (s) { return { seconds: s }; };
  var clip = { name: "a", start: T(0), end: T(9), inPoint: T(0), projectItem: { getMediaPath: function () { return "a.wav"; } },
    isSpeedReversed: function () { return !!opt.reversed; }, getSpeed: function () { return 1.5; } };
  var seq = { name: "s", sequenceID: "one", end: String(9 * TICKS), audioTracks: list([{ clips: list([clip]) }]),
    getInPointAsTime: function () { return T(0); }, getOutPointAsTime: function () { return T(9); }, getSelection: function () { return []; },
    createCaptionTrack: function () { return opt.create; } };
  var bin = { children: list([]) };
  var ctx = { ProjectItemType: { BIN: 2 }, Sequence: {}, Time: function () {}, app: { project: { activeSequence: seq, rootItem: bin,
    getInsertionBin: function () { return bin; },
    importFiles: function (f) { imported.push(f[0]); bin.children.push({ type: 1, getMediaPath: function () { return f[0]; } }); list(bin.children); } } } };
  vm.runInNewContext(fs.readFileSync(path.join(root, "host/host.jsx"), "utf8"), ctx);
  return { scan: function () { return JSON.parse(ctx.ss_scan()); }, imp: function (id) { return JSON.parse(ctx.ss_importCaptions("x.srt", id)); }, imported: imported };
}

var h = host({ create: true });
assert.strictEqual(h.scan().clips[0].speed, 1.5);
assert.strictEqual(h.scan().seqId, "one");
assert.strictEqual(h.scan().hasInOut, false, "In/Out over the whole sequence is no range");
assert.strictEqual(host({ reversed: true }).scan().clips[0].speed, -1);
assert(h.imp("two").error && !h.imported.length, "another sequence: import nothing");
assert(h.imp("one").ok);
assert(/returned false/.test(host({ create: false }).imp("one").error));

function srt(name, texts) {
  var p = path.join(tmp, name);
  fs.writeFileSync(p, texts.map(function (t, i) { return (i + 1) + "\n00:00:0" + i + ",000 --> 00:00:0" + (i + 1) + ",000\n" + t + "\n"; }).join("\n"));
  return p;
}

function panel(saved, scan, req, proc) {
  var els = {}, P = { scan: scan, evals: [] };
  function el() { return { value: "", checked: false, textContent: "", style: {}, options: [], children: [], focus: function () { P.focused = this; },
    appendChild: function (c) { this.children.push(c); this.firstChild = this.children[0]; }, set innerHTML(v) { this.children = []; } }; }
  P.$ = function (id) { return els[id] || (els[id] = el()); };
  var radios = ["all", "sel", "io"].map(function (v) { return { value: v, checked: v === "all" }; });
  var win = { __adobe_cep__: { getSystemPath: function () { return root; }, evalScript: function (c, cb) { P.evals.push(c); cb(JSON.stringify(/scan/.test(c) ? P.scan : { ok: true })); } } };
  var doc = { getElementById: P.$, createElement: el, querySelectorAll: function () { return radios; }, querySelector: function (q) {
    var hit = radios.filter(function (r) { return /checked/.test(q) ? r.checked : q.indexOf("=" + r.value + "]") > 0; })[0];
    if (!/checked/.test(q)) radios.forEach(function (r) { r.checked = false; });
    return hit; } };
  var store = { getItem: function () { return JSON.stringify(Object.assign({ maxWords: "2", linesPerCue: "1", py: "python" }, saved)); }, setItem: function () {} };
  var SSSplit = require(path.join(root, "client/split.js"));
  new Function("require", "window", "document", "localStorage", "SSSplit", "process", fs.readFileSync(path.join(root, "client/main.js"), "utf8"))(req || require, win, doc, store, SSSplit, proc || process);
  P.log = function () { return P.$("log").textContent; };
  P.run = function (id) { P.$(id).onclick(); return new Promise(function (res) { (function wait() { P.$(id).disabled ? setTimeout(wait, 20) : res(); })(); }); };
  return P;
}
var SCAN = { name: "s", seqId: "one", clips: [{ track: 0, start: 0, end: 9, "in": 0, speed: 1, path: "missing.wav" }], warnings: [], selStart: null, selEnd: null, hasInOut: false };
function tick() { return new Promise(function (r) { setTimeout(r, 20); }); }
function outputs() { return fs.readdirSync(tmp).filter(function (f) { return /_split_/.test(f); }); }

(async function () {
  var file = srt("a.srt", ["♪ one two three ♪", "今日は"]);

  // A scope with nothing in it selects nothing
  var p = panel({ srt: file, scope: "sel" }, SCAN);
  await tick();
  assert(/^No clip selected.* 0\/2 selected/.test(p.$("cueSummary").textContent), p.$("cueSummary").textContent);

  // Full run: symbols do not crash Python, the old Temp default is dropped, the import names its sequence
  p = panel({ srt: file, outDir: path.join(os.tmpdir(), "SubtitleSplitter") }, SCAN);
  await tick();
  await p.run("btnRunCreate");
  assert(/Created new Caption Track/.test(p.log()), p.log());
  assert(p.log().indexOf("♪ one") > 0, p.log());
  assert.strictEqual(outputs().length, 1, "saved next to the SRT");
  assert(/,"one"\)$/.test(p.evals[p.evals.length - 1]));
  assert.strictEqual(p.evals.filter(function (c) { return /scan/.test(c); }).length, 2, "scans again on run");

  // Ticking keeps keyboard focus on the same checkbox
  var box = p.$("cueList").children[1].firstChild;
  box.checked = false; box.onchange();
  assert.strictEqual(p.focused, p.$("cueList").children[1].firstChild);

  // Another sequence, or a changed SRT, stops the run
  p.scan = Object.assign({}, SCAN, { seqId: "two" });
  await p.run("btnRunSrt");
  assert(/Another sequence/.test(p.log()), p.log());
  srt("a.srt", ["one two three", "b", "c"]);
  await p.run("btnRunSrt");
  assert(/SRT file changed/.test(p.log()) && /3\/3/.test(p.$("cueSummary").textContent), p.log());
  assert.strictEqual(outputs().length, 1);

  // An output folder that cannot be made stops the run at once
  p.$("outDir").value = path.join(file, "sub");
  await p.run("btnRunSrt");
  assert(/Cannot write to the output folder/.test(p.log()), p.log());

  // macOS: Homebrew is on PATH, and the default Python is the installer's own, else python3
  var cmds = [], env = { PATH: "/usr/bin" }, home = path.join(tmp, "home"), bin = path.join(home, "Library", "Application Support", "SubtitleSplitter", "venv", "bin");
  function macPanel(py) {
    panel({ py: py }, SCAN, function (m) {
      return m === "child_process" ? { execFile: function (c) { cmds.push(c); } } : m === "os" ? { homedir: function () { return home; }, tmpdir: os.tmpdir } : require(m);
    }, { platform: "darwin", env: env });
  }
  macPanel("python");
  assert.strictEqual(env.PATH, "/opt/homebrew/bin:/usr/local/bin:/usr/bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "python"), "");
  macPanel("python"); macPanel("/my/python");
  assert.deepStrictEqual(cmds, ["python3", path.join(bin, "python"), "/my/python"]);

  fs.rmSync(tmp, { recursive: true });
  console.log("panel.test: OK");
})().catch(function (e) { console.error(e); process.exit(1); });
