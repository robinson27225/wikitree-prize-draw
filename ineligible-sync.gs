// Shared services for the WikiTree Prize Draw, kept in this spreadsheet:
//   * the ineligible list ("Ineligible" tab), changed by hosts
//   * the published participant table for Source-a-Thon ("Published Roster" tab), changed only with the admin code
//   * the published lists for the marathons and other events ("Published Connect-a-Thon", "Published Clean-a-Thon", "Published Other Event"
//     tabs): WikiTree IDs or attendee names, changed only with the admin code
//
// The tabs this script writes all start with "Published". It never writes to, and never reads from, any other tab you
// have, so your own tables (for example a tab named "Roster") are safe.
//
// For the weekend marathons the script also reads (never changes) your marathon spreadsheets, and the public
// Space:Prize_Winners page on WikiTree. See "Marathon spreadsheets" below. Run checkSetup once after filling them in.
//
// Two different codes:
//   PASSCODE        - host code. Lets a host read and edit the ineligible list and load the published tables.
//   ADMIN_PASSCODE  - admin code. Required to publish or remove a table or list, or to clear a whole ineligible list.
//                     It must be different from PASSCODE. Admin actions are refused while it is empty.

const PASSCODE = "";          // host code (optional; empty means no host code)
const ADMIN_PASSCODE = "";    // admin code (required for admin actions)

/* Marathon spreadsheets. Paste each one's ID (the long part of its address between /d/ and /edit). Leave one empty to
   turn that part off. These are private: keep them out of any public copy of this file. */
const HOSTS_SHEET_ID = "";    // "WikiTree Hosts": only WikiTree ID, Name and Type are read from the Hosts tab. Type "Team" never wins.
const TEAMS_SHEET_ID = "";    // "Marathon Teams with Divisions": ID, name, team and bib from the Everyone tab.
const DESK_SHEET_ID = "";     // "Marathon Desk": who signed up for each livecast, from the Livecasts tab.

const WT_API = "https://api.wikitree.com/api.php";
const WT_APP = "prizedraw";
const WINNERS_PAGE = "Space:Prize_Winners";
const MARATHONS = { sat: "Source-a-Thon", cat: "Connect-a-Thon", ecat: "Clean-a-Thon" };
const LIST_MAX_AGE_DAYS = 75;   // a list sent longer than this before the marathon belongs to an earlier one

const TAB = "Ineligible";
const ROSTER_TAB = "Published Roster";
const POOL_TABS = { cat: "Published Connect-a-Thon", ecat: "Published Clean-a-Thon", other: "Published Other Event" };
const RESERVED_TABS = [TAB, ROSTER_TAB].concat(Object.keys(POOL_TABS).map(k => POOL_TABS[k]));
const HEADER = ["WikiTree ID", "Date", "Timestamp", "Livecast"];  // Date = which list this is: a marathon weekend's Friday, or an event
const ROSTER_HEADER = ["WikiTreeID", "Name", "Team", "Bib#", "Note", "Image"];
const POOL_HEADER = ["Value", "Name", "Team", "Note"];

const HOST_ACTIONS = { list: 1, add: 1, remove: 1, getRoster: 1, getPool: 1, marathon: 1 };
const ADMIN_ACTIONS = { adminCheck: 1, clear: 1, setRoster: 1, publishFromSheet: 1, clearRoster: 1, setPool: 1, publishPoolFromSheet: 1, clearPool: 1 };

