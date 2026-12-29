// Reading real spreadsheets: xlsx, xls and csv through the vendored SheetJS
// build, then column typing, forecast detection, table queries and a
// capacity plan computed from the file's own numbers.

import { fmtTime, round } from "./engine.js";
import { requiredAgents } from "./erlang.js";

const xlsx = () => {
  const lib = globalThis.XLSX;
  if (!lib) throw new Error("spreadsheet reader not loaded");
  return lib;
};

// ------------------------------------------------------------------ parse

const isDate = (v) => v instanceof Date && !Number.isNaN(v.getTime());

function normalizeCell(v) {
  if (v == null) return null;
  if (isDate(v)) return v;
  if (typeof v === "string") {
    const t = v.trim();
    return t === "" ? null : t;
  }
  return v;
}

function looksLikeHeader(row) {
  const cells = row.map(normalizeCell).filter((c) => c !== null);
  if (cells.length < 2) return false;
  const strings = cells.filter((c) => typeof c === "string" && !/^-?\d+([.,]\d+)?$/.test(c));
  return strings.length >= Math.max(2, Math.ceil(cells.length * 0.5));
}

function dedupe(headers) {
  const seen = new Map();
  return headers.map((h, i) => {
    const base = String(h ?? "").trim() || `col${i + 1}`;
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    return n === 0 ? base : `${base}_${n + 1}`;
  });
}

function inferType(values) {
  const clean = values.filter((v) => v != null && v !== "");
  if (!clean.length) return "empty";
  const dates = clean.filter(isDate).length;
  const nums = clean.filter((v) => typeof v === "number").length;
  const timeStrings = clean.filter((v) => typeof v === "string" && /^\d{1,2}:\d{2}(:\d{2})?$/.test(v.trim())).length;
  const fractions = clean.filter((v) => typeof v === "number" && v > 0 && v < 1).length;
  const total = clean.length;
  if (dates / total > 0.7) return "date";
  if (timeStrings / total > 0.7) return "time";
  if (nums / total > 0.7) return fractions / total > 0.7 ? "time" : "number";
  return "text";
}

export function sheetFromAoa(name, aoa) {
  if (!aoa.length) return null;
  let headerIndex = -1;
  for (let i = 0; i < Math.min(aoa.length, 8); i++) {
    if (looksLikeHeader(aoa[i] || [])) {
      headerIndex = i;
      break;
    }
  }
  const headers = headerIndex >= 0 ? dedupe(aoa[headerIndex]) : dedupe((aoa[0] || []).map((_, i) => `col${i + 1}`));
  const dataRows = aoa.slice(headerIndex + 1).filter((r) => r && r.some((c) => normalizeCell(c) !== null));
  const rows = dataRows.map((r) => {
    const o = {};
    headers.forEach((h, i) => {
      o[h] = normalizeCell(r[i]);
    });
    return o;
  });
  const columns = headers.map((h) => {
    const values = rows.map((r) => r[h]);
    return { name: h, type: inferType(values) };
  });
  return { name, headers, columns, rows, rowCount: rows.length, headerIndex };
}

function splitDelimitedLine(line, delim) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === delim) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

function coerce(text) {
  const t = text.trim();
  if (t === "") return null;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t;
}

export function parseDelimited(text, name = "csv") {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (!lines.length) throw new Error("that file is empty");
  const first = lines[0];
  const delim = [",", ";", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const aoa = lines.map((l) => splitDelimitedLine(l, delim).map(coerce));
  return sheetFromAoa(name, aoa);
}

export function parseWorkbook(data, filename = "upload") {
  const isText = /\.(csv|tsv|txt)$/i.test(filename);
  if (isText) {
    const text = typeof data === "string" ? data : new TextDecoder().decode(data);
    const sheet = parseDelimited(text, filename.replace(/\.[^.]+$/, ""));
    if (!sheet) throw new Error("no readable rows in that file");
    return { filename, sheets: [sheet] };
  }
  const X = xlsx();
  const wb = X.read(new Uint8Array(data), { type: "array", cellDates: true });
  const sheets = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    const aoa = X.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
    const sheet = sheetFromAoa(name, aoa);
    if (sheet && sheet.rowCount) sheets.push(sheet);
  }
  if (!sheets.length) throw new Error("no readable rows in that file");
  return { filename, sheets };
}

