// Reading the real workforce workbook, as it actually is.
//
// The workbook he works in (EG Virtual-CSR-Eng) is a live spreadsheet, not a data
// export: Scheduler and Action Plan are computed views whose cells are formulas
// with no stored results, so nothing can read them. The inputs that do carry
// values are:
//
//   Intelcia HC    - the master register: ID, EWFM, NetworkID, name, TL, site,
//                    LOB, status, module (off/work pattern), shift bag.
//   Insert         - the shift input: ID, site, module, hours, EST (start),
//                    CLT (end), shift bag.
//   Restriction    - LEAVES / SHIFTS / OFF / Restrictions columns plus the
//                    ID / EWFM / Name / TL register.
//
// So this module reads those three, and the interval heads are computed from the
// start times and the module pattern rather than read from Scheduler.
//
// Everything here runs in the browser, on his machine. Nothing is uploaded.

const norm = (v) => (v == null ? "" : String(v).trim());
const normKey = (v) => norm(v).toLowerCase().replace(/[\s_]+/g, "");

// Find a column by any of the names it goes by, in a header row.
function findCol(header, names) {
  const keys = header.map(normKey);
  for (const name of names) {
    const k = normKey(name);
    const exact = keys.indexOf(k);
    if (exact !== -1) return exact;
  }
  for (const name of names) {
    const k = normKey(name);
    const loose = keys.findIndex((h) => h && (h.includes(k) || k.includes(h)));
    if (loose !== -1) return loose;
  }
  return -1;
}

// "06:00:00", "06:00", a Date, or an Excel day fraction -> minutes from midnight.
export function toMinutes(value) {
  if (value == null || value === "") return null;
  if (value instanceof Date) return value.getHours() * 60 + value.getMinutes();
  if (typeof value === "number") {
    if (value >= 0 && value < 1) return Math.round(value * 24 * 60);
    if (value >= 1 && value < 2) return Math.round((value % 1) * 24 * 60);
    return null;
  }
  const m = norm(value).match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

// "OFF (3) - W (4) - OFF (3)" -> { off: 3, work: 4, pattern: "OFF (3) - W (4)" }
export function parseModule(value) {
  const text = norm(value);
  if (!text) return null;
  const off = text.match(/OFF\s*\((\d+)\)/i);
  const work = text.match(/\bW\s*\((\d+)\)/i);
  return {
    pattern: text,
    off: off ? Number(off[1]) : null,
    work: work ? Number(work[1]) : null,
  };
}

function headerRowIndex(rows, wanted, limit = 8) {
  for (let i = 0; i < Math.min(limit, rows.length); i++) {
    const row = rows[i] || [];
    const hits = wanted.filter((w) => findCol(row, [w]) !== -1).length;
    if (hits >= Math.min(2, wanted.length)) return i;
  }
  return 0;
}

// ---------------------------------------------------------------- the register
export function parseMaster(rows) {
  const h = headerRowIndex(rows, ["Intelcia ID", "Full Name", "TL Name"]);
  const header = rows[h] || [];
  const c = {
    id: findCol(header, ["Intelcia ID", "ID"]),
    ewfm: findCol(header, ["EWFMID", "EWFM"]),
    networkId: findCol(header, ["NetworkID", "Network ID"]),
    name: findCol(header, ["Full Name", "Name"]),
    tl: findCol(header, ["TL Name", "TL"]),
    site: findCol(header, ["Site"]),
    lob: findCol(header, ["LOB", "Site/LOB"]),
    status: findCol(header, ["Status"]),
    module: findCol(header, ["Module"]),
    shiftBag: findCol(header, ["DST Shift Bag", "Shift Bag"]),
  };
  const agents = [];
  for (let r = h + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const id = norm(row[c.id]);
    if (!id || /^total/i.test(id)) continue;
    agents.push({
      id,
      ewfm: c.ewfm >= 0 ? norm(row[c.ewfm]) : "",
      networkId: c.networkId >= 0 ? norm(row[c.networkId]) : "",
      name: c.name >= 0 ? norm(row[c.name]) : "",
      tl: c.tl >= 0 ? norm(row[c.tl]) : "",
      site: c.site >= 0 ? norm(row[c.site]) : "",
      lob: c.lob >= 0 ? norm(row[c.lob]) : "",
      status: c.status >= 0 ? norm(row[c.status]) : "",
      module: c.module >= 0 ? norm(row[c.module]) : "",
      shiftBag: c.shiftBag >= 0 ? norm(row[c.shiftBag]) : "",
      row: r + 1,
    });
  }
  return { agents, columns: c, headerRow: h + 1 };
}

// ---------------------------------------------------------------- the shifts
export function parseShifts(rows) {
  const h = headerRowIndex(rows, ["Intelcia ID", "EST"]);
  const header = rows[h] || [];
  const c = {
    id: findCol(header, ["Intelcia ID", "ID"]),
    site: findCol(header, ["Site"]),
    module: findCol(header, ["Module"]),
    hours: findCol(header, ["Hours"]),
    est: findCol(header, ["EST", "Start"]),
    clt: findCol(header, ["CLT", "End"]),
    shiftBag: findCol(header, ["Shift Bag"]),
  };
  const shifts = [];
  const problems = [];
  for (let r = h + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const id = norm(row[c.id]);
    if (!id) continue;
    const startMin = c.est >= 0 ? toMinutes(row[c.est]) : null;
    const endMin = c.clt >= 0 ? toMinutes(row[c.clt]) : null;
    const hours = c.hours >= 0 ? Number(row[c.hours]) : NaN;
    if (startMin == null && !(hours > 0)) {
      problems.push({ id, row: r + 1, reason: "no start time and no hours" });
      continue;
    }
    shifts.push({
      id,
      site: c.site >= 0 ? norm(row[c.site]) : "",
      module: c.module >= 0 ? norm(row[c.module]) : "",
      hours: Number.isFinite(hours) ? hours : null,
      startMin,
      endMin,
      shiftBag: c.shiftBag >= 0 ? norm(row[c.shiftBag]) : "",
      row: r + 1,
    });
  }
  return { shifts, columns: c, problems, headerRow: h + 1 };
}

// ---------------------------------------------------------------- restrictions
// Two blocks on one sheet: the four restriction columns on the left, the ID
// register on the right. Read both by header, not by fixed position.
export function parseRestrictions(rows) {
  const header = rows[0] || [];
  const cols = {
    leaves: findCol(header, ["LEAVES"]),
    shifts: findCol(header, ["SHIFTS"]),
    off: findCol(header, ["OFF"]),
    restrictions: findCol(header, ["Restrictions"]),
    id: findCol(header, ["ID"]),
    ewfm: findCol(header, ["EWFM"]),
    name: findCol(header, ["Name"]),
    tl: findCol(header, ["TL"]),
    lob: findCol(header, ["LOB"]),
    site: findCol(header, ["Site"]),
  };
  const columnOf = (idx) => {
    const out = [];
    if (idx < 0) return out;
    for (let r = 1; r < rows.length; r++) {
      const v = norm((rows[r] || [])[idx]);
      if (v) out.push({ row: r + 1, value: v });
    }
    return out;
  };
  const register = [];
  if (cols.id >= 0) {
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const id = norm(row[cols.id]);
      if (!id || /^id$/i.test(id)) continue;
      register.push({
        id,
        ewfm: cols.ewfm >= 0 ? norm(row[cols.ewfm]) : "",
        name: cols.name >= 0 ? norm(row[cols.name]) : "",
        tl: cols.tl >= 0 ? norm(row[cols.tl]) : "",
        lob: cols.lob >= 0 ? norm(row[cols.lob]) : "",
        site: cols.site >= 0 ? norm(row[cols.site]) : "",
        row: r + 1,
      });
    }
  }
  return {
    leaves: columnOf(cols.leaves),
    shiftPrefs: columnOf(cols.shifts),
    offPrefs: columnOf(cols.off),
    restrictions: columnOf(cols.restrictions),
    register,
    columns: cols,
  };
}