function doGet() {
  return json_({ ok: true, message: "Draw service is running.", needsCode: String(PASSCODE).trim() !== "", adminCodeSet: String(ADMIN_PASSCODE).trim() !== "",
    marathon: { hosts: HOSTS_SHEET_ID !== "", teams: TEAMS_SHEET_ID !== "", desk: DESK_SHEET_ID !== "" } });
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: "bad request" }); }
  const action = String(req.action || "");

  if (ADMIN_ACTIONS[action]) {
    const err = adminError_(req.adminCode);
    if (err) return json_({ ok: false, error: err });
  } else if (HOST_ACTIONS[action]) {
    if (!codeOk_(req.code) && adminError_(req.adminCode) !== null) return json_({ ok: false, error: "bad code" });
  } else {
    return json_({ ok: false, error: "bad request" });
  }

  // These don't change the ineligible list, and some wait on WikiTree, so they don't hold up other hosts.
  if (action === "marathon") return json_(Object.assign({ ok: true }, marathon_(req)));
  if (action === "setPool") return json_(Object.assign({ ok: true }, setPool_(req)));
  if (action === "publishPoolFromSheet") return json_(publishPoolFromSheet_(req));

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    if (action === "getRoster") return json_(Object.assign({ ok: true }, getRoster_(String(req.since || ""))));
    if (action === "adminCheck") return json_({ ok: true });
    if (action === "getPool") return json_(Object.assign({ ok: true }, getPool_(slotOf_(req), String(req.since || ""))));
    if (action === "clearPool") { clearPool_(slotOf_(req)); return json_({ ok: true }); }
    if (action === "setRoster") return json_(Object.assign({ ok: true }, setRoster_(req.rows)));
    if (action === "publishFromSheet") return json_(publishFromSheet_(String(req.tab || "")));
    if (action === "clearRoster") { clearRoster_(); return json_({ ok: true }); }

    const win = String(req.window || "");
    if (!win) return json_({ ok: false, error: "bad request" });
    const sh = sheet_();
    if (action === "add") add_(sh, win, req.ids || [], req.cast);
    else if (action === "remove") remove_(sh, win, req.ids || []);
    else if (action === "clear") remove_(sh, win, null);
    return json_({ ok: true, ids: list_(sh, win), winners: winners_(sh, win) });
  } finally {
    lock.releaseLock();
  }
}

/* ---------- codes ---------- */
function codeOk_(given) {
  const need = String(PASSCODE).trim();
  return need === "" || String(given == null ? "" : given).trim() === need;
}
function adminError_(given) {                                // null when the admin code is right
  const admin = String(ADMIN_PASSCODE).trim();
  if (admin === "") return "admin code not set";
  if (admin === String(PASSCODE).trim()) return "admin code must differ from host code";
  return String(given == null ? "" : given).trim() === admin ? null : "bad admin code";
}

/* ---------- ineligible list ---------- */
function sheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(TAB);
  if (!sh) sh = ss.insertSheet(TAB);
  if (sh.getLastRow() === 0) {                               // brand new or emptied tab: add the header row
    sh.getRange("A:B").setNumberFormat("@");                 // keep IDs and list names as plain text
    sh.appendRow(HEADER);
    sh.setFrozenRows(1);
  }
  return sh;
}
function key_(s) { return String(s).trim().toLowerCase().replace(/\s+/g, "_"); }
function winOf_(v, tz) { return v instanceof Date ? Utilities.formatDate(v, tz, "yyyy-MM-dd") : String(v).trim(); }
function tz_() { return SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(); }

// A row belongs to a list when its Date column equals that list's id. The header row never matches,
// so no row is ever skipped by position.
function list_(sh, win) {
  const tz = tz_();
  return sh.getDataRange().getValues()
    .filter(r => String(r[0]).trim() !== "" && winOf_(r[1], tz) === win)
    .map(r => String(r[0]).trim());
}
// A value that starts like a formula is stored as plain text.
function safe_(v) { const t = String(v); return /^[=+\-@]/.test(t) ? "'" + t : t; }
// cast is the livecast number when a winner is being recorded; it is left out for IDs typed by hand.
function add_(sh, win, ids, cast) {
  const n = Number(cast), live = n >= 1 && n <= 19 ? n : "";
  const have = new Set(list_(sh, win).map(key_));
  const rows = [];
  ids.forEach(id => {
    const k = key_(id);
    if (k && !have.has(k)) { have.add(k); rows.push([safe_(String(id).trim()), win, new Date().toISOString(), live]); }
    else if (k && live !== "") markCast_(sh, win, k, live);
  });
  if (rows.length) {
    if (String(sh.getRange(1, 4).getValue()).trim() === "") sh.getRange(1, 4).setValue("Livecast");
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, 4).setValues(rows);
  }
}
function markCast_(sh, win, k, cast) {
  const tz = tz_();
  const vals = sh.getDataRange().getValues();
  for (let i = 0; i < vals.length; i++) {
    if (winOf_(vals[i][1], tz) === win && key_(vals[i][0]) === k) sh.getRange(i + 1, 4).setValue(cast);
  }
}
// The winners recorded on this list, with the livecast each was drawn in.
function winners_(sh, win) {
  const tz = tz_();
  return sh.getDataRange().getValues()
    .filter(r => String(r[0]).trim() !== "" && winOf_(r[1], tz) === win && Number(r[3]) >= 1)
    .map(r => ({ id: String(r[0]).trim(), cast: Number(r[3]) }));
}
function remove_(sh, win, ids) {                            // ids === null removes the whole list
  const drop = ids === null ? null : new Set(ids.map(key_));
  const tz = tz_();
  const vals = sh.getDataRange().getValues();
  for (let i = vals.length - 1; i >= 0; i--) {
    if (winOf_(vals[i][1], tz) === win && (drop === null || drop.has(key_(vals[i][0])))) sh.deleteRow(i + 1);
  }
}

