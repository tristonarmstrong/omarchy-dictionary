#!/usr/bin/env node
"use strict";

// Tests for scripts/omarchy-dictionary-lookup. Exercises the pure word-
// extraction logic by sourcing the script and calling extract_word in
// isolation — no X server, no IPC, no running shell required.
//
// Run:  node tests/lookup.test.js

var assert = require("assert");
var path   = require("path");
var fs     = require("fs");
var { execSync } = require("child_process");

// ── Minimal test harness ────────────────────────────────────────────────────
var _group = "";
var _pass  = 0;
var _fail  = 0;

function group(name) { _group = name; console.log("\n" + name); }
function test(name, fn) {
  try { fn(); _pass++; console.log("  \u2713 " + name); }
  catch(e) { _fail++; console.log("  \u2717 " + name); console.log("    " + e.message); }
}

// ── Load extract_word from the script. We source the script with stub
//    `wl-paste` and `omarchy-shell` on PATH so the top-level execution
//    bails out (no selection) but `extract_word` becomes available as a
//    shell function we can call via `bash -c`. ──────────────────────────────
var SCRIPT = path.join(__dirname, "..", "scripts", "omarchy-dictionary-lookup");

// `extract_word` is a pure function. Call it via bash, return stdout.
function callExtractWord(input) {
  var src = fs.readFileSync(SCRIPT, "utf8");
  // Strip the `exec` at the bottom so the script can be sourced safely
  // (no process spawn, no PATH lookup of wl-paste).
  var sourced = src
    .replace(/^word=.*$/m, "")
    .replace(/^exec.*$/m, "")
    .replace(/^set -euo pipefail$/m, "");
  // Invoke extract_word with the literal argument, capture stdout.
  var escaped = input.replace(/'/g, "'\\''");
  var cmd = sourced + "\necho \"$(extract_word '" + escaped + "')\"\n";
  return execSync("bash", { input: cmd, encoding: "utf8" }).trim();
}

// ── Tests ───────────────────────────────────────────────────────────────────

group("extract_word — happy path");

test("single word passes through unchanged", () => {
  assert.strictEqual(callExtractWord("cat"), "cat");
});

test("passes a short multi-word selection through whole (issue #16)", () => {
  assert.strictEqual(callExtractWord("yak shaving"), "yak shaving");
});

test("preserves uppercase letters", () => {
  assert.strictEqual(callExtractWord("Hello"), "Hello");
});

test("preserves mixed case", () => {
  assert.strictEqual(callExtractWord("iPhone Review"), "iPhone Review");
});

group("extract_word — punctuation stripping");

test("strips trailing punctuation", () => {
  assert.strictEqual(callExtractWord("hello!"), "hello");
});

test("strips leading punctuation", () => {
  assert.strictEqual(callExtractWord("\"hello\""), "hello");
});

test("strips both ends and keeps the word", () => {
  assert.strictEqual(callExtractWord("...serendipity..."), "serendipity");
});

test("trims leading digits and keeps the phrase after", () => {
  assert.strictEqual(callExtractWord("404 not found"), "not found");
});

test("keeps hyphenated words whole", () => {
  assert.strictEqual(callExtractWord("well-known"), "well-known");
});

test("keeps apostrophes inside words", () => {
  assert.strictEqual(callExtractWord("don't stop"), "don't stop");
});

group("extract_word — phrases (issue #16)");

test("strips surrounding quotes from a phrase", () => {
  assert.strictEqual(callExtractWord("\u201cyak shaving\u201d"), "yak shaving");
});

test("collapses newlines and repeated spaces", () => {
  assert.strictEqual(callExtractWord("kick the\n   bucket"), "kick the bucket");
});

test("trims trailing sentence punctuation", () => {
  assert.strictEqual(callExtractWord("kick the bucket."), "kick the bucket");
});

test("allows apostrophes at a word's edge", () => {
  assert.strictEqual(callExtractWord("rock \u2019n\u2019 roll"), "rock \u2019n\u2019 roll");
});

test("six words is still a phrase", () => {
  assert.strictEqual(callExtractWord("the quick brown fox jumps over"), "the quick brown fox jumps over");
});

test("seven words falls back to the first word", () => {
  assert.strictEqual(callExtractWord("the quick brown fox jumps over it"), "the");
});

test("over 64 characters falls back to the first word", () => {
  var long = "pneumonoultramicroscopicsilicovolcanoconiosis supercalifragilistic";
  assert.strictEqual(callExtractWord(long), "pneumonoultramicroscopicsilicovolcanoconiosis");
});

test("inner punctuation falls back to the first word", () => {
  assert.strictEqual(callExtractWord("hello, world"), "hello");
});

test("inner digits fall back to the first word", () => {
  assert.strictEqual(callExtractWord("iPhone 15 Pro"), "iPhone");
});

group("extract_word — edge cases");

test("empty string returns empty", () => {
  assert.strictEqual(callExtractWord(""), "");
});

test("pure punctuation returns empty", () => {
  assert.strictEqual(callExtractWord("!@#$%"), "");
});

test("pure digits returns empty", () => {
  assert.strictEqual(callExtractWord("12345"), "");
});

test("whitespace-only returns empty", () => {
  assert.strictEqual(callExtractWord("   "), "");
});

test("digits are not letters", () => {
  assert.strictEqual(callExtractWord("123"), "");
});

// ── wayland_display helper tests ─────────────────────────────────────────────
// Same trick: source the script's functions, then call wayland_display
// with controlled environment. Write to a temp file so bash -c escaping
// doesn't break on single quotes in the comments.
var _sourcedTmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "lookup-src-"));
function writeSourced(extra) {
  var src = fs.readFileSync(SCRIPT, "utf8")
    .replace(/^word=.*$/m, "")
    .replace(/^exec.*$/m, "")
    .replace(/^set -euo pipefail$/m, "");
  var tmp = path.join(_sourcedTmp, "src-" + Math.random().toString(36).slice(2) + ".sh");
  fs.writeFileSync(tmp, src + "\n" + extra);
  return tmp;
}
function callWaylandDisplay(envOverrides) {
  var tmp = writeSourced('echo "$(wayland_display)"');
  var env = Object.assign({}, process.env, envOverrides);
  if (!("WAYLAND_DISPLAY" in envOverrides)) delete env.WAYLAND_DISPLAY;
  return execSync("bash " + tmp, { encoding: "utf8", env: env }).trim();
}