// ------------------------------------------------------------------ text

export function describeSheet(sheet, sample = 5) {
  const cols = sheet.columns.map((c) => `${c.name} (${c.type})`).join(", ");
  const sampleRows = sheet.rows.slice(0, sample).map((r) => sheet.headers.map((h) => cellText(r[h])).join(" | "));
  return [
    `Sheet "${sheet.name}": ${sheet.rowCount} rows, columns: ${cols}.`,
    sheet.headers.join(" | "),
    ...sampleRows,
  ].join("\n");
}

export function cellText(v) {
  if (v == null) return "";
  if (isDate(v)) return v.toISOString().slice(0, 10);
  if (typeof v === "number") return String(round(v, 2));
  return String(v);
}

export function minutesOf(v) {
  if (isDate(v)) return v.getHours() * 60 + v.getMinutes();
  if (typeof v === "number") {
    if (v >= 0 && v < 1) return Math.round(v * 1440);
    if (v >= 0 && v <= 24) return Math.round(v * 60);
    return null;
  }
  if (typeof v === "string") {
    const m = v.trim().match(/^(\d{1,2}):(\d{2})/);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
    const n = Number(v);
    if (Number.isFinite(n)) return n >= 0 && n < 1 ? Math.round(n * 1440) : Math.round(n * 60);
  }
  return null;
}

// ------------------------------------------------- adherence from a sheet

// An adherence export is one row per agent per interval: who, when, what the
// schedule asked for, and what the system recorded. Column names vary by vendor,
// so the columns are guessed from their headers and every guess is reported back
// so the page can say which columns it used.
const ADHERENCE_PATTERNS = {
  agent: [/agent/i, /name/i, /employee/i, /advisor/i, /^rep/i, /user/i, /login/i],
  time: [/^time$/i, /interval/i, /^start/i, /slot/i, /period/i, /hour/i],
  minutes: [/minutes/i, /^mins?$/i, /duration/i, /length/i],
  scheduled: [/schedul/i, /planned/i, /roster/i, /required/i, /^plan/i],
  date: [/date/i, /^day$/i, /business day/i],
  actual: [/actual/i, /recorded/i, /logged/i, /worked/i, /^state$/i, /activity/i, /status/i],
};

const pickColumn = (sheet, kind) => {
  const scored = sheet.columns
    .map((c) => ({ c, s: ADHERENCE_PATTERNS[kind].reduce((score, re) => (re.test(c.name) ? score + 1 : score), 0) }))
    .sort((a, b) => b.s - a.s);
  return scored[0] && scored[0].s > 0 ? scored[0].c.name : null;
};

export function adherenceFromSheet(sheet, mapping = {}) {
  const agentCol = mapping.agentCol || pickColumn(sheet, "agent");
  const timeCol = mapping.timeCol || pickColumn(sheet, "time");
  const minutesCol = mapping.minutesCol || pickColumn(sheet, "minutes");
  const scheduledCol = mapping.scheduledCol || pickColumn(sheet, "scheduled");
  const actualCol = mapping.actualCol || pickColumn(sheet, "actual");
  const dateCol = mapping.dateCol || pickColumn(sheet, "date");
  if (!agentCol) throw new Error("I could not find an agent column in that table.");
  if (!timeCol) throw new Error("I could not find an interval or start-time column in that table.");
  if (!scheduledCol && !actualCol)
    throw new Error("I could not find a scheduled-activity or recorded-activity column in that table.");

  const rows = [];
  for (const r of sheet.rows) {
    const agent = cellText(r[agentCol]).trim();
    const startMin = minutesOf(r[timeCol]);
    if (!agent || startMin == null) continue;
    const minutes = minutesCol ? Number(r[minutesCol]) : null;
    const scheduled = scheduledCol ? cellText(r[scheduledCol]).trim() : null;
    const actual = actualCol ? cellText(r[actualCol]).trim() : null;
    // A row with neither side filled in is not an absence, it is a blank row.
    if (!scheduled && !actual) continue;
    rows.push({
      agent,
      // A date makes the table a period; without one it is a single day.
      date: dateCol && r[dateCol] != null ? cellText(r[dateCol]) : null,
      startMin,
      minutes: Number.isFinite(minutes) && minutes > 0 ? minutes : null,
      scheduled: scheduled || null,
      actual: actual || null,
    });
  }
  if (!rows.length) throw new Error("No row had both an agent and a start time, so there is nothing to measure.");
  return {
    rows,
    mapping: { agentCol, timeCol, minutesCol, scheduledCol, actualCol, dateCol },
  };
}