/* ---------- helpers for reading your own tabs ---------- */
function props_() { return PropertiesService.getScriptProperties(); }
function hnorm_(v) { return String(v).toLowerCase().replace(/[\s#_]/g, ""); }
function tabNames_(ss) { return ss.getSheets().map(s => s.getName()).filter(n => RESERVED_TABS.indexOf(n) < 0); }
// Finds the tab holding a participant table: the named one, or the first of your tabs with WikiTreeID and Bib#/Name headings.
// The tabs this script publishes to are never used as a source.
function participantTab_(ss, name, needBib) {
  if (name) return RESERVED_TABS.indexOf(name) >= 0 ? null : ss.getSheetByName(name);
  return ss.getSheets().find(s => {
    if (RESERVED_TABS.indexOf(s.getName()) >= 0 || s.getLastRow() < 2) return false;
    const h = s.getRange(1, 1, 1, Math.max(s.getLastColumn(), 4)).getValues()[0].map(hnorm_);
    const hasId = h.indexOf("wikitreeid") >= 0 || h.indexOf("id") >= 0;
    return hasId && (!needBib || h.indexOf("bib") >= 0 || h.indexOf("bibnumber") >= 0);
  }) || null;
}
function tabProblem_(ss, tabName) {
  return { ok: false, error: tabName ? "tab not found" : "no participants tab found", tabs: tabNames_(ss) };
}

/* ---------- published participant table (Source-a-Thon, with bibs) ---------- */
function getRoster_(since) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ROSTER_TAB);
  const updated = props_().getProperty("rosterUpdated") || "";
  if (!sh || sh.getLastRow() < 2 || !updated) return { rows: null, updated: "" };
  if (since && since === updated) return { unchanged: true, updated: updated };
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues().map(r => r.map(v => String(v).trim()));
  return { rows: rows, updated: updated };
}
function writeRoster_(rows) {                               // rows: [id, name, team, bib, note, image]
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(ROSTER_TAB);
  if (!sh) sh = ss.insertSheet(ROSTER_TAB);
  sh.clearContents();
  sh.getRange("A:F").setNumberFormat("@");                  // keep bib numbers like 007 as text
  sh.getRange(1, 1, 1, 6).setValues([ROSTER_HEADER]);
  sh.setFrozenRows(1);
  if (rows.length) sh.getRange(2, 1, rows.length, 6).setValues(rows.map(r => r.map(safe_)));
  const updated = new Date().toISOString();
  props_().setProperty("rosterUpdated", updated);
  return { count: rows.length, updated: updated };
}
function setRoster_(rows) {
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 5000) return { ok: false, error: "bad roster" };
  const clean = [];
  const seen = new Set();
  for (const r of rows) {
    if (!Array.isArray(r) || r.length < 4) continue;
    const id = String(r[0]).trim(), bib = String(r[3]).trim();
    if (!id || !bib || seen.has(key_(id))) continue;
    seen.add(key_(id));
    clean.push([id, String(r[1]).trim(), String(r[2]).trim(), bib, String(r[4] || "").trim(), String(r[5] || "").trim()]);
  }
  if (!clean.length) return { ok: false, error: "bad roster" };
  return writeRoster_(clean);
}
function clearRoster_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ROSTER_TAB);
  if (sh) sh.clearContents();
  props_().deleteProperty("rosterUpdated");
}
// Publishes the Source-a-Thon table that already lives in this spreadsheet (a tab with WikiTreeID and Bib# headings).
function publishFromSheet_(tabName) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = participantTab_(ss, tabName, true);
  if (!sh) return tabProblem_(ss, tabName);
  const vals = sh.getDataRange().getValues();
  const h = vals[0].map(hnorm_);
  const col = (...names) => h.findIndex(x => names.indexOf(x) >= 0);
  const ix = { id: col("wikitreeid", "id"), name: col("name"), team: col("team"), bib: col("bib", "bibnumber", "bibno"), img: col("image", "imageurl"), note: col("note", "notes") };
  if (ix.id < 0 || ix.name < 0 || ix.team < 0 || ix.bib < 0) return { ok: false, error: "missing columns" };
  const get = (r, i) => i >= 0 && r[i] != null ? String(r[i]).trim() : "";
  const rows = [];
  vals.slice(1).forEach(r => {
    const id = get(r, ix.id);
    let bib = get(r, ix.bib).replace(/\.0$/, "");
    if (!id || !bib) return;
    if (/^\d+$/.test(bib)) bib = ("000" + bib).slice(-Math.max(3, bib.length));
    rows.push([id, get(r, ix.name) || id, get(r, ix.team), bib, get(r, ix.note), get(r, ix.img)]);
  });
  const res = setRoster_(rows);
  if (res.ok === false) return res;
  return { ok: true, count: res.count, updated: res.updated, tab: sh.getName() };
}

