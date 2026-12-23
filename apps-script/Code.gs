// Limits this script to the one Sheet it is attached to, so Google asks only for that file.
/** @OnlyCurrentDoc */

/**
 * Recovery Bench: class leaderboard and usage log, as a small web service (game v51 and later).
 *
 * The game itself is hosted on GitHub Pages. This script only saves runs and serves the board.
 * The game sends every request here as a POST with a plain-text JSON body: {"fn": "...", "args": [...]}.
 *
 * Paste this file into Extensions > Apps Script in the "Recovery Bench Leaderboard" Google Sheet
 * (no Game HTML file is needed any more). Then run setup() once from the editor, set INSTRUCTOR_CODE
 * in Script Properties, and deploy as a web app (Execute as: Me; Who has access: Anyone).
 * Copy the web app URL (it ends in /exec) into LB_URL near the top of the game's index.html.
 * When you change this script later, use Deploy > Manage deployments > Edit > New version,
 * so the URL stays the same.
 *
 * Tabs the script keeps up:
 *   Runs     one row for every finished Practice or Guided level run (Levels 2 to 11)
 *   Log      one row for every usage event: opened the game, started a level, checklist
 *            steps reached, left the tab, came back, quit a job, finished, joined
 *   Classes  the class codes students can join (leave it empty to accept any code)
 *   Archive  runs moved out by "Reset this section"
 *
 * To hide a name by hand, type yes in the Hidden column of their Runs rows.
 */

// ===================== Settings you can change =====================

// Par time in minutes for each level, on the game's job clock. A run loses 1 point for each
// full minute over par, up to MAX_TIME_PENALTY. Levels 5, 6, 7, 8 and 11 depend on the system:
// the lab refrigeration trainer (trainer) or a customer A/C unit (ac), which holds more charge.
var PAR_MIN = {
  2: 2,
  3: 3,
  4: 2,
  5: { trainer: 8, ac: 14 },
  6: { trainer: 8, ac: 14 },
  7: { trainer: 8, ac: 14 },
  8: { trainer: 5, ac: 7 },
  9: 4,
  10: 8,
  11: { trainer: 8, ac: 14 }
};
var CRIT_CAP = 70;          // a critical error caps the run at this score
var GUIDED_CAP = 90;        // a Guided run tops out here
var HELP_COST = 2;          // points off for each hint or Undo
var MAX_TIME_PENALTY = 10;  // most points a slow run can lose

// =================================================================

var LEVEL_NAMES = {
  2: 'Hook-up drill', 3: 'Pick a cylinder and do the math', 4: 'Purge and zero', 5: 'Beginner recovery',
  6: 'Stage 1 job', 7: 'Stage 2: self-purge machine', 8: 'Wait, watch and shut down',
  9: 'Break the vacuum with nitrogen', 10: 'Find the fault', 11: 'Full job'
};
var BOARD_LEVELS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

var HEAD = {
  Runs: ['Posted', 'Class', 'Name', 'Name key', 'Level', 'Level name', 'Mode', 'Job', 'Score', 'Accuracy %',
    'Right', 'Graded', 'Critical error', 'Hints', 'Undos', 'Time (s)', 'Time', 'Par (s)', 'Time penalty',
    'Device', 'Session', 'Version', 'Hidden'],
  Log: ['Time', 'Class', 'Name', 'Device', 'Session', 'Event', 'Level', 'Mode', 'Job time (s)', 'Detail', 'Version'],
  Classes: ['Class code', 'Added', 'Last reset', 'Note'],
  Archive: null // Runs columns plus "Archived"
};
HEAD.Archive = HEAD.Runs.concat(['Archived']);
var R = {}; HEAD.Runs.forEach(function (h, i) { R[h] = i; });

// ---------------- web app ----------------