group("wayland_display — Hyprland environment quirk");

test("passes through WAYLAND_DISPLAY when already set", () => {
  assert.strictEqual(callWaylandDisplay({ WAYLAND_DISPLAY: "wayland-9" }), "wayland-9");
});

test("discovers socket from XDG_RUNTIME_DIR when WAYLAND_DISPLAY unset", () => {
  // The test machine has at least one wayland-N socket (we're running on
  // Wayland). Verify the discovery path returns a matching name.
  var found = callWaylandDisplay({ XDG_RUNTIME_DIR: "/run/user/" + process.getuid() });
  assert.ok(/^wayland-\d+$/.test(found),
    "expected wayland-N, got: '" + found + "'");
});

test("returns empty string when no socket exists", () => {
  // Point XDG_RUNTIME_DIR at an empty tmpdir with no wayland sockets.
  var tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "wl-test-"));
  try {
    var found = callWaylandDisplay({ XDG_RUNTIME_DIR: tmp });
    assert.strictEqual(found, "");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── Main-flow tests ──────────────────────────────────────────────────────────
// Verify which IPC command the script invokes based on whether a word was
// extracted. We stub `wl-paste` (to inject a selection) and `omarchy-shell`
// (to capture the call) before sourcing the script.
function callMainFlow(selectionValue) {
  var stubDir = fs.mkdtempSync(path.join(require("os").tmpdir(), "lookup-stubs-"));
  var capture = path.join(stubDir, "capture.txt");
  // wl-paste stub: just echoes the configured selection value.
  var wlPaste = path.join(stubDir, "wl-paste");
  fs.writeFileSync(wlPaste, "#!/bin/bash\necho " + JSON.stringify(selectionValue) + "\n");
  fs.chmodSync(wlPaste, 0o755);
  // omarchy-shell stub: records the args, exits 0.
  var omarchyShell = path.join(stubDir, "omarchy-shell");
  fs.writeFileSync(omarchyShell,
    "#!/bin/bash\n" +
    "echo \"$@\" > " + capture + "\n" +
    "exit 0\n");
  fs.chmodSync(omarchyShell, 0o755);

  var src = fs.readFileSync(SCRIPT, "utf8")
    .replace(/^set -euo pipefail$/m, ""); // don't strict-fail on the stub
  var tmp = path.join(stubDir, "script.sh");
  fs.writeFileSync(tmp, src);

  var env = Object.assign({}, process.env, {
    PATH: stubDir + ":" + (process.env.PATH || ""),
    WAYLAND_DISPLAY: "wayland-1"
  });

  try {
    execSync("bash " + tmp, { encoding: "utf8", env: env });
    return fs.existsSync(capture) ? fs.readFileSync(capture, "utf8").trim() : "";
  } finally {
    fs.rmSync(stubDir, { recursive: true, force: true });
  }
}

group("main flow — IPC dispatch");

test("with a selection: calls 'search' with the extracted word", () => {
  var result = callMainFlow("hello!");
  assert.strictEqual(result, "-q tristonarmstrong.dictionary search hello");
});

test("with a phrase selection: calls 'search' with the whole phrase", () => {
  var result = callMainFlow("yak shaving");
  assert.strictEqual(result, "-q tristonarmstrong.dictionary search yak shaving");
});

test("with punctuation-only selection: calls 'toggle' to open empty popup", () => {
  var result = callMainFlow("!@#$%");
  assert.strictEqual(result, "-q tristonarmstrong.dictionary toggle");
});

test("with empty selection: calls 'toggle' to open empty popup", () => {
  var result = callMainFlow("");
  assert.strictEqual(result, "-q tristonarmstrong.dictionary toggle");
});

test("with whitespace-only selection: calls 'toggle'", () => {
  var result = callMainFlow("   ");
  assert.strictEqual(result, "-q tristonarmstrong.dictionary toggle");
});

// ── read_selection — bounded selection read ──────────────────────────────────
// Select All is one keypress away, so the primary selection can be megabytes;
// wl-paste can also block for good when nothing owns the selection. The stub
// emits 5 MiB and then holds its stdout open for 5 s, the way a wedged or
// vanished selection owner does. Unbounded, read_selection reads all of it
// (~5,242,880 bytes, ~5,000 ms); bounded it stops at 4096 bytes and the
// `timeout 1` ceiling caps the wait.
function callReadSelection(payload) {
  var dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "lookup-sel-"));
  var payloadFile = path.join(dir, "selection.txt");
  fs.writeFileSync(payloadFile, payload);
  var wlPaste = path.join(dir, "wl-paste");
  fs.writeFileSync(wlPaste,
    "#!/bin/bash\n" +
    "cat " + JSON.stringify(payloadFile) + "\n" +
    "exec sleep 5\n");
  fs.chmodSync(wlPaste, 0o755);

  var outFile = path.join(dir, "out.txt");
  var tmp = writeSourced("read_selection > " + JSON.stringify(outFile));
  var env = Object.assign({}, process.env, {
    PATH: dir + ":" + (process.env.PATH || ""),
    WAYLAND_DISPLAY: "wayland-1"
  });

  var started = Date.now();
  try {
    execSync("bash " + tmp, { encoding: "utf8", env: env, timeout: 30000 });
    return { bytes: fs.statSync(outFile).size, ms: Date.now() - started };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

group("read_selection — bounded selection read");

test("a 5 MiB primary selection returns within 2 s and at most 4096 bytes", () => {
  var r = callReadSelection("a".repeat(5 * 1024 * 1024));
  var problems = [];
  if (!(r.ms < 2000)) problems.push("took " + r.ms + " ms (expected < 2000)");
  if (!(r.bytes <= 4096)) problems.push("returned " + r.bytes + " bytes (expected <= 4096)");
  assert.strictEqual(problems.length, 0, problems.join("; "));
});

group("extract_word — non-Latin scripts");

test("Chinese term is returned whole", () => {
  assert.strictEqual(callExtractWord("字典"), "字典");
});

test("Japanese term is returned whole", () => {
  assert.strictEqual(callExtractWord("日本語"), "日本語");
});

test("kana is matched, not just Han", () => {
  assert.strictEqual(callExtractWord("ひらがな"), "ひらがな");
});

test("Korean term is returned whole", () => {
  assert.strictEqual(callExtractWord("한글"), "한글");
});

test("Cyrillic term is returned whole", () => {
  assert.strictEqual(callExtractWord("слово"), "слово");
});

test("Greek term is returned whole", () => {
  assert.strictEqual(callExtractWord("λόγος"), "λόγος");
});

test("Arabic term is returned whole", () => {
  assert.strictEqual(callExtractWord("قاموس"), "قاموس");
});

test("accented Latin is no longer truncated", () => {
  assert.strictEqual(callExtractWord("café"), "café");
});

group("extract_word — CJK punctuation splits terms");

test("corner brackets are separators", () => {
  assert.strictEqual(callExtractWord("「字典」的用法"), "字典");
});

test("fullwidth parentheses are separators", () => {
  assert.strictEqual(callExtractWord("（漢字）"), "漢字");
});

test("ideographic comma is a separator", () => {
  assert.strictEqual(callExtractWord("字典、辭典"), "字典");
});

test("katakana middle dot is a separator", () => {
  assert.strictEqual(callExtractWord("アンドレ・ジード"), "アンドレ");
});

test("prolonged sound mark stays inside the word (U+30FC is Lm)", () => {
  assert.strictEqual(callExtractWord("コーヒー"), "コーヒー");
});

test("CJK punctuation alone yields nothing", () => {
  assert.strictEqual(callExtractWord("、。「」"), "");
});

group("extract_word — first run wins regardless of script");

test("CJK before ASCII is a two-word phrase", () => {
  assert.strictEqual(callExtractWord("查詢 dictionary"), "查詢 dictionary");
});

test("ASCII before CJK is a two-word phrase", () => {
  assert.strictEqual(callExtractWord("dictionary 查詢"), "dictionary 查詢");
});

test("Devanagari keeps its combining vowel signs", () => {
  assert.strictEqual(callExtractWord("\u0939\u093f\u0928\u094d\u0926\u0940"), "\u0939\u093f\u0928\u094d\u0926\u0940");
});

group("main flow — non-Latin dispatch");

test("with a Chinese selection: calls 'search' with the term", () => {
  var result = callMainFlow("字典");
  assert.strictEqual(result, "-q tristonarmstrong.dictionary search 字典");
});

test("with a short mixed selection: searches it as a phrase", () => {
  var result = callMainFlow("查詢 dictionary 這個字");
  assert.strictEqual(result, "-q tristonarmstrong.dictionary search 查詢 dictionary 這個字");
});

test("with a mixed selection containing CJK punctuation: searches the first term", () => {
  var result = callMainFlow("查詢、dictionary");
  assert.strictEqual(result, "-q tristonarmstrong.dictionary search 查詢");
});

test("with CJK punctuation only: calls 'toggle'", () => {
  var result = callMainFlow("、。「」");
  assert.strictEqual(result, "-q tristonarmstrong.dictionary toggle");
});

// ── Summary ─────────────────────────────────────────────────────────────────
console.log("\n" + (_pass + _fail) + " total, " + _pass + " passed, " + _fail + " failed");
if (_fail > 0) process.exit(1);