/* ---------- published lists for Connect-a-Thon ("cat"), Clean-a-Thon ("ecat"), and other events ("other") ----------
   kind "ids": WikiTree IDs.  kind "names": attendee names (guests who are not on WikiTree).
   Each list carries its event name, an optional Random Participant tool challenge code (like ConnectAThon202604),
   and, for other events, a start and end in Eastern time as YYYYMMDDHHMMSS. */
function slotOf_(req) { return Object.prototype.hasOwnProperty.call(POOL_TABS, req.slot) ? req.slot : "other"; }
function pkey_(slot, name) { return "pool_" + slot + "_" + name; }

function getPool_(slot, since) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(POOL_TABS[slot]);
  const p = props_();
  const updated = p.getProperty(pkey_(slot, "updated")) || "";
  if (!sh || sh.getLastRow() < 2 || !updated) return { rows: null, updated: "", slot: slot };
  const meta = {
    slot: slot, updated: updated,
    kind: p.getProperty(pkey_(slot, "kind")) || "names", event: p.getProperty(pkey_(slot, "event")) || "",
    challenge: p.getProperty(pkey_(slot, "challenge")) || "", start: p.getProperty(pkey_(slot, "start")) || "", end: p.getProperty(pkey_(slot, "end")) || ""
  };
  if (since && since === updated) return Object.assign({ unchanged: true }, meta);
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().map(r => r.map(v => String(v).trim()));
  return Object.assign({ rows: rows }, meta);
}
// req: { slot, kind, event, challenge, start, end, rows: [[value, name, team, note], ...] }
function setPool_(req) {
  const slot = slotOf_(req);
  const kind = req.kind === "ids" ? "ids" : req.kind === "names" ? "names" : "";
  const event = String(req.event || "").trim().slice(0, 80);
  if (!kind || !event || !Array.isArray(req.rows) || req.rows.length === 0 || req.rows.length > 5000) return { ok: false, error: "bad list" };
  const challenge = String(req.challenge || "").trim();
  if (challenge && !/^[A-Za-z0-9_-]{2,60}$/.test(challenge)) return { ok: false, error: "bad challenge" };
  const start = String(req.start || "").trim(), end = String(req.end || "").trim();
  if ((start && !/^\d{14}$/.test(start)) || (end && !/^\d{14}$/.test(end)) || (start && end && start >= end)) return { ok: false, error: "bad dates" };

  const rows = [];
  const seen = new Set();
  req.rows.forEach(r => {
    const a = Array.isArray(r) ? r : [r];
    const value = String(a[0] == null ? "" : a[0]).trim();
    if (!value || seen.has(key_(value))) return;
    seen.add(key_(value));
    rows.push([value, String(a[1] || "").trim(), String(a[2] || "").trim(), String(a[3] || "").trim()]);
  });
  if (!rows.length) return { ok: false, error: "bad list" };
  const lookup = kind === "ids" ? enrich_(rows) : { filled: 0, error: "", noName: [], partName: [] };
  const updated = new Date().toISOString();

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(POOL_TABS[slot]);
  if (!sh) sh = ss.insertSheet(POOL_TABS[slot]);
  sh.clearContents();
  sh.getRange("A:D").setNumberFormat("@");
  sh.getRange(1, 1, 1, 4).setValues([POOL_HEADER]);
  sh.setFrozenRows(1);
  sh.getRange(2, 1, rows.length, 4).setValues(rows.map(r => r.map(safe_)));
  const p = props_();
  p.setProperty(pkey_(slot, "kind"), kind); p.setProperty(pkey_(slot, "event"), event); p.setProperty(pkey_(slot, "updated"), updated);
  p.setProperty(pkey_(slot, "challenge"), challenge); p.setProperty(pkey_(slot, "start"), start); p.setProperty(pkey_(slot, "end"), end);
  SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  return { count: rows.length, slot: slot, kind: kind, event: event, challenge: challenge, start: start, end: end, updated: updated, enriched: lookup.filled, lookupError: lookup.error, noName: lookup.noName, partName: lookup.partName };
}
// Publishes a list from a tab of this spreadsheet. IDs: a WikiTreeID (or ID) column; names: a Name column.
// Name, Team and Note columns are carried over, and anyone with a Note stays ineligible.
function publishPoolFromSheet_(req) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const tabName = String(req.tab || "").trim();
  const kind = req.kind === "names" ? "names" : "ids";
  const sh = participantTab_(ss, tabName, false);
  if (!sh) return tabProblem_(ss, tabName);
  const vals = sh.getDataRange().getValues();
  const h = vals[0].map(hnorm_);
  const col = (...names) => h.findIndex(x => names.indexOf(x) >= 0);
  const ix = { id: col("wikitreeid", "id"), name: col("name"), team: col("team"), note: col("note", "notes") };
  if ((kind === "ids" && ix.id < 0) || (kind === "names" && ix.name < 0)) return { ok: false, error: "missing columns" };
  const get = (r, i) => i >= 0 && r[i] != null ? String(r[i]).trim() : "";
  const rows = [];
  vals.slice(1).forEach(r => {
    const value = kind === "ids" ? get(r, ix.id) : get(r, ix.name);
    if (!value) return;
    rows.push([value, kind === "ids" ? get(r, ix.name) : "", get(r, ix.team), get(r, ix.note)]);
  });
  const res = setPool_(Object.assign({}, req, { kind: kind, rows: rows }));
  if (res.ok === false) return res;
  return Object.assign({ ok: true, tab: sh.getName() }, res);
}
function clearPool_(slot) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(POOL_TABS[slot]);
  if (sh) sh.clearContents();
  const p = props_();
  ["kind", "event", "updated", "challenge", "start", "end"].forEach(n => p.deleteProperty(pkey_(slot, n)));
}
// Fills in a name for WikiTree IDs that came without one, using WikiTree's public API. Best effort: if WikiTree is slow,
// rate-limits, or the lookup fails, the list is still published with IDs only, and the reason is reported.
// A private profile is not an error: it answers with no name or only part of one, so those IDs are reported back.
function enrich_(rows) {
  let filled = 0, error = "";
  const noName = [], partName = [];
  try {
    const need = rows.filter(r => !r[1]);
    for (let i = 0; i < need.length; i += 50) {
      const chunk = need.slice(i, i + 50);
      const url = "https://api.wikitree.com/api.php?action=getPeople&appId=prizedraw&fields=Name,RealName,LastNameCurrent&keys=" +
        chunk.map(r => encodeURIComponent(r[0])).join(",");
      const data = JSON.parse(UrlFetchApp.fetch(url, { muteHttpExceptions: true }).getContentText());
      const first = data && data[0] || {};
      if (first.status && first.status !== "" && !first.people) { error = String(first.status); break; }
      const people = first.people || {};
      const byName = {};
      Object.keys(people).forEach(k => { const q = people[k]; if (q && q.Name) byName[key_(q.Name)] = q; });
      chunk.forEach(r => {
        const q = byName[key_(r[0])];
        const parts = q ? [q.RealName, q.LastNameCurrent].filter(Boolean) : [];
        const name = parts.join(" ").trim();
        if (name) { r[1] = name; filled++; }
        if (!name) noName.push(r[0]);
        else if (parts.length < 2) partName.push(r[0]);
      });
    }
  } catch (err) { error = String(err && err.message || err); }
  return { filled: filled, error: error, noName: noName, partName: partName };
}