// ------------------------------------------------------- column guessing

const PATTERNS = {
  time: [/^time$/i, /interval/i, /^start/i, /hour/i, /slot/i, /period/i, /from/i],
  volume: [/vol/i, /call/i, /contact/i, /offered/i, /arriv/i, /demand/i, /interaction/i, /ticket/i, /workload/i, /cases?$/i],
  aht: [/aht/i, /handle/i, /duration/i, /talk/i, /^avg.*time/i, /sec/i],
  date: [/date/i, /^day$/i, /business day/i],
};

function scoreColumn(col, kind) {
  return PATTERNS[kind].reduce((score, re) => (re.test(col.name) ? score + 1 : score), 0);
}

export function detectColumns(sheet) {
  const pick = (kind, types) => {
    const candidates = sheet.columns
      .filter((c) => !types || types.includes(c.type))
      .map((c) => ({ c, s: scoreColumn(c, kind) }))
      .sort((a, b) => b.s - a.s);
    return candidates[0]?.s > 0 ? candidates[0].c.name : null;
  };
  const timeCol = pick("time", ["time", "number", "text"]);
  const volumeCol = pick("volume", ["number"]);
  const ahtCol = pick("aht", ["number"]);
  // A real date column beats a day-name column ("Mon"): look at the values too.
  const dateScored = sheet.columns
    .map((c) => {
      const vals = sheet.rows.slice(0, 60).map((r) => r[c.name]).filter((v) => v != null);
      const isoish = vals.filter((v) => isDate(v) || (typeof v === "string" && /^\d{4}-\d{1,2}-\d{1,2}/.test(v.trim()))).length;
      const valueScore = vals.length && isoish / vals.length > 0.7 ? 3 : 0;
      return { name: c.name, score: valueScore + scoreColumn(c, "date") };
    })
    .sort((a, b) => b.score - a.score);
  const dateCol = dateScored[0] && dateScored[0].score > 0 ? dateScored[0].name : null;
  const notes = [];
  if (!timeCol) notes.push("no obvious time column");
  if (!volumeCol) notes.push("no obvious volume column");
  if (!ahtCol) notes.push("no obvious AHT column");
  return { timeCol, volumeCol, ahtCol, dateCol: dateCol === timeCol ? null : dateCol, notes };
}

// Turn a sheet into the engine's forecast input. If the sheet carries several
// dates, every date becomes its own day so the planner can see a week.
export function forecastFromSheet(sheet, mapping = {}) {
  const guessed = detectColumns(sheet);
  const timeCol = mapping.timeCol || guessed.timeCol;
  const volumeCol = mapping.volumeCol || guessed.volumeCol;
  const ahtCol = mapping.ahtCol || guessed.ahtCol;
  const dateCol = mapping.dateCol || guessed.dateCol;
  if (!timeCol) throw new Error("I could not find a time column; tell me which column holds the interval start.");
  if (!volumeCol) throw new Error("I could not find a volume column; tell me which column holds the volume.");

  const byDay = new Map();
  for (const r of sheet.rows) {
    const startMin = minutesOf(r[timeCol]);
    const volume = Number(r[volumeCol]);
    if (startMin == null || !Number.isFinite(volume)) continue;
    const aht = ahtCol ? Number(r[ahtCol]) : 300;
    const label = dateCol && r[dateCol] != null ? cellText(r[dateCol]) : mapping.date || sheet.name;
    if (!byDay.has(label)) byDay.set(label, []);
    byDay.get(label).push({ startMin, volume: Math.max(0, volume), ahtSec: Number.isFinite(aht) && aht > 0 ? aht : 300 });
  }
  if (!byDay.size) throw new Error("I need at least one row with a time and a volume.");

  const days = [];
  for (const [label, rows] of byDay) {
    rows.sort((a, b) => a.startMin - b.startMin);
    if (rows.length < 2) continue;
    const gap = rows[1].startMin - rows[0].startMin;
    const intervalMin = gap > 0 && gap <= 120 ? gap : 30;
    days.push({
      label,
      date: label,
      openMin: rows[0].startMin,
      closeMin: rows[rows.length - 1].startMin + intervalMin,
      intervalMin,
      rows,
    });
  }
  if (!days.length) throw new Error("I need at least two intervals with a time and a volume.");
  days.sort((a, b) => String(a.label).localeCompare(String(b.label)));
  return { days, mapping: { timeCol, volumeCol, ahtCol, dateCol } };
}