// ---------------------------------------------------------------- the schedule
// A 9-hour shift is 9 hours at work: 8 on the phone, and a 1-hour break split
// 15 + 15 + 30 placed inside the shift - the same rule the planner uses. An
// agent is not counted while on a break, so the peak-hour heads are the heads
// that are actually there.
export function breakPlan(spanMin, opts = {}) {
  if (spanMin >= 540) {
    const meal = opts.mealMin == null ? 30 : opts.mealMin;
    const first = Math.min(opts.firstBreakMin == null ? 120 : opts.firstBreakMin, Math.max(0, spanMin - 60));
    const last = Math.max(first + 15, spanMin - 120);
    const middle = Math.max(first + 15, Math.round((first + last) / 2 - meal / 2));
    return [
      { startMin: first, durMin: 15, kind: "break" },
      { startMin: middle, durMin: meal, kind: "meal" },
      { startMin: last, durMin: 15, kind: "break" },
    ];
  }
  if (spanMin >= 480) {
    const first = Math.min(120, Math.max(0, spanMin - 60));
    return [
      { startMin: first, durMin: 15, kind: "break" },
      { startMin: Math.max(first + 15, spanMin - 120), durMin: 15, kind: "break" },
    ];
  }
  if (spanMin >= 360) return [{ startMin: Math.round(spanMin / 2), durMin: 15, kind: "break" }];
  return [];
}