/* ---------- the weekend marathons ----------
   One request gives a host what the draw needs: the registered participants, who is on the WikiTree Team, who has won a
   prize in the last six months, and who signed up to host this livecast. Email addresses are never read. */
function marathon_(req) {
  const type = Object.prototype.hasOwnProperty.call(MARATHONS, req.type) ? req.type : "other";
  const friday = /^\d{4}-\d{2}-\d{2}$/.test(String(req.friday || "")) ? String(req.friday) : "";
  const out = { list: null, team: [], teamProblem: "", past: null, signed: [], signedProblem: "" };
  // The page's address is public, so names and sign-ups are only handed out when a host code protects them.
  if (String(PASSCODE).trim() === "") { out.teamProblem = "no host code"; return out; }
  let hosts = [];
  try {
    if (!HOSTS_SHEET_ID) out.teamProblem = "not set up";
    else {
      hosts = hostRows_();
      out.team = hosts.filter(h => /^team$/i.test(h.type)).map(h => h.id);
    }
  } catch (err) { out.teamProblem = message_(err); }
  if (type === "other" || !friday) return out;

  try { out.list = TEAMS_SHEET_ID ? participants_(type, friday) : { rows: null, problem: "not set up" }; }
  catch (err) { out.list = { rows: null, problem: message_(err) }; }
  out.past = past_(friday);
  try {
    const at = new Date(String(req.castStart || ""));
    if (!DESK_SHEET_ID) out.signedProblem = "not set up";
    else if (!isNaN(at.getTime())) out.signed = signedUp_(MARATHONS[type], at, hosts);
  } catch (err) { out.signedProblem = message_(err); }
  return out;
}
function message_(err) { console.error(err && err.stack || err); return String(err && err.message || err).slice(0, 200); }
function name_(v) { return String(v || "").trim().toLowerCase().replace(/\s+/g, " "); }