// The calls the game is allowed to make. Anything else is refused.
var API = {
  joinClass: function (a) { return joinClass(a[0], a[1]); },
  postRun: function (a) { return postRun(a[0]); },
  logEvents: function (a) { return logEvents(a[0]); },
  getBoard: function (a) { return getBoard(a[0]); },
  adminInfo: function (a) { return adminInfo(a[0]); },
  adminHide: function (a) { return adminHide(a[0], a[1], a[2], a[3]); },
  adminRestore: function (a) { return adminRestore(a[0], a[1], a[2]); },
  adminHidden: function (a) { return adminHidden(a[0], a[1]); },
  adminReset: function (a) { return adminReset(a[0], a[1]); },
  adminAddClass: function (a) { return adminAddClass(a[0], a[1]); },
  adminUsage: function (a) { return adminUsage(a[0], a[1]); }
};

/** The game calls this. Body: {"fn": "getBoard", "args": ["HVA111"]}. Reply: {"result": ...} or {"error": "..."}. */
function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var f = Object.prototype.hasOwnProperty.call(API, req.fn) ? API[req.fn] : null;
    out = f ? { result: f(Array.isArray(req.args) ? req.args : []) } : { error: 'Unknown call.' };
  } catch (err) {
    out = { error: String((err && err.message) || err) };
  }
  return json_(out);
}