// Heads per interval, counting each shift minute by minute so a break that
// straddles an interval costs exactly the part of the interval it covers.
export function intervalHeads(shifts, opts = {}) {
  const intervalMin = opts.intervalMin || 30;
  const dayMin = 24 * 60;
  const slots = Math.ceil(dayMin / intervalMin);
  const minutes = new Array(dayMin).fill(0);
  let placed = 0;
  const skipped = [];
  const breaks = [];

  for (const s of shifts) {
    const hours = s.hours || (s.startMin != null && s.endMin != null ? ((s.endMin - s.startMin + dayMin) % dayMin) / 60 : null);
    if (s.startMin == null || !(hours > 0)) {
      skipped.push({ id: s.id, reason: "no start time or hours" });
      continue;
    }
    const spanMin = Math.round(hours * 60);
    const start = s.startMin;
    const plan = breakPlan(spanMin, opts);
    const onBreak = new Set();
    for (const b of plan) for (let m = 0; m < b.durMin; m++) onBreak.add(b.startMin + m);
    for (let m = 0; m < spanMin; m++) {
      if (onBreak.has(m)) continue;
      minutes[(start + m) % dayMin] += 1;
    }
    breaks.push({ id: s.id, startMin: start, spanMin, breaks: plan.map((b) => ({ at: (start + b.startMin) % dayMin, durMin: b.durMin, kind: b.kind })) });
    placed += 1;
  }

  const heads = [];
  for (let i = 0; i < slots; i++) {
    let sum = 0;
    for (let m = 0; m < intervalMin; m++) sum += minutes[(i * intervalMin + m) % dayMin];
    heads.push(Math.round((sum / intervalMin) * 100) / 100);
  }
  const breakMinutes = breaks.reduce((sum, b) => sum + b.breaks.reduce((x, y) => x + y.durMin, 0), 0);
  return { intervalMin, heads, placed, skipped, slots, breaks, breakMinutes };
}

// Which sheets this workbook actually has, and whether each one is readable.
export function readWorkbookShape(sheetNames, sheetRowCounts = {}) {
  const wanted = {
    master: ["Intelcia HC"],
    shifts: ["Insert"],
    restrictions: ["Restriction"],
    schedulerView: ["Scheduler"],
    actionPlanView: ["Action Plan"],
    people: ["Teleopti-People"],
    leavers: ["Intelcia Leavers"],
    breakdown: ["CSR Breakdown"],
  };
  const recognised = {};
  for (const [key, names] of Object.entries(wanted)) {
    const found = names.find((n) => sheetNames.includes(n));
    recognised[key] = found ? { sheet: found, rows: sheetRowCounts[found] ?? null } : null;
  }
  const unknown = sheetNames.filter((n) => !Object.values(recognised).some((r) => r && r.sheet === n));
  return {
    recognised,
    unknown,
    readable: ["master", "shifts", "restrictions"].filter((k) => recognised[k]),
    viewsOnly: ["schedulerView", "actionPlanView"].filter((k) => recognised[k]),
  };
}

// ---------------------------------------------------------------- whole workbook
// Take the sheets the file reader produced and pull the three that carry values.
function sheetRows(sheet) {
  const header = sheet.headers.slice();
  const rows = [header, ...sheet.rows.map((r) => header.map((h) => r[h]))];
  return rows;
}

export function rosterFromSheets(sheets) {
  const names = sheets.map((s) => s.name);
  const counts = Object.fromEntries(sheets.map((s) => [s.name, s.rowCount]));
  const shape = readWorkbookShape(names, counts);
  const byName = (n) => sheets.find((s) => s.name === n);
  const masterSheet = shape.recognised.master && byName(shape.recognised.master.sheet);
  const shiftSheet = shape.recognised.shifts && byName(shape.recognised.shifts.sheet);
  const restrictionSheet = shape.recognised.restrictions && byName(shape.recognised.restrictions.sheet);

  const master = masterSheet ? parseMaster(sheetRows(masterSheet)) : null;
  const shifts = shiftSheet ? parseShifts(sheetRows(shiftSheet)) : null;
  const restrictions = restrictionSheet ? parseRestrictions(sheetRows(restrictionSheet)) : null;

  const ids = new Set((master?.agents || []).map((a) => a.id));
  const matched = (shifts?.shifts || []).filter((s) => ids.has(s.id)).length;
  const unmatched = (shifts?.shifts || []).filter((s) => !ids.has(s.id)).map((s) => s.id);
  const withStart = (shifts?.shifts || []).filter((s) => s.startMin != null && (s.hours || s.endMin != null)).length;

  const heads = withStart ? intervalHeads(shifts.shifts, { intervalMin: 30 }) : null;
  const peak = heads ? heads.heads.reduce((best, v, i) => (v > best.heads ? { heads: v, slot: i } : best), { heads: 0, slot: 0 }) : null;

  return {
    shape,
    master,
    shifts,
    restrictions,
    summary: {
      agents: master?.agents.length || 0,
      shiftRows: shifts?.shifts.length || 0,
      shiftRowsWithStart: withStart,
      shiftProblems: shifts?.problems.length || 0,
      matchedToRegister: matched,
      unmatchedIds: unmatched.slice(0, 20),
      restrictionRows: restrictions
        ? restrictions.leaves.length + restrictions.shiftPrefs.length + restrictions.offPrefs.length + restrictions.restrictions.length
        : 0,
      registerRows: restrictions?.register.length || 0,
      peakHeads: peak?.heads || 0,
      peakAt: peak ? `${String(Math.floor((peak.slot * 30) / 60)).padStart(2, "0")}:${String((peak.slot * 30) % 60).padStart(2, "0")}` : null,
    },
    heads,
  };
}