// Reads only the named columns of a tab. The headings may be in any of the first five rows.
function columns_(sheet, headings) {
  if (!sheet) throw new Error("tab not found");
  const last = sheet.getLastRow(), width = sheet.getLastColumn();
  const top = sheet.getRange(1, 1, Math.max(1, Math.min(5, last)), Math.max(1, width)).getDisplayValues();
  for (let r = 0; r < top.length; r++) {
    const at = headings.map(h => top[r].map(name_).indexOf(name_(h)));
    if (at.indexOf(-1) >= 0) continue;
    const n = last - r - 1;
    const cols = at.map(c => n < 1 ? [] : sheet.getRange(r + 2, c + 1, n, 1).getDisplayValues());
    const rows = [];
    for (let i = 0; i < n; i++) rows.push(cols.map(c => c[i] ? String(c[i][0]).trim() : ""));
    return rows;
  }
  throw new Error("the column headings need to be " + headings.join(", "));
}

function hostRows_() {
  const tab = SpreadsheetApp.openById(HOSTS_SHEET_ID).getSheetByName("Hosts");
  return columns_(tab, ["WikiTree ID", "Name", "Type"]).filter(r => r[0])
    .map(r => ({ id: r[0].replace(/ /g, "_"), name: r[1], type: r[2] }));
}

// The Everyone tab, only when "Send lists to the hosts' sheet" was last used for this marathon.
function participants_(type, friday) {
  const book = SpreadsheetApp.openById(TEAMS_SHEET_ID);
  const totals = book.getSheetByName("Totals");
  const stamp = totals ? String(totals.getRange("A10").getDisplayValue()) : "";
  const m = stamp.match(/last sent (\d{1,2} [A-Za-z]+ \d{4}), (.*? ET) from (.*?)\.?$/);
  const info = { rows: null, problem: "", sent: m ? m[1] + ", " + m[2] : "", sentDay: m ? day_(m[1]) : "", from: m ? m[3] : "" };
  const letters = s => String(s).toLowerCase().replace(/[^a-z]/g, "");
  if (!m || !info.sentDay) { info.problem = "no send date"; return info; }
  if (letters(info.from).indexOf(letters(MARATHONS[type])) < 0) { info.problem = "another marathon"; return info; }
  if (info.sentDay < addDays_(friday, -LIST_MAX_AGE_DAYS)) { info.problem = "old list"; return info; }
  const rows = columns_(book.getSheetByName("Everyone"), ["WikiTree ID", "Name", "Team", "Bib"]).filter(r => r[0]);
  if (!rows.length) { info.problem = "empty"; return info; }
  info.rows = rows.map(r => [r[0].replace(/ /g, "_"), r[1], r[2], r[3]]);
  return info;
}

