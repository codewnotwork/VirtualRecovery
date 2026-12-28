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
 * Game 11.59 and later also saves each student's progress here.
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
 *   Progress  one row per student: their levels. If a phone loses them, type yes under Let back in
 *   Progress archive  saved progress moved out by "Reset this section"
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
  9: 'Put in a nitrogen holding charge', 10: 'Find the fault', 11: 'Full job'
};
var BOARD_LEVELS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

var HEAD = {
  Runs: ['Posted', 'Class', 'Name', 'Name key', 'Level', 'Level name', 'Mode', 'Job', 'Score', 'Accuracy %',
    'Right', 'Graded', 'Critical error', 'Hints', 'Undos', 'Time (s)', 'Time', 'Par (s)', 'Time penalty',
    'Device', 'Session', 'Version', 'Hidden'],
  Log: ['Time', 'Class', 'Name', 'Device', 'Session', 'Event', 'Level', 'Mode', 'Job time (s)', 'Detail', 'Version'],
  Classes: ['Class code', 'Added', 'Last reset', 'Note'],
  Archive: null, // Runs columns plus "Archived"
  Progress: ['ID', 'Class', 'Name', 'Let back in', 'Levels passed', 'Stars', 'First saved', 'Last saved', 'Key', 'Progress data', 'Version', 'Device'],
  'Progress archive': null
};
HEAD.Archive = HEAD.Runs.concat(['Archived']);
HEAD['Progress archive'] = HEAD.Progress.concat(['Archived']);
var R = {}; HEAD.Runs.forEach(function (h, i) { R[h] = i; });

// ---------------- web app ----------------

// The calls the game is allowed to make. Anything else is refused.
var API = {
  joinClass: function (a) { return joinClass(a[0], a[1], a[2]); },
  postRun: function (a) { return postRun(a[0]); },
  logEvents: function (a) { return logEvents(a[0]); },
  getBoard: function (a) { return getBoard(a[0]); },
  adminInfo: function (a) { return adminInfo(a[0]); },
  adminHide: function (a) { return adminHide(a[0], a[1], a[2], a[3]); },
  adminRestore: function (a) { return adminRestore(a[0], a[1], a[2]); },
  adminHidden: function (a) { return adminHidden(a[0], a[1]); },
  adminReset: function (a) { return adminReset(a[0], a[1]); },
  adminAddClass: function (a) { return adminAddClass(a[0], a[1]); },
  adminUsage: function (a) { return adminUsage(a[0], a[1]); },
  progressInfo: function () { return progressInfo(); },
  saveProgress: function (a) { return saveProgress(a[0]); }
};