// ------------------------------------------------------------- table ops

export function tableStats(sheet) {
  const out = {};
  for (const col of sheet.columns) {
    const vals = sheet.rows.map((r) => r[col.name]).filter((v) => v != null);
    if (col.type === "number") {
      const nums = vals.map(Number).filter((n) => Number.isFinite(n));
      if (!nums.length) continue;
      const sum = nums.reduce((a, b) => a + b, 0);
      out[col.name] = {
        type: "number",
        count: nums.length,
        sum: round(sum, 2),
        mean: round(sum / nums.length, 2),
        min: round(Math.min(...nums), 2),
        max: round(Math.max(...nums), 2),
      };
    } else if (col.type === "date") {
      const dates = vals.filter(isDate).sort((a, b) => a - b);
      if (dates.length) out[col.name] = { type: "date", count: dates.length, from: dates[0].toISOString().slice(0, 10), to: dates[dates.length - 1].toISOString().slice(0, 10) };
    } else {
      out[col.name] = { type: col.type, count: vals.length, distinct: new Set(vals.map(cellText)).size };
    }
  }
  return out;
}

const cmp = (op, a, b) => {
  switch (op) {
    case "=": case "==": return a == b; // eslint-disable-line eqeqeq
    case "!=": return a != b; // eslint-disable-line eqeqeq
    case ">": return Number(a) > Number(b);
    case ">=": return Number(a) >= Number(b);
    case "<": return Number(a) < Number(b);
    case "<=": return Number(a) <= Number(b);
    case "contains": return String(cellText(a)).toLowerCase().includes(String(b).toLowerCase());
    default: return false;
  }
};