/** Opening the web app address in a browser shows this, so you can check the deployment works. */
function doGet() {
  var ready = false;
  try { ready = !!ss_(); } catch (e) {}
  return json_({ ok: true, service: 'Recovery Bench leaderboard', sheet: ready ? 'connected' : 'not connected: run setup()',
    passcode: PropertiesService.getScriptProperties().getProperty('INSTRUCTOR_CODE') ? 'set' : 'not set' });
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/** Run this once from the editor. It builds the tabs and asks for permission to use the sheet. */
function setup() {
  var ss = ss_();
  Object.keys(HEAD).forEach(function (n) { sheet_(n); });
  PropertiesService.getScriptProperties().setProperty('SHEET_ID', ss.getId());
  var code = PropertiesService.getScriptProperties().getProperty('INSTRUCTOR_CODE');
  Logger.log('Tabs ready: Runs, Log, Classes, Archive.' + (code ? '' : ' Next: add INSTRUCTOR_CODE in Project Settings > Script Properties.'));
  return 'ok';
}

// ---------------- student calls ----------------

/** Checks a name and class code. Returns the cleaned values. */
function joinClass(name, code) {
  var n = cleanName_(name), c = cleanCode_(code);
  if (!n) return { ok: false, msg: 'Type a name to show on the board.' };
  if (!c) return { ok: false, msg: 'Type the class code your instructor gave you.' };
  var codes = classCodes_();
  if (codes.length && codes.indexOf(c) < 0) return { ok: false, msg: 'That class code isn\'t on the list. Check it with your instructor.' };
  return { ok: true, name: n, code: c };
}

/** Saves one finished level run and returns the official score and where it ranks. */
function postRun(r) {
  r = r || {};
  var name = cleanName_(r.name), code = cleanCode_(r.cls), level = Math.round(Number(r.level));
  if (!name || !code) return { ok: false, msg: 'Join the class board first.' };
  if (BOARD_LEVELS.indexOf(level) < 0) return { ok: false, msg: 'Only Levels 2 to 11 post to the board.' };
  if (/checkoff/i.test(String(r.mode))) return { ok: false, msg: 'Checkoff runs don\'t post to the board.' };
  var codes = classCodes_();
  if (codes.length && codes.indexOf(code) < 0) return { ok: false, msg: 'That class code isn\'t on the list.' };
  var run = {
    level: level, cond: String(r.cond || '').slice(0, 12),
    right: clampInt_(r.right, 0, 199), graded: clampInt_(r.graded, 1, 199),
    hints: clampInt_(r.hints, 0, 999), undos: clampInt_(r.undos, 0, 999),
    guided: !!r.guided, crit: String(r.crit || '').slice(0, 200),
    sec: clampInt_(r.sec, 1, 360000)
  };
  if (run.right > run.graded) run.right = run.graded;
  var s = score_(run), key = nameKey_(name);
  var row = [new Date(), code, name, key, level, LEVEL_NAMES[level], run.guided ? 'Guided' : 'Practice', cleanText_(r.trainer, 80),
    s.score, s.acc, run.right, run.graded, run.crit ? cleanText_(run.crit, 200) : '', run.hints, run.undos, run.sec, clock_(run.sec),
    s.par, s.pen, cleanText_(r.dev, 16), cleanText_(r.sid, 16), cleanText_(r.ver, 8), ''];
  withLock_(function () { sheet_('Runs').appendRow(row); });
  CacheService.getScriptCache().remove('board:' + code);
  var b = board_(code), list = b.levels[level] || [], rank = 0, best = null;
  for (var i = 0; i < list.length; i++) if (list[i].key === key) { rank = i + 1; best = list[i]; break; }
  return { ok: true, score: s.score, acc: s.acc, pen: s.pen, par: s.par, rank: rank, of: list.length,
    best: best ? best.score : s.score, newBest: !!best && best.score === s.score && best.sec === run.sec, level: level };
}

/** Saves a batch of usage events from one device. */
function logEvents(list) {
  if (!list || !list.length) return { ok: true, n: 0 };
  list = list.slice(0, 100);
  var rows = list.map(function (e) {
    e = e || {};
    var t = Number(e.t), when = isFinite(t) && Math.abs(t - Date.now()) < 7 * 864e5 ? new Date(t) : new Date();
    return [when, cleanCode_(e.cls) || '', cleanName_(e.name) || '', cleanText_(e.dev, 16), cleanText_(e.sid, 16),
      cleanText_(e.ev, 12), e.level ? clampInt_(e.level, 0, 99) : '', cleanText_(e.mode, 10), clampInt_(e.job, 0, 999999),
      cleanText_(e.detail, 400), cleanText_(e.ver, 8)];
  });
  withLock_(function () {
    var sh = sheet_('Log');
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
  });
  return { ok: true, n: rows.length };
}

/** The board for one class: each student's best run on each level, plus the Overall board. */
function getBoard(code) {
  code = cleanCode_(code);
  if (!code) return { ok: false, msg: 'No class code.' };
  var cache = CacheService.getScriptCache(), hit = cache.get('board:' + code);
  if (hit) return JSON.parse(hit);
  var b = board_(code);
  try { cache.put('board:' + code, JSON.stringify(b), 15); } catch (e) {}
  return b;
}

// ---------------- instructor calls (passcode) ----------------

function adminInfo(pass) {
  var bad = checkPass_(pass); if (bad) return bad;
  var runs = rows_('Runs'), byCode = {};
  runs.forEach(function (r) {
    var c = String(r[R['Class']]); if (!c) return;
    var o = byCode[c] || (byCode[c] = { code: c, runs: 0, players: {} });
    o.runs++; o.players[r[R['Name key']]] = 1;
  });
  var cls = rows_('Classes').map(function (r) { return cleanCode_(r[0]); }).filter(String);
  cls.forEach(function (c) { if (!byCode[c]) byCode[c] = { code: c, runs: 0, players: {} }; });
  var list = Object.keys(byCode).sort().map(function (c) {
    return { code: c, runs: byCode[c].runs, players: Object.keys(byCode[c].players).length, listed: cls.indexOf(c) >= 0 };
  });
  return { ok: true, url: ss_().getUrl(), classes: list, open: cls.length === 0 };
}

/** Hides a student's entries for one level (level 0 = every level). The rows stay, marked hidden. */
function adminHide(pass, code, level, key) {
  var bad = checkPass_(pass); if (bad) return bad;
  code = cleanCode_(code); level = Number(level) || 0; key = String(key || '');
  var n = 0;
  withLock_(function () {
    var sh = sheet_('Runs'), v = sh.getDataRange().getValues();
    for (var i = 1; i < v.length; i++) {
      if (String(v[i][R['Class']]) === code && String(v[i][R['Name key']]) === key && (!level || Number(v[i][R['Level']]) === level) && !hidden_(v[i])) {
        sh.getRange(i + 1, R['Hidden'] + 1).setValue('yes'); n++;
      }
    }
  });
  CacheService.getScriptCache().remove('board:' + code);
  return { ok: true, n: n };
}

/** Shows every hidden entry for one student again. */
function adminRestore(pass, code, key) {
  var bad = checkPass_(pass); if (bad) return bad;
  code = cleanCode_(code); key = String(key || '');
  var n = 0;
  withLock_(function () {
    var sh = sheet_('Runs'), v = sh.getDataRange().getValues();
    for (var i = 1; i < v.length; i++) {
      if (String(v[i][R['Class']]) === code && String(v[i][R['Name key']]) === key && hidden_(v[i])) {
        sh.getRange(i + 1, R['Hidden'] + 1).setValue(''); n++;
      }
    }
  });
  CacheService.getScriptCache().remove('board:' + code);
  return { ok: true, n: n };
}

/** Names with hidden entries in one class. */
function adminHidden(pass, code) {
  var bad = checkPass_(pass); if (bad) return bad;
  code = cleanCode_(code);
  var o = {};
  rows_('Runs').forEach(function (r) {
    if (String(r[R['Class']]) === code && hidden_(r)) {
      var k = String(r[R['Name key']]), e = o[k] || (o[k] = { key: k, name: r[R['Name']], levels: [] });
      if (e.levels.indexOf(Number(r[R['Level']])) < 0) e.levels.push(Number(r[R['Level']]));
    }
  });
  return { ok: true, list: Object.keys(o).map(function (k) { o[k].levels.sort(function (a, b) { return a - b; }); return o[k]; }) };
}

/** Moves a section's runs to the Archive tab, for a new semester. Nothing is erased. */
function adminReset(pass, code) {
  var bad = checkPass_(pass); if (bad) return bad;
  code = cleanCode_(code); if (!code) return { ok: false, msg: 'No class code.' };
  var moved = 0;
  withLock_(function () {
    var sh = sheet_('Runs'), v = sh.getDataRange().getValues(), keep = [], arch = [], now = new Date();
    for (var i = 1; i < v.length; i++) {
      if (String(v[i][R['Class']]) === code) arch.push(v[i].concat([now])); else keep.push(v[i]);
    }
    moved = arch.length;
    if (!moved) return;
    var a = sheet_('Archive');
    a.getRange(a.getLastRow() + 1, 1, arch.length, arch[0].length).setValues(arch);
    if (v.length > 1) sh.getRange(2, 1, v.length - 1, v[0].length).clearContent();
    if (keep.length) sh.getRange(2, 1, keep.length, keep[0].length).setValues(keep);
    var c = sheet_('Classes'), cv = c.getDataRange().getValues();
    for (var j = 1; j < cv.length; j++) if (cleanCode_(cv[j][0]) === code) c.getRange(j + 1, 3).setValue(now);
  });
  PropertiesService.getScriptProperties().setProperty('RESET_' + code, String(Date.now()));
  CacheService.getScriptCache().remove('board:' + code);
  return { ok: true, moved: moved };
}

/** Adds a class code students can join. */
function adminAddClass(pass, code) {
  var bad = checkPass_(pass); if (bad) return bad;
  code = cleanCode_(code); if (!code) return { ok: false, msg: 'Type a class code: letters, numbers and dashes.' };
  if (classCodes_().indexOf(code) >= 0) return { ok: true, code: code, already: true };
  withLock_(function () { sheet_('Classes').appendRow([code, new Date(), '', '']); });
  return { ok: true, code: code };
}

/**
 * Who has used the game and where they stopped. code = a class code, or * for everyone
 * (including players who never joined a class).
 */
function adminUsage(pass, code) {
  var bad = checkPass_(pass); if (bad) return bad;
  code = code === '*' ? '*' : cleanCode_(code);
  var since = 0;
  if (code !== '*') since = Number(PropertiesService.getScriptProperties().getProperty('RESET_' + code)) || 0;
  var log = rows_('Log'), devName = {}, devCls = {};
  log.forEach(function (r) { if (r[2]) devName[r[3]] = String(r[2]); if (r[1]) devCls[r[3]] = String(r[1]); });
  var g = {};
  log.forEach(function (r) {
    var t = new Date(r[0]).getTime(); if (!isFinite(t) || t < since) return;
    var dev = String(r[3]), cls = String(r[1] || devCls[dev] || '');
    if (code !== '*' && cls !== code) return;
    var nm = String(r[2] || devName[dev] || ''), k = nm ? 'n:' + nameKey_(nm) : 'd:' + dev;
    var o = g[k] || (g[k] = { name: nm, dev: {}, cls: {}, ses: {}, first: t, last: 0, lastJobT: 0, started: {}, finished: {}, lastEv: null, opens: 0 });
    if (nm) o.name = nm;
    o.dev[dev] = 1; if (cls) o.cls[cls] = 1;
    var sid = String(r[4]), s = o.ses[sid] || (o.ses[sid] = { a: t, b: t });
    if (t < s.a) s.a = t; if (t > s.b) s.b = t;
    if (t < o.first) o.first = t;
    var ev = String(r[5]), lv = Number(r[6]) || 0;
    if (ev === 'open') o.opens++;
    if (ev === 'start' && lv) o.started[lv] = 1;
    if (ev === 'finish' && lv) o.finished[lv] = 1;
    if (t >= o.last) o.last = t;
    var jobEv = ['start', 'step', 'quit', 'left', 'finish'].indexOf(ev) >= 0 && (ev !== 'left' || /during/.test(String(r[9])));
    if (jobEv && t >= o.lastJobT) { o.lastJobT = t; o.lastEv = { ev: ev, level: lv, mode: String(r[7]), job: Number(r[8]) || 0, detail: String(r[9]) }; }
  });
  var list = Object.keys(g).map(function (k) {
    var o = g[k], mins = 0;
    Object.keys(o.ses).forEach(function (s) { mins += (o.ses[s].b - o.ses[s].a) / 60000; });
    return { name: o.name, devices: Object.keys(o.dev).length, dev: Object.keys(o.dev)[0], classes: Object.keys(o.cls),
      sessions: Object.keys(o.ses).length, opens: o.opens, minutes: Math.round(mins), first: o.first, last: o.last,
      started: Object.keys(o.started).map(Number).sort(function (a, b) { return a - b; }),
      finished: Object.keys(o.finished).map(Number).sort(function (a, b) { return a - b; }),
      lastEv: o.lastEv };
  }).sort(function (a, b) { return b.last - a.last; });
  return { ok: true, code: code, since: since, list: list, now: Date.now() };
}

// ---------------- helpers ----------------

function score_(r) {
  var acc = r.graded > 0 ? Math.round(100 * r.right / r.graded) : 0;
  var par = parSec_(r.level, r.cond), pen = Math.min(MAX_TIME_PENALTY, Math.floor(Math.max(0, r.sec - par) / 60));
  var s = acc - HELP_COST * (r.hints + r.undos) - pen;
  if (r.crit) s = Math.min(s, CRIT_CAP);
  if (r.guided) s = Math.min(s, GUIDED_CAP);
  return { acc: acc, par: par, pen: pen, score: Math.max(0, Math.round(s)) };
}

function parSec_(level, cond) {
  var p = PAR_MIN[level], m;
  if (p && typeof p === 'object') {
    m = p[cond];
    if (!m) { m = 0; for (var k in p) m = Math.max(m, p[k]); }
  } else m = p;
  return Math.round((m || 20) * 60);
}

function board_(code) {
  var best = {}, names = {};
  rows_('Runs').forEach(function (r) {
    if (String(r[R['Class']]) !== code || hidden_(r)) return;
    var lv = Number(r[R['Level']]); if (BOARD_LEVELS.indexOf(lv) < 0) return;
    var key = String(r[R['Name key']]), k = key + '|' + lv, e = {
      key: key, name: String(r[R['Name']]), level: lv, score: Number(r[R['Score']]) || 0, sec: Number(r[R['Time (s)']]) || 0,
      date: new Date(r[R['Posted']]).getTime() || 0, mode: String(r[R['Mode']]), crit: String(r[R['Critical error']] || ''),
      acc: Number(r[R['Accuracy %']]) || 0, right: Number(r[R['Right']]) || 0, graded: Number(r[R['Graded']]) || 0,
      hints: Number(r[R['Hints']]) || 0, undos: Number(r[R['Undos']]) || 0, pen: Number(r[R['Time penalty']]) || 0,
      par: Number(r[R['Par (s)']]) || 0, trainer: String(r[R['Job']] || '')
    };
    if (!names[key] || e.date >= names[key].date) names[key] = { name: e.name, date: e.date };
    var o = best[k];
    if (!o || e.score > o.score || (e.score === o.score && e.sec < o.sec)) best[k] = e;
  });
  var levels = {}, tot = {};
  BOARD_LEVELS.forEach(function (lv) { levels[lv] = []; });
  Object.keys(best).forEach(function (k) {
    var e = best[k]; e.name = names[e.key].name; levels[e.level].push(e);
    var t = tot[e.key] || (tot[e.key] = { key: e.key, name: e.name, total: 0, sec: 0, n: 0, last: 0 });
    t.total += e.score; t.sec += e.sec; t.n++; if (e.date > t.last) t.last = e.date;
  });
  var cmp = function (a, b) { return b.score - a.score || a.sec - b.sec || a.date - b.date; };
  BOARD_LEVELS.forEach(function (lv) { levels[lv].sort(cmp); });
  var overall = Object.keys(tot).map(function (k) { return tot[k]; })
    .sort(function (a, b) { return b.total - a.total || a.sec - b.sec; });
  var par = {}; BOARD_LEVELS.forEach(function (lv) { par[lv] = PAR_MIN[lv]; });
  return { ok: true, code: code, levels: levels, overall: overall, par: par, updated: Date.now(),
    rules: { critCap: CRIT_CAP, guidedCap: GUIDED_CAP, helpCost: HELP_COST, maxPen: MAX_TIME_PENALTY } };
}

function ss_() {
  var ss = null;
  try { ss = SpreadsheetApp.getActive(); } catch (e) {}
  if (!ss) {
    var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
    if (id) { try { ss = SpreadsheetApp.openById(id); } catch (e) {} }
  }
  if (!ss) throw new Error('This script must be attached to the leaderboard sheet (Extensions > Apps Script from the sheet).');
  return ss;
}

function sheet_(name) {
  var ss = ss_(), sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(HEAD[name]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, HEAD[name].length).setFontWeight('bold');
  }
  return sh;
}