/** The game calls this. Body: {"fn": "getBoard", "args": ["CLASS1"]}. Reply: {"result": ...} or {"error": "..."}. */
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
  return json_({ ok: true, service: 'Recovery Bench leaderboard', script: '11.60', savesProgress: true, sheet: ready ? 'connected' : 'not connected: run setup()',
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
  Logger.log('Tabs ready: Runs, Log, Classes, Archive, Progress, Progress archive.' + (code ? '' : ' Next: add INSTRUCTOR_CODE in Project Settings > Script Properties.'));
  return 'ok';
}

// ---------------- student calls ----------------

/**
 * Checks a name and class code. Returns the cleaned values.
 * Game 11.59 and later sends opt = {save: 1, ...}: then the name also gets a row on the Progress tab, and the reply has that row's key
 * and saved levels. A name can be used once per class, so a name someone else has is refused.
 */
function joinClass(name, code, opt) {
  var n = cleanName_(name), c = cleanCode_(code);
  if (!n) return { ok: false, msg: 'Type a name to show on the board.' };
  if (!c) return { ok: false, msg: 'Type the class code your instructor gave you.' };
  var codes = classCodes_();
  if (codes.length && codes.indexOf(c) < 0) return { ok: false, msg: 'That class code isn\'t on the list. Check it with your instructor.' };
  var out = { ok: true, name: n, code: c };
  return opt && opt.save ? openProgress_(out, opt) : out;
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
  // 11.60: a run played offline arrives later. ago = milliseconds since it was played (a count, so a wrong phone clock doesn't matter).
  var ago = Number(r.ago), played = new Date(Date.now() - (ago > 0 && ago < 400 * 864e5 ? ago : 0));
  if (played.getTime() < (Number(PropertiesService.getScriptProperties().getProperty('RESET_' + code)) || 0)) return { ok: false, msg: 'That run is from before this class was reset' };
  var run = {
    level: level, cond: String(r.cond || '').slice(0, 12),
    right: clampInt_(r.right, 0, 199), graded: clampInt_(r.graded, 1, 199),
    hints: clampInt_(r.hints, 0, 999), undos: clampInt_(r.undos, 0, 999),
    guided: !!r.guided, crit: String(r.crit || '').slice(0, 200),
    sec: clampInt_(r.sec, 1, 360000)
  };
  if (run.right > run.graded) run.right = run.graded;
  var s = score_(run), key = nameKey_(name);
  var row = [played, code, name, key, level, LEVEL_NAMES[level], run.guided ? 'Guided' : 'Practice', cleanText_(r.trainer, 80),
    s.score, s.acc, run.right, run.graded, run.crit ? cleanText_(run.crit, 200) : '', run.hints, run.undos, run.sec, clock_(run.sec),
    s.par, s.pen, cleanText_(r.dev, 16), cleanText_(r.sid, 16), cleanText_(r.ver, 8), ''];
  // The game sends a run again when it never got the answer. The same run from the same visit is only saved once.
  var same = ['Class', 'Name key', 'Level', 'Right', 'Graded', 'Hints', 'Undos', 'Time (s)', 'Device', 'Session'];
  withLock_(function () {
    var again = row[R['Session']] && rows_('Runs').some(function (o) { return same.every(function (h) { return String(o[R[h]]) === String(row[R[h]]); }); });
    if (!again) sheet_('Runs').appendRow(row);
  });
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
    room_(sh, rows.length);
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
    moveProgress_(code, now);
    moved = arch.length;
    if (!moved) return;
    var a = sheet_('Archive');
    room_(a, arch.length);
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

// ---------------- saved progress ----------------

// One row per student on the Progress tab. A student is class code + name (capitals and extra spaces don't matter); there is no password.
// A name can be used once per class. If a student's phone loses its data: type yes in the Let back in column of their row, then have
// them join again with the same name and class code. Their levels come back, and the yes clears itself.
// Key is a random code for the row. A device gets it when the student joins, and can only save with it, so a phone from an
// earlier semester can't add to a new student's row. Every save is merged with the row, so an older or emptier device can't
// wipe better progress. To free up a name, delete the row (the student's own phone adds it back the next time they play on it).

var PROGRESS_MAX = 45000;  // longest save accepted, in characters. A cell holds 50,000; ten full jobs take about 15,000
var P = {}; HEAD.Progress.forEach(function (h, i) { P[h] = i; });

/** Lets the game ask whether this script can save progress. */
function progressInfo() { return { ok: true }; }

/** The rest of joinClass: finds or adds the student's row. */
function openProgress_(out, opt) {
  var id = out.code + '|' + nameKey_(out.name), dev = cleanText_(opt.dev, 16), row = progRow_(id), added = false;
  if (!row) withLock_(function () {
    row = progRow_(id); // look again: someone may have taken the name a moment ago
    if (row) return;
    var v = progVals_(id, out.code, out.name, new Date(), {}, opt.ver, dev);
    v[P['Key']] = Utilities.getUuid();
    progWrite_(sheet_('Progress'), 0, v);
    row = { v: v }; added = true;
  });
  // whose name is it? The device that holds the row's key, one the instructor lets back in, or the device that
  // added the name a moment ago and never got the reply. Anyone else has to pick a different name.
  var key = String(row.v[P['Key']]), letIn = yes_(row.v[P['Let back in']]);
  var again = dev && !row.v[P['Levels passed']] && dev === String(row.v[P['Device']]);
  if (!added && !letIn && !again && String(opt.own || '') !== key) return { ok: false, taken: true, msg: out.name + ' is taken in ' + out.code + '. Pick a different name.' };
  if (letIn) withLock_(function () { var r = progRow_(id); if (r) sheet_('Progress').getRange(r.n, P['Let back in'] + 1).setValue(''); });
  var d = progData_(row.v);
  out.id = id; out.key = key; out.p = d;
  return out;
}

/** Merges one device's progress into the student's row and returns the result. gone: the row was deleted or the section was reset. */
function saveProgress(r) {
  r = r || {};
  var id = String(r.id || '').slice(0, 60), mine = pgObj(r.p);
  if (JSON.stringify(mine).length > PROGRESS_MAX) return { ok: false, msg: 'That save is too big.' };
  var no = { ok: false, gone: true, msg: 'Join your class again to save your progress.' };
  var row = progRow_(id);
  if (!progOwns_(row, r.key)) return no;
  var was = progData_(row.v), now = pgMerge(was, mine);
  if (JSON.stringify(now) === JSON.stringify(was)) return { ok: true, p: was }; // nothing new: no lock, no write
  var out = no;
  withLock_(function () {
    var row = progRow_(id); // read again inside the lock, in case another device just saved
    if (!progOwns_(row, r.key)) return;
    var m = pgMerge(progData_(row.v), mine), v = progVals_(id, row.v[P['Class']], row.v[P['Name']], row.v[P['First saved']], m, r.ver, cleanText_(r.dev, 16));
    if (v[P['Progress data']].length > PROGRESS_MAX) { out = { ok: false, msg: 'That save is too big.' }; return; }
    v[P['Key']] = row.v[P['Key']]; v[P['Let back in']] = row.v[P['Let back in']];
    progWrite_(sheet_('Progress'), row.n, v);
    out = { ok: true, p: m };
  });
  return out;
}

function moveProgress_(code, now) {
  var sh = sheet_('Progress'), v = sh.getDataRange().getValues(), keep = [], arch = [];
  for (var i = 1; i < v.length; i++) (String(v[i][P['Class']]) === code ? arch : keep).push(v[i]);
  if (!arch.length) return;
  var a = sheet_('Progress archive');
  arch.forEach(function (r) { progWrite_(a, 0, r.concat([now])); });
  sh.getRange(2, 1, v.length - 1, v[0].length).clearContent();
  if (keep.length) sh.getRange(2, 1, keep.length, keep[0].length).setValues(keep);
}

function progRow_(id) {
  var sh = sheet_('Progress'), last = sh.getLastRow(); if (!id || last < 2) return null;
  var ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === id) return { n: i + 2, v: sh.getRange(i + 2, 1, 1, HEAD.Progress.length).getValues()[0] };
  return null;
}
function progOwns_(row, key) { return !!row && !!row.v[P['Key']] && String(row.v[P['Key']]) === String(key || ''); }
function progData_(v) {
  var d = null; try { d = JSON.parse(v[P['Progress data']]); } catch (e) {}
  return pgMerge(d, null);
}
function progVals_(id, code, name, first, m, ver, dev) {
  m = pgMerge(m, null);
  var lv = m.lv, ks = Object.keys(lv).map(Number).sort(function (a, b) { return a - b; });
  return [id, String(code), String(name), '', ks.join(', '), ks.reduce(function (a, k) { return a + lv[k]; }, 0), first, new Date(), '', JSON.stringify(m), cleanText_(ver, 8), dev];
}
/** Writes one row (n = 0 adds one). Text columns are set to plain text first, so Sheets can't turn a name or code into a date or number. */
function progWrite_(sh, n, v) {
  if (!n) room_(sh, 1);
  var g = sh.getRange(n || sh.getLastRow() + 1, 1, 1, v.length), D = 'm/d/yyyy h:mm';
  g.setNumberFormats([['@', '@', '@', '@', '@', '0', D, D, '@', '@', '@', '@', D].slice(0, v.length)]);
  g.setValues([v]);
}
/* PROGRESS MERGE: this block is the same, word for word, in src/js/16b-progress.js. Change both (tests/progress/progress-test.js checks). */
function pgObj(x) { return x && typeof x === 'object' && !Array.isArray(x) ? x : {}; }
function pgNum(v, hi) { v = Number(v); return isFinite(v) ? Math.max(0, Math.min(hi, v)) : 0; }
/** The lower of two bests. 0 is a real best (nothing vented), so only a missing or broken number counts as "no record". */
function pgLow(x, y) {
  var ok = function (v) { return typeof v === 'number' && isFinite(v) && v >= 0; };
  return ok(x) ? (ok(y) ? Math.min(x, y) : x) : ok(y) ? y : null;
}
/** The value with the later date. Each is [value, date]; no date counts as oldest. On a tie, the larger value. */
function pgLate(x, y) {
  if (!Array.isArray(x)) return Array.isArray(y) ? y : null;
  if (!Array.isArray(y)) return x;
  var a = pgNum(x[1], 1e15), b = pgNum(y[1], 1e15);
  return b > a || (b === a && y[0] > x[0]) ? y : x;
}
/** Runs f on every key either one has, in a fixed order, and keeps what isn't empty. */
function pgEach(a, b, f) {
  a = pgObj(a); b = pgObj(b);
  var out = {}, all = {};
  [a, b].forEach(function (s) { Object.keys(s).forEach(function (k) { if (/^[A-Za-z0-9:]{1,40}$/.test(k)) all[k] = 1; }); });
  Object.keys(all).sort().forEach(function (k) { var v = f(a[k], b[k]); if (v) out[k] = v; });
  return out;
}
/**
 * Joins two saves. The order doesn't matter, and merging the same save twice changes nothing.
 * lv stars · dr drill bests · pb job bests {t: time, v: oz vented} · g goals · why questions [right, date] · sk clean streaks [count, date]
 * life lifetime ounces, rs = date of the last reset · miss last 10 jobs {t: date, i: [[item, right, part]]} · tries attempts · last day played · help setting [value, date]
 */
function pgMerge(a, b) {
  a = pgObj(a); b = pgObj(b);
  var most = function (hi) { return function (x, y) { return Math.round(Math.max(pgNum(x, hi), pgNum(y, hi))); }; };
  var dated = function (hi) { return function (x, y) { var v = pgLate(x, y); return v && [Math.round(pgNum(v[0], hi)), pgNum(v[1], 1e15)]; }; };
  var out = {
    lv: pgEach(a.lv, b.lv, most(3)),
    dr: pgEach(a.dr, b.dr, function (x, y) { return pgLow(x || null, y || null); }),
    pb: pgEach(a.pb, b.pb, function (x, y) {
      x = pgObj(x); y = pgObj(y);
      var t = pgLow(x.t || null, y.t || null), v = pgLow(x.v, y.v);
      return t === null || v === null ? null : { t: t, v: v };
    }),
    g: pgEach(a.g, b.g, most(9999)),
    why: pgEach(a.why, b.why, dated(1)),
    sk: pgEach(a.sk, b.sk, dated(99999)),
    tries: pgEach(a.tries, b.tries, most(99999)),
    last: Math.max(pgNum(a.last, 1e15), pgNum(b.last, 1e15))
  };
  // lifetime ounces: the larger of each, never the sum. A reset beats everything from before it.
  var la = pgObj(a.life), lb = pgObj(b.life), rs = Math.max(pgNum(la.rs, 1e15), pgNum(lb.rs, 1e15));
  if (pgNum(la.rs, 1e15) < rs) la = {};
  if (pgNum(lb.rs, 1e15) < rs) lb = {};
  out.life = { rec: Math.max(pgNum(la.rec, 1e9), pgNum(lb.rec, 1e9)), vent: Math.max(pgNum(la.vent, 1e9), pgNum(lb.vent, 1e9)), rs: rs };
  // last 10 jobs: both lists together, the same job once, newest 10
  var seen = {}, jobs = [];
  [a.miss, b.miss].forEach(function (list) {
    (Array.isArray(list) ? list : []).forEach(function (j) {
      j = pgObj(j);
      if (!Array.isArray(j.i)) return;
      var e = { t: pgNum(j.t, 1e15), i: j.i.filter(Array.isArray).slice(0, 40).map(function (x) { return [String(x[0]).slice(0, 90), x[1] ? 1 : 0, String(x[2] || '').slice(0, 12)]; }) }, s = JSON.stringify(e);
      if (seen[s] || (rs && e.t <= rs)) return;
      seen[s] = 1; jobs.push({ t: e.t, s: s, e: e });
    });
  });
  jobs.sort(function (x, y) { return x.t - y.t || (x.s < y.s ? -1 : 1); });
  out.miss = jobs.slice(-10).map(function (j) { return j.e; });
  var h = pgLate(a.help, b.help);
  if (h && /^(std|guided|practice)$/.test(h[0])) out.help = [String(h[0]), pgNum(h[1], 1e15)];
  return out;
}
/* END PROGRESS MERGE */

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

/** Makes sure n more rows fit below the data. A new tab has only 1,000 rows. */
function room_(sh, n) {
  var short = sh.getLastRow() + n - sh.getMaxRows();
  if (short > 0) sh.insertRowsAfter(sh.getMaxRows(), short + 500);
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
  try {
    var out = fn();
    SpreadsheetApp.flush(); // write it out before the next call gets the lock, so two students can't take the same name
    return out;
  } finally { lock.releaseLock(); }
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
function yes_(v) { return /^\s*(yes|y|true|x)\s*$/i.test(String(v || '')); }
function hidden_(row) { return yes_(row[R['Hidden']]); }
function cleanCode_(s) { return String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20); }
function nameKey_(s) { return cleanName_(s).toLowerCase(); }
function clampInt_(v, lo, hi) { v = Math.round(Number(v)); if (!isFinite(v)) v = lo; return Math.max(lo, Math.min(hi, v)); }
function clock_(s) { s = Math.round(s); var m = Math.floor(s / 60), r = s % 60; return m + ':' + (r < 10 ? '0' : '') + r; }