export function tableQuery(sheet, q = {}) {
  let rows = [...sheet.rows];
  const filters = q.filter ? (Array.isArray(q.filter) ? q.filter : [q.filter]) : [];
  for (const f of filters) {
    if (!f || !f.column) continue;
    rows = rows.filter((r) => cmp(f.op || "=", r[f.column], f.value));
  }

  if (q.groupBy) {
    const groups = new Map();
    for (const r of rows) {
      const key = cellText(r[q.groupBy]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const col = q.aggregate?.column;
    const fn = (q.aggregate?.fn || "sum").toLowerCase();
    const out = [...groups.entries()].map(([key, rs]) => {
      let value = rs.length;
      if (col) {
        const nums = rs.map((r) => Number(r[col])).filter((n) => Number.isFinite(n));
        if (fn === "sum") value = round(nums.reduce((a, b) => a + b, 0), 2);
        else if (fn === "mean" || fn === "avg") value = nums.length ? round(nums.reduce((a, b) => a + b, 0) / nums.length, 2) : null;
        else if (fn === "min") value = nums.length ? round(Math.min(...nums), 2) : null;
        else if (fn === "max") value = nums.length ? round(Math.max(...nums), 2) : null;
        else if (fn === "count") value = nums.length;
      }
      return { key, value, rows: rs.length };
    });
    out.sort((a, b) => (q.sort?.dir === "asc" ? (a.value ?? 0) - (b.value ?? 0) : (b.value ?? 0) - (a.value ?? 0)));
    return { groupBy: q.groupBy, aggregate: { column: col || null, fn }, groups: out.slice(0, q.limit || 50) };
  }

  if (q.sort?.column) {
    const dir = q.sort.dir === "desc" ? -1 : 1;
    rows.sort((a, b) => {
      const x = a[q.sort.column];
      const y = b[q.sort.column];
      if (isDate(x) && isDate(y)) return (x - y) * dir;
      if (typeof x === "number" && typeof y === "number") return (x - y) * dir;
      return String(cellText(x)).localeCompare(String(cellText(y))) * dir;
    });
  }

  const select = Array.isArray(q.select) && q.select.length ? q.select : sheet.headers;
  const limit = Math.min(q.limit || 20, 200);
  const rowsOut = rows.slice(0, limit).map((r) => Object.fromEntries(select.map((c) => [c, r[c] instanceof Date ? r[c].toISOString().slice(0, 10) : r[c]])));
  return { matched: rows.length, returned: rowsOut.length, columns: select, rows: rowsOut };
}

// --------------------------------------------------------- capacity plan

// FTE requirement per day from a file's own numbers.
export function capacityPlan(sheet, opts = {}) {
  const guessed = detectColumns(sheet);
  const dateCol = opts.dateCol || guessed.dateCol;
  const timeCol = opts.timeCol || guessed.timeCol;
  const volumeCol = opts.volumeCol || guessed.volumeCol;
  const ahtCol = opts.ahtCol || guessed.ahtCol;
  if (!volumeCol) throw new Error("I could not find a volume column for the capacity plan.");

  // One FTE base for the whole tool: a 9-hour shift pays 8.5 hours, the same
  // figure the coverage plan uses. Two bases made the two plans disagree.
  const hoursPerFte = Number(opts.hoursPerFte) || 8.5;
  const shrinkagePct = Number(opts.shrinkagePct ?? 30);
  const absencePct = Number(opts.absencePct ?? 0);
  const params = {
    targetSL: Number(opts.targetSL ?? 0.8),
    targetAnswerSec: Number(opts.targetAnswerSec ?? 20),
    maxOccupancy: Number(opts.maxOccupancy ?? 0.85),
  };
  // Shrinkage and absence are separate deductions, exactly as in the coverage
  // plan: paid hours cover the work, the time off the phone, and the people who
  // do not turn up.
  const factor =
    (1 - Math.min(95, Math.max(0, shrinkagePct)) / 100) * (1 - Math.min(95, Math.max(0, absencePct)) / 100);

  const groups = new Map();
  for (const r of sheet.rows) {
    const volume = Number(r[volumeCol]);
    if (!Number.isFinite(volume)) continue;
    const aht = ahtCol ? Number(r[ahtCol]) : 300;
    const key = dateCol && r[dateCol] != null ? cellText(r[dateCol]) : "all rows";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ volume, ahtSec: Number.isFinite(aht) && aht > 0 ? aht : 300, startMin: timeCol ? minutesOf(r[timeCol]) : null });
  }

  const days = [];
  for (const [label, rows] of groups) {
    const volume = rows.reduce((s, r) => s + r.volume, 0);
    const workSec = rows.reduce((s, r) => s + r.volume * r.ahtSec, 0);
    const workloadHours = workSec / 3600;
    const paidHours = workloadHours / factor;
    let peakAgents = null;
    let intervalCount = 0;
    const timed = rows.filter((r) => r.startMin != null).sort((a, b) => a.startMin - b.startMin);
    if (timed.length >= 3) {
      const gaps = timed.slice(1).map((r, i) => r.startMin - timed[i].startMin).filter((g) => g > 0);
      const intervalMin = gaps.length ? Math.min(...gaps) : 30;
      const perInterval = timed.map((r) => {
        const load = (r.volume * r.ahtSec) / (intervalMin * 60);
        return requiredAgents({ load, ahtSec: r.ahtSec, targetSec: params.targetAnswerSec, targetSL: params.targetSL, maxOccupancy: params.maxOccupancy });
      });
      intervalCount = perInterval.length;
      peakAgents = Math.max(...perInterval.map((x) => x.agents));
    }
    days.push({
      label,
      volume: round(volume, 0),
      ahtSec: volume ? round(workSec / volume, 0) : null,
      workloadHours: round(workloadHours, 1),
      paidHours: round(paidHours, 1),
      fte: round(paidHours / hoursPerFte, 2),
      peakAgents,
      intervals: intervalCount,
    });
  }

  days.sort((a, b) => String(a.label).localeCompare(String(b.label)));
  const totalWorkload = days.reduce((s, d) => s + d.workloadHours, 0);
  const totalPaid = days.reduce((s, d) => s + d.paidHours, 0);
  const peakFte = Math.max(...days.map((d) => d.fte));
  const avgFte = totalPaid / days.length / hoursPerFte;
  const peakAgents = Math.max(...days.map((d) => d.peakAgents || 0));

  return {
    days,
    summary: {
      dayCount: days.length,
      totalVolume: round(days.reduce((s, d) => s + d.volume, 0), 0),
      totalWorkloadHours: round(totalWorkload, 1),
      totalPaidHours: round(totalPaid, 1),
      peakFte: round(peakFte, 2),
      averageFte: round(avgFte, 2),
      weeklyFte: round(totalPaid / (hoursPerFte * 5), 2),
      peakAgentsAtInterval: peakAgents || null,
      hoursPerFte,
      shrinkagePct,
      absencePct,
      targetSL: params.targetSL,
      targetAnswerSec: params.targetAnswerSec,
      maxOccupancy: params.maxOccupancy,
      hasIntradayProfile: days.some((d) => d.intervals >= 3),
    },
  };
}