const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
// "5 October 2026" -> "2026-10-05", or "".
function day_(text) {
  const m = String(text).match(/^(\d{1,2})\s+([A-Za-z]{3,})\.?\s+(\d{4})$/);
  const month = m ? MONTH_NAMES.indexOf(m[2].slice(0, 3).toLowerCase()) : -1;
  return month < 0 ? "" : m[3] + "-" + String(month + 1).padStart(2, "0") + "-" + m[1].padStart(2, "0");
}
function addDays_(iso, n) { return new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10); }
function monthsBefore_(iso, n) {
  const y = +iso.slice(0, 4), m = +iso.slice(5, 7), d = +iso.slice(8, 10);
  const last = new Date(Date.UTC(y, m - n, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - n, Math.min(d, last))).toISOString().slice(0, 10);
}

/* ---------- past winners, from Space:Prize_Winners ---------- */

// The tables on the page, one section per heading: { title, end: "YYYY-MM-DD" or "", rows: [[id, event]], noId }.
function parseWinners_(wiki) {
  const sections = [];
  let section = { title: "", rows: [], noId: [] };
  let cells = [];
  const endRow = () => {
    if (cells.length > 1) {
      const id = cells[0].replace(/<[^>]*>/g, "").replace(/\[\[|\]\]/g, "").split("|")[0].trim().replace(/ /g, "_");
      if (/^[^\s\[\]{}|]+-\d+$/.test(id)) section.rows.push([id, cells[cells.length - 1]]);
      else if (id) section.noId.push(id);
    }
    cells = [];
  };
  const close = () => { endRow(); if (section.rows.length || section.noId.length) sections.push(section); };
  let inTable = false;
  String(wiki).split(/\r?\n/).forEach(raw => {
    const line = raw.trim();
    const head = line.match(/^(={2,6})\s*(.*?)\s*\1$/);
    if (head) {
      close();
      const dates = head[2].match(/\d{1,2}\s+[A-Za-z]{3,}\.?\s+\d{4}/g);
      section = { title: head[2], end: dates ? day_(dates[dates.length - 1]) : "", rows: [], noId: [] };
      inTable = false;
    } else if (line.indexOf("{|") === 0) { inTable = true; cells = []; }
    else if (line.indexOf("|}") === 0) { endRow(); inTable = false; }
    else if (!inTable) return;
    else if (line.indexOf("|-") === 0 || line.indexOf("!") === 0) endRow();
    else if (line.charAt(0) === "|" && line.charAt(1) !== "+") line.slice(1).split("||").forEach(c => cells.push(c.trim()));
  });
  close();
  return sections;
}

// Who can't win: everyone under "Current Event Winners", and under any heading dated within six months of the marathon.
function recentWinners_(sections, friday) {
  const cutoff = monthsBefore_(friday, 6);
  const ids = [], warnings = [], seen = {};
  sections.forEach(s => {
    const current = /current/i.test(s.title);
    if (!current && s.end && s.end < cutoff) return;
    if (!current && !s.end) warnings.push("The heading \"" + s.title + "\" has no date I can read, so its winners are counted as recent.");
    if (s.noId.length) warnings.push("No WikiTree ID for " + s.noId.join(", ") + " under \"" + s.title + "\".");
    s.rows.forEach(r => { const k = key_(r[0]); if (!seen[k]) { seen[k] = true; ids.push([r[0], r[1]]); } });
  });
  return { ids: ids, cutoff: cutoff, warnings: warnings };
}