function rows_(name) {
  var sh = sheet_(name), v = sh.getDataRange().getValues();
  return v.slice(1);
}

function classCodes_() {
  return rows_('Classes').map(function (r) { return cleanCode_(r[0]); }).filter(String);
}

function checkPass_(pass) {
  var code = PropertiesService.getScriptProperties().getProperty('INSTRUCTOR_CODE');
  if (!code) return { ok: false, msg: 'No instructor passcode is set yet. Add INSTRUCTOR_CODE in Project Settings > Script Properties.' };
  if (String(pass || '') !== String(code)) { Utilities.sleep(800); return { ok: false, msg: 'That passcode isn\'t right.' }; }
  return null;
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function cleanText_(s, max) {
  s = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max || 100);
  if (/^[=+\-@]/.test(s)) s = "'" + s; // never let a cell turn into a formula
  return s;
}
function cleanName_(s) {
  s = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
  if (/^[=+\-@']/.test(s)) s = s.replace(/^[=+\-@']+/, '').trim();
  return s;
}
function hidden_(row) { return /^\s*(yes|y|true|x)\s*$/i.test(String(row[R['Hidden']] || '')); }
function cleanCode_(s) { return String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20); }
function nameKey_(s) { return cleanName_(s).toLowerCase(); }
function clampInt_(v, lo, hi) { v = Math.round(Number(v)); if (!isFinite(v)) v = lo; return Math.max(lo, Math.min(hi, v)); }
function clock_(s) { s = Math.round(s); var m = Math.floor(s / 60), r = s % 60; return m + ':' + (r < 10 ? '0' : '') + r; }