export { fmtTime };

// ------------------------------------------------------------ reporting

export function composeCapacityReport(state) {
  const cap = state.capacity;
  if (!cap) return "";
  const s = cap.summary;
  const src = state.capacitySource || {};
  const lines = [];
  lines.push(`## Capacity plan — ${src.filename || "uploaded file"}${src.sheet ? ` / ${src.sheet}` : ""}`);
  lines.push("");
  lines.push(
    `${s.dayCount} day(s), ${s.totalVolume} interactions, ${s.totalWorkloadHours}h of work. ` +
      `At ${s.shrinkagePct}% shrinkage and ${s.absencePct}% absence that is ${s.totalPaidHours}h paid, or **${s.peakFte} FTE on the busiest day** ` +
      `(${s.averageFte} average, ${s.weeklyFte} FTE across a five-day week at ${s.hoursPerFte}h each).`,
  );
  lines.push("");
  lines.push(`Service level ${(s.targetSL * 100).toFixed(0)}% in ${s.targetAnswerSec}s, occupancy capped at ${(s.maxOccupancy * 100).toFixed(0)}%.`);
  if (s.hasIntradayProfile) lines.push(`Peak intraday requirement **${s.peakAgentsAtInterval} agents** on the busiest interval.`);
  lines.push("");
  lines.push("| Day | Volume | AHT | Workload h | Paid h | FTE | Peak agents |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const d of cap.days) {
    lines.push(`| ${d.label} | ${d.volume} | ${d.ahtSec ?? "-"} | ${d.workloadHours} | ${d.paidHours} | ${d.fte} | ${d.peakAgents ?? "-"} |`);
  }
  lines.push("");
  lines.push("## Assumptions");
  lines.push("");
  lines.push(`- One FTE delivers ${s.hoursPerFte} paid hours a day - a 9-hour shift, 8.5 paid, the same base the coverage plan uses.`);
  lines.push(`- Shrinkage ${s.shrinkagePct}% on top of the productive requirement.`);
  lines.push(`- Absence ${s.absencePct}% on top of shrinkage, kept separate as it is in the coverage plan.`);
  if (!s.hasIntradayProfile) lines.push("- The file has no intraday profile, so peak concurrency is not computed; FTE comes from daily hours.");
  lines.push("- Volumes and AHT are taken from the file as given.");
  return lines.join("\n");
}