function fetchWinners_() {
  const res = UrlFetchApp.fetch(WT_API, {
    method: "post", muteHttpExceptions: true,
    payload: { action: "getProfile", appId: WT_APP, key: WINNERS_PAGE, bioFormat: "wiki", fields: "Bio" }
  });
  if (res.getResponseCode() !== 200) throw new Error("WikiTree answered " + res.getResponseCode());
  const data = JSON.parse(res.getContentText());
  const first = (Array.isArray(data) ? data[0] : data) || {};
  const profile = first.profile || {};
  const sections = parseWinners_(profile.bio || profile.Bio || "");
  if (!sections.some(s => s.rows.length)) throw new Error("no winners could be read from " + WINNERS_PAGE);
  return sections;
}

function keep_(cache, props, text) {
  try { cache.put("winners", text, 300); } catch (err) { message_(err); }
  try {
    const n = Math.ceil(text.length / 2000);
    for (let i = 0; i < n; i++) props.setProperty("winnersGood" + i, text.slice(i * 2000, (i + 1) * 2000));
    props.setProperty("winnersGoodParts", String(n));
  } catch (err) { message_(err); }
}
function kept_(props) {
  let text = "";
  for (let i = 0; i < Number(props.getProperty("winnersGoodParts")); i++) text += props.getProperty("winnersGood" + i);
  return text;
}

// Read at most every five minutes. If WikiTree doesn't answer, the last copy that worked is used.
function past_(friday) {
  const cache = CacheService.getScriptCache(), props = props_();
  let kept = null;
  const cached = cache.get("winners");
  if (cached) kept = JSON.parse(cached);
  let problem = "";
  if (!kept) {
    try {
      kept = { at: new Date().toISOString(), sections: fetchWinners_() };
      keep_(cache, props, JSON.stringify(kept));
    } catch (err) {
      problem = message_(err);
      const good = kept_(props);
      if (good) kept = JSON.parse(good);
    }
  }
  if (!kept) return { ids: [], cutoff: monthsBefore_(friday, 6), warnings: [], asOf: "", problem: problem || "not read" };
  return Object.assign(recentWinners_(kept.sections, friday), { asOf: kept.at, problem: problem });
}

/* ---------- who signed up to host this livecast ---------- */
function signedUp_(marathonName, at, hosts) {
  const tab = SpreadsheetApp.openById(DESK_SHEET_ID).getSheetByName("Livecasts");
  const want = Utilities.formatDate(at, "UTC", "EEE d MMM, HH:mm");
  const rows = columns_(tab, ["Marathon", "Starts (UTC)", "Lead host", "Co-hosts", "Backup"])
    .filter(r => name_(r[0]).indexOf(name_(marathonName)) >= 0 && r[1] === want);
  const out = [], seen = {};
  rows.forEach(r => [["lead host", r[2]], ["co-host", r[3]], ["backup", r[4]]].forEach(cell => {
    cell[1].split(/[,;\n]/).map(s => s.replace(/\*\s*$/, "").trim()).filter(Boolean).forEach(raw => {
      const m = raw.match(/^(.*?)\s*\(([^()\s]+-\d+)\)$/);
      const found = m ? hosts.filter(h => key_(h.id) === key_(m[2])) : hosts.filter(h => name_(h.name) === name_(raw));
      const host = found.length === 1 ? found[0] : null;       // two with the same name: the sheet has to say which
      const id = host ? host.id : m ? m[2] : "";
      const k = id ? key_(id) : name_(raw);
      if (seen[k]) return;
      seen[k] = true;
      out.push({ id: id, name: m ? m[1] : raw, role: cell[0], team: !!host && /^team$/i.test(host.type) });
    });
  }));
  return out;
}

/* ---------- run this once in the editor after filling in the IDs ---------- */
function checkSetup() {
  [["WikiTree Hosts", HOSTS_SHEET_ID], ["Marathon Teams with Divisions", TEAMS_SHEET_ID], ["Marathon Desk", DESK_SHEET_ID]].forEach(s => {
    if (!s[1]) return console.log(s[0] + ": no ID, so this part is off.");
    console.log(s[0] + ": can open \"" + SpreadsheetApp.openById(s[1]).getName() + "\"");
  });
  if (HOSTS_SHEET_ID) console.log("WikiTree Team members on the Hosts tab: " + hostRows_().filter(h => /^team$/i.test(h.type)).length);
  const past = past_(Utilities.formatDate(new Date(), "America/New_York", "yyyy-MM-dd"));
  console.log("Past winners in the last six months: " + past.ids.length + (past.problem ? " (problem: " + past.problem + ")" : ""));
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
