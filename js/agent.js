// The agent: a real tool loop over chat. Each turn the model picks one tool,
// we run it against real data, feed the result back, and repeat until it
// answers the user. A rule-based planner drives the same tools with no model.

import {
  normalizeForecast,
  computeRequirements,
  applyShrinkage,
  buildPlan,
  evaluatePlan,
  intervalDetail,
  intervalView,
  shortfallPlan,
  combinedShrinkage,
  shrinkageEffects,
  composeReport,
  DEFAULT_PARAMS,
  fmtTime,
  round,
} from "./engine.js";
import {
  describeSheet,
  detectColumns,
  forecastFromSheet,
  tableStats,
  tableQuery,
  capacityPlan,
  composeCapacityReport,
  cellText,
  minutesOf,
  adherenceFromSheet,
} from "./files.js";
import { forecastAccuracy, accuracyLines } from "./forecast-accuracy.js";
import { planUtilization, utilizationKpi, describeUtilization } from "./utilization.js";
import { measurePeriod, sampleAdherencePeriod, periodSentence, periodHeadline, periodDays, PERIODS } from "./adherence-period.js";
import {
  measureAdherence,
  spansFromIntervalPairs,
  sampleAdherenceDay,
  adherenceSentence,
  asaFromQueue,
  asaSentence,
  ADHERENCE_TARGET,
} from "./adherence-asa.js";
import { askModel, PROVIDERS } from "./providers.js";
import { search as kbSearch, passagesForPrompt, passagesForPage, loadKnowledgeBase, shelfSummary } from "./kb.js";
import { composeAnswer, renderAnswer } from "./kb-answer.js";
import { verifyAnswer, verifyText, checkArithmetic } from "./kb-verify.js";
import { challengeText, assumptionsFrom } from "./kb-adversary.js";
import {
  MODE,
  loadThread,
  saveThread,
  pushTurn,
  resolveFollowUp,
  detectMode,
  knowledgeTurn,
  gradeCheck,
  feedbackReply,
  subjectOf,
  stripModeWords,
} from "./thread.js";
import { dataBrief, dataQuestion, classifyDataQuestion, answerDataQuestion, dataUsedFor, hasArabic } from "./data-answers.js";

// ------------------------------------------------------------------ state

export function createState({ forecastInput = null, params = {}, files = [] } = {}) {
  const state = {
    forecast: null,
    days: [],
    selectedDay: 0,
    params: { ...DEFAULT_PARAMS, ...params },
    files: files.map((f, i) => ({ ...f, id: f.id ?? i })),
    requirements: null,
    staffing: null,
    plan: null,
    evaluation: null,
    capacity: null,
    capacitySource: null,
    report: "",
    // What the user told us about this line of business. The agent asks for
    // these before it schedules; until it has them the plan rests on defaults.
    shiftPatterns: null,
    operatingHours: null,
    patternsAsked: false,
    role: "analyst",
    whatIf: null,
    forecastProjection: null,
    hiringPlan: null,
    // The knowledge base: the index once it has loaded, the passages retrieved
    // this turn (which the page shows under the answer), and the last search.
    kbIndex: null,
    kbError: null,
    kbUsed: [],
    kb: null,
    // Which file the loaded numbers came from, and the figures the last answer
    // was computed from. An answer about his data is not a shelf answer: the
    // page shows which one it is looking at.
    forecastSource: null,
    dataUsed: null,
    dataAnswer: null,
  };
  if (forecastInput) addDay(state, normalizeForecast(forecastInput));
  return state;
}

export function addDay(state, forecast) {
  const day = { label: forecast.date || `day ${state.days.length + 1}`, forecast, requirements: null, staffing: null, plan: null, evaluation: null };
  state.days.push(day);
  state.selectedDay = state.days.length - 1;
  syncActive(state);
  return day;
}

export function syncActive(state) {
  const day = state.days[state.selectedDay] || state.days[0];
  if (!day) {
    state.forecast = null;
    state.requirements = state.staffing = state.plan = state.evaluation = null;
    return null;
  }
  state.forecast = day.forecast;
  state.requirements = day.requirements;
  state.staffing = day.staffing;
  state.plan = day.plan;
  state.evaluation = day.evaluation;
  return day;
}

// Utilization is a property of the built day, so it is recomputed whenever the
// plan is: the same paid hours, the same buckets, never a separate guess.
export function refreshUtilization(state) {
  if (!state.evaluation || !state.plan) {
    state.utilization = null;
    state.utilizationSentence = null;
    return null;
  }
  state.utilization = planUtilization(state.evaluation, { plan: state.plan, params: state.params });
  state.utilizationKpi = utilizationKpi(state.utilization);
  state.utilizationSentence = describeUtilization(state.utilization);
  return state.utilization;
}

function activeDay(state) {
  const day = state.days[state.selectedDay] || state.days[0];
  if (!day) throw new Error("no forecast is loaded yet: attach a file and load it, or use the sample day");
  return day;
}

function eachDay(state) {
  if (!state.days.length) throw new Error("no forecast is loaded yet: attach a file and load it, or use the sample day");
  return state.days;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// "09:00" | "9" | "9am" -> minutes from midnight
function parseTimeLoose(v) {
  if (v == null) return null;
  if (typeof v === "number") return v >= 0 && v <= 24 ? Math.round(v * 60) : null;
  const t = String(v).trim().toLowerCase();
  const m = t.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const mm = Number(m[2] || 0);
  if (m[3] === "pm" && h < 12) h += 12;
  if (m[3] === "am" && h === 12) h = 0;
  if (h > 24 || mm > 59) return null;
  return h * 60 + mm;
}

function resolveFile(state, ref) {
  if (!state.files || !state.files.length) throw new Error("no file is attached yet");
  if (ref == null || ref === "") return state.files[0];
  if (typeof ref === "number") return state.files[ref] || state.files[0];
  const s = String(ref).toLowerCase();
  return (
    state.files.find((f) => f.filename.toLowerCase() === s) ||
    state.files.find((f) => f.filename.toLowerCase().includes(s)) ||
    state.files[0]
  );
}

function resolveSheet(file, ref) {
  if (!file.sheets || !file.sheets.length) throw new Error("that file has no readable sheets");
  if (!ref) return file.sheets[0];
  const s = String(ref).toLowerCase();
  return file.sheets.find((x) => x.name.toLowerCase() === s) || file.sheets.find((x) => x.name.toLowerCase().includes(s)) || file.sheets[0];
}

function ensureRequirements(state) {
  const day = activeDay(state);
  if (!day.requirements) day.requirements = computeRequirements(day.forecast, state.params);
  if (!day.staffing) day.staffing = applyShrinkage(day.requirements, state.params.shrinkagePct, state.params.absencePct);
  syncActive(state);
  return day.requirements;
}

function ensureStaffing(state) {
  ensureRequirements(state);
  return activeDay(state).staffing;
}

function ensurePlan(state) {
  const day = activeDay(state);
  ensureStaffing(state);
  if (!day.plan) {
    day.plan = buildPlan(day.staffing, day.forecast, state.params);
    day.evaluation = evaluatePlan(day.plan, day.staffing, day.forecast, state.params);
    syncActive(state);
  }
  return day.plan;
}

function ensureEvaluation(state) {
  ensurePlan(state);
  const day = activeDay(state);
  if (!day.evaluation) {
    day.evaluation = evaluatePlan(day.plan, day.staffing, day.forecast, state.params);
    syncActive(state);
  }
  return day.evaluation;
}

// ---------------------------------------------------------------- roles
// The agent takes the role the moment calls for, not a fixed persona. Each
// brief changes what it reaches for and what it hands back.
export const ROLES = {
  analyst: {
    label: "WFM analyst",
    brief:
      "You are the WFM analyst. You plan coverage for a day, judge the forecast, read the numbers in his file, and say what they imply: Erlang C requirement, shrinkage and absence, coverage against commitment, and where the risk is. Default to a day unless he says otherwise.",
  },
  scheduler: {
    label: "Scheduling",
    brief:
      "You build the roster. Shift patterns, start times, breaks, coverage per interval and the gaps. Ask for the LOB's patterns before you build, and report hours, headcount and where the plan is short.",
  },
  capacity_planner: {
    label: "Capacity planner",
    brief:
      "You plan capacity over a horizon (a week, a month, a quarter). Work from the file's own volumes: workload hours, paid hours, FTE per day and the peak, and say what headcount or hiring that implies. Do not schedule shifts unless asked.",
  },
  operations: {
    label: "Operations",
    brief:
      "You are the team lead's operations view. Answer per-agent questions from the workbook he attached: who is on at a given time, an agent's shift, hours and team, how a team or site is spread across the day, and who has no shift data. Quote the file's own rows; never invent a person or a shift.",
  },
  tutor: {
    label: "Tutor",
    brief:
      "You solve the exercise he gives you and teach the working. Show the formula, substitute the numbers, give the result, then one line on why it matters. Correct arithmetic, no shortcuts.",
  },
};

// ------------------------------------------------------------------ tools

export const TOOLS = [
  {
    name: "list_files",
    description: "List the files the user has attached, with their sheets, row counts and columns.",
    args: {},
    run(state) {
      if (!state.files.length) return { summary: { files: [] }, detail: { kind: "files", files: [] } };
      const files = state.files.map((f) => ({
        filename: f.filename,
        sheets: f.sheets.map((s) => ({ name: s.name, rows: s.rowCount, columns: s.columns.map((c) => `${c.name}(${c.type})`) })),
      }));
      return { summary: { files }, detail: { kind: "files", files } };
    },
  },
  {
    name: "read_table",
    description: "Read one sheet of an attached file: columns with their types, row count, first rows, and any date range.",
    args: { file: "filename or index (optional)", sheet: "sheet name (optional)", limit: "rows to show, default 6" },
    run(state, a) {
      const file = resolveFile(state, a.file);
      const sheet = resolveSheet(file, a.sheet);
      const limit = Math.min(Number(a.limit) || 6, 30);
      const stats = tableStats(sheet);
      const guessed = detectColumns(sheet);
      const summary = {
        file: file.filename,
        sheet: sheet.name,
        rows: sheet.rowCount,
        columns: sheet.columns,
        preview: describeSheet(sheet, limit),
        stats,
        guessedMapping: guessed,
      };
      return { summary, detail: { kind: "table", file: file.filename, sheet } };
    },
  },
  {
    name: "table_stats",
    description: "Summary statistics for every column in a sheet: sums, means, min/max, distinct counts, date range.",
    args: { file: "optional", sheet: "optional" },
    run(state, a) {
      const file = resolveFile(state, a.file);
      const sheet = resolveSheet(file, a.sheet);
      return {
        summary: { file: file.filename, sheet: sheet.name, stats: tableStats(sheet) },
        detail: { kind: "table", file: file.filename, sheet },
      };
    },
  },
  {
    name: "table_query",
    description:
      "Query a sheet: filter rows (column, op one of = != > >= < <= contains, value), optionally group by a column with an aggregate (sum/mean/min/max/count over a column), select columns, sort and limit. Use this to answer questions from the file's real numbers.",
    args: {
      file: "optional",
      sheet: "optional",
      filter: '{"column":"Day","op":"=","value":"Mon"} or an array of them',
      groupBy: "column name",
      aggregate: '{"column":"Volume","fn":"sum"}',
      select: ["columns"],
      sort: '{"column":"Volume","dir":"desc"}',
      limit: "rows, default 20",
    },
    run(state, a) {
      const file = resolveFile(state, a.file);
      const sheet = resolveSheet(file, a.sheet);
      const result = tableQuery(sheet, a);
      return {
        summary: { file: file.filename, sheet: sheet.name, ...result },
        detail: { kind: "query", file: file.filename, sheet: sheet.name, result },
      };
    },
  },
  {
    name: "load_forecast_from_file",
    description:
      "Load one sheet as the day's forecast and validate it. Columns are detected automatically unless you pass timeCol, volumeCol, ahtCol.",
    args: {
      file: "optional",
      sheet: "optional",
      timeCol: "column holding the interval start",
      volumeCol: "column holding volume",
      ahtCol: "column holding AHT in seconds",
      dateCol: "optional date column",
    },
    run(state, a) {
      const file = resolveFile(state, a.file);
      const sheet = resolveSheet(file, a.sheet);
      const input = forecastFromSheet(sheet, {
        timeCol: a.timeCol,
        volumeCol: a.volumeCol,
        ahtCol: a.ahtCol,
        dateCol: a.dateCol,
        date: a.date || `${file.filename} / ${sheet.name}`,
      });
      state.days = input.days.map((d) => {
        const forecast = normalizeForecast(d);
        return { label: d.label, forecast, requirements: null, staffing: null, plan: null, evaluation: null };
      });
      state.forecastSource = { file: file.filename, sheet: sheet.name, mapping: input.mapping, sample: Boolean(file.sample) };
      state.selectedDay = 0;
      syncActive(state);
      const day = state.days[0];
      return {
        summary: {
          loaded: { file: file.filename, sheet: sheet.name, mapping: input.mapping, days: state.days.map((d) => d.label) },
          ...day.forecast.summary,
          notes: day.forecast.notes,
          hourlyVolume: day.forecast.intervals.map((i) => `${fmtTime(i.startMin)}:${i.volume}`),
        },
        detail: { kind: "forecast", forecast: day.forecast, days: state.days.map((d) => d.label) },
      };
    },
  },
  {
    name: "capacity_plan",
    description:
      "Build a capacity plan from a sheet: FTE needed per day, paid hours, workload hours and peak agents, using the file's own volumes and AHT.",
    args: {
      file: "optional",
      sheet: "optional",
      dateCol: "column holding the day (optional)",
      volumeCol: "column holding volume",
      ahtCol: "column holding AHT seconds",
      timeCol: "column holding interval start (optional, enables peak agents)",
      hoursPerFte: "paid hours one FTE delivers per day, default 7.5",
    },
    run(state, a) {
      const file = resolveFile(state, a.file);
      const sheet = resolveSheet(file, a.sheet);
      const cap = capacityPlan(sheet, {
        dateCol: a.dateCol,
        timeCol: a.timeCol,
        volumeCol: a.volumeCol,
        ahtCol: a.ahtCol,
        hoursPerFte: a.hoursPerFte,
        shrinkagePct: state.params.shrinkagePct,
        absencePct: state.params.absencePct,
        targetSL: state.params.targetSL,
        targetAnswerSec: state.params.targetAnswerSec,
        maxOccupancy: state.params.maxOccupancy,
      });
      state.capacity = cap;
      state.capacitySource = { filename: file.filename, sheet: sheet.name };
      state.report = composeCapacityReport(state);
      return {
        summary: { source: state.capacitySource, ...cap.summary, days: cap.days.slice(0, 31) },
        detail: { kind: "capacity", capacity: cap, source: state.capacitySource },
      };
    },
  },
  {
    name: "inspect_forecast",
    description: "Validate the loaded forecast and report its shape, peaks and data problems.",
    args: {},
    run(state) {
      if (!state.forecast) throw new Error("no forecast is loaded yet");
      const f = state.forecast;
      return {
        summary: { ...f.summary, notes: f.notes },
        detail: { kind: "forecast", forecast: f },
      };
    },
  },
  {
    name: "compute_requirements",
    description: "Erlang C: the productive agents needed in every interval. Options override the run settings.",
    args: { targetSL: "0-1", targetAnswerSec: "seconds", maxOccupancy: "0-1" },
    run(state, a) {
      const days = eachDay(state);
      const params = { ...state.params };
      if (Number.isFinite(+a.targetSL)) params.targetSL = clamp(+a.targetSL, 0.1, 0.99);
      if (Number.isFinite(+a.targetAnswerSec)) params.targetAnswerSec = clamp(+a.targetAnswerSec, 1, 600);
      if (Number.isFinite(+a.maxOccupancy)) params.maxOccupancy = clamp(+a.maxOccupancy, 0.3, 0.99);
      state.params = params;
      for (const day of days) {
        day.requirements = computeRequirements(day.forecast, params);
        day.staffing = applyShrinkage(day.requirements, params.shrinkagePct, params.absencePct);
        day.plan = null;
        day.evaluation = null;
      }
      syncActive(state);
      const s = state.requirements.summary;
      return {
        summary: {
          targetSL: params.targetSL,
          targetAnswerSec: params.targetAnswerSec,
          maxOccupancy: params.maxOccupancy,
          days: days.length,
          peakRequired: s.peakRequired,
          peakTime: s.peakTime,
          avgRequired: s.avgRequired,
          requiredHours: s.requiredHours,
          bindingCounts: s.bindingCounts,
          cappedIntervals: s.cappedIntervals,
          requiredByInterval: state.requirements.perInterval.map((i) => `${fmtTime(i.startMin)}:${i.required}`),
        },
        detail: { kind: "requirements", requirements: state.requirements, staffing: state.staffing, days: days.map((d) => d.label) },
      };
    },
  },
  {
    name: "set_shrinkage",
    description:
      "Set planned shrinkage (breaks, meetings, training) and unplanned absence as two separate percentages, then convert the productive requirement into the headcount committed per interval.",
    args: { shrinkagePct: "0-90", absencePct: "0-40" },
    run(state, a) {
      const pct = Number(a.shrinkagePct ?? a.shrinkage ?? a.pct);
      const abs = a.absencePct ?? a.absence ?? a.abs;
      if (!Number.isFinite(pct) && abs == null) throw new Error("set_shrinkage needs shrinkagePct or absencePct");
      state.params = {
        ...state.params,
        shrinkagePct: Number.isFinite(pct) ? clamp(pct, 0, 90) : state.params.shrinkagePct,
        absencePct: abs != null && Number.isFinite(Number(abs)) ? clamp(Number(abs), 0, 40) : state.params.absencePct,
      };
      for (const day of eachDay(state)) {
        if (!day.requirements) day.requirements = computeRequirements(day.forecast, state.params);
        day.staffing = applyShrinkage(day.requirements, state.params.shrinkagePct, state.params.absencePct);
        day.plan = null;
        day.evaluation = null;
      }
      syncActive(state);
      return { summary: state.staffing.summary, detail: { kind: "staffing", staffing: state.staffing } };
    },
  },
  {
    name: "set_shift_patterns",
    description:
      "Record the line of business's own shift patterns before scheduling: the shift lengths they use, and the start times they actually run. Call this as soon as the user tells you.",
    args: {
      shiftLengths: "hours at work per shift, e.g. [9]",
      startTimes: 'start times they run, e.g. ["09:00","11:00","13:00"] (optional)',
      openTime: "operating hours open, HH:MM (optional)",
      closeTime: "operating hours close, HH:MM (optional)",
      eveningPatterns: "true to allow a short evening pattern (6h, e.g. 16:00-22:00) as well; off unless he asks for it",
    },
    run(state, a) {
      const lengths = (Array.isArray(a.shiftLengths) ? a.shiftLengths : [a.shiftLengths])
        .map(Number)
        .filter((n) => n >= 2 && n <= 12);
      const starts = (Array.isArray(a.startTimes) ? a.startTimes : a.startTimes ? [a.startTimes] : [])
        .map((t) => (typeof t === "number" ? t : parseTimeLoose(t)))
        .filter((n) => n != null);
      if (!lengths.length && !starts.length && a.eveningPatterns == null) throw new Error("set_shift_patterns needs shiftLengths or startTimes");
      const open = a.openTime != null ? parseTimeLoose(a.openTime) : state.operatingHours?.openMin;
      const close = a.closeTime != null ? parseTimeLoose(a.closeTime) : state.operatingHours?.closeMin;
      if (open != null && close != null) state.operatingHours = { openMin: open, closeMin: close };

      state.shiftPatterns = {
        shiftLengths: lengths.length ? lengths : state.params.shiftLengths,
        startTimes: starts,
        // Evening patterns are opt-in: a 6-hour 16:00-22:00 shift to cover the tail.
        eveningPatterns: a.eveningPatterns == null ? !!state.params.eveningPatterns : !!a.eveningPatterns,
        source: "user",
      };
      state.patternsAsked = true;
      state.params = {
        ...state.params,
        shiftLengths: state.shiftPatterns.shiftLengths,
        startTimes: starts.length ? starts : null,
        eveningPatterns: state.shiftPatterns.eveningPatterns,
      };
      state.plan = null;
      state.evaluation = null;
      return {
        summary: {
          recorded: state.shiftPatterns,
          operatingHours: state.operatingHours ? `${fmtTime(state.operatingHours.openMin)}-${fmtTime(state.operatingHours.closeMin)}` : null,
          note: "The schedule will now be built on these patterns only.",
        },
        detail: { kind: "patterns", patterns: state.shiftPatterns, operatingHours: state.operatingHours },
      };
    },
  },
  {
    name: "set_operating_hours",
    description: "Record the hours the line of business is open, e.g. 08:00 to 23:00. Shifts will start inside them.",
    args: { open: "HH:MM", close: "HH:MM" },
    run(state, a) {
      const open = parseTimeLoose(a.open);
      const close = parseTimeLoose(a.close);
      if (open == null || close == null || close <= open) throw new Error("set_operating_hours needs open and close as HH:MM");
      state.operatingHours = { openMin: open, closeMin: close };
      state.plan = null;
      state.evaluation = null;
      return {
        summary: { operatingHours: `${fmtTime(open)}-${fmtTime(close)}`, hours: round((close - open) / 60, 1) },
        detail: { kind: "patterns", patterns: state.shiftPatterns, operatingHours: state.operatingHours },
      };
    },
  },
  {
    name: "build_shifts",
    description: "Build a shift plan that covers the requirement. shiftLengths are paid hours per shift; startStepMin is how often a shift may start.",
    args: { shiftLengths: "[4,6,8]", startStepMin: "15, 30 or 60" },
    run(state, a) {
      const days = eachDay(state);
      const lengths = Array.isArray(a.shiftLengths) && a.shiftLengths.length ? a.shiftLengths.map(Number).filter((n) => n >= 2 && n <= 12) : state.params.shiftLengths;
      const step = Number(a.startStepMin) || state.params.startStepMin;
      const startTimes = Array.isArray(a.startTimes) && a.startTimes.length
        ? a.startTimes.map((t) => (typeof t === "number" ? t : parseTimeLoose(t))).filter((n) => n != null)
        : state.params.startTimes;
      state.params = { ...state.params, shiftLengths: lengths.length ? lengths : [9], startStepMin: step, startTimes: startTimes || null };
      for (const day of days) {
        if (!day.staffing) {
          if (!day.requirements) day.requirements = computeRequirements(day.forecast, state.params);
          day.staffing = applyShrinkage(day.requirements, state.params.shrinkagePct, state.params.absencePct);
        }
        day.plan = buildPlan(day.staffing, day.forecast, state.params);
        day.evaluation = evaluatePlan(day.plan, day.staffing, day.forecast, state.params);
      }
      syncActive(state);
      const totals = days.reduce(
        (acc, d) => ({
          shifts: acc.shifts + d.evaluation.metrics.shiftCount,
          hours: round(acc.hours + d.evaluation.metrics.scheduledHours, 1),
          coverage: Math.min(acc.coverage, d.evaluation.metrics.coveragePct),
        }),
        { shifts: 0, hours: 0, coverage: 100 },
      );
      return {
        summary: {
          shiftLengths: state.params.shiftLengths,
          startTimes: state.params.startTimes ? state.params.startTimes.map((t) => fmtTime(t)) : "every " + state.params.startStepMin + " min",
          days: days.length,
          shiftCount: totals.shifts,
          scheduledHours: totals.hours,
          worstCoveragePct: totals.coverage,
          patternsFromUser: !!state.shiftPatterns,
          warning: state.shiftPatterns
            ? undefined
            : "The user has not given the LOB's operating hours and shift patterns yet: this plan rests on defaults. Ask before presenting it as the schedule.",
          lines: state.plan.lines,
          perDay: days.map((d) => ({ day: d.label, shifts: d.evaluation.metrics.shiftCount, hours: d.evaluation.metrics.scheduledHours, coverage: d.evaluation.metrics.coveragePct })),
        },
        detail: { kind: "plan", plan: state.plan, evaluation: state.evaluation, days: days.map((d) => d.label) },
      };
    },
  },
  {
    name: "evaluate_plan",
    description: "Evaluate the current plan: coverage, gaps, surplus, occupancy, modelled service level, paid hours and cost.",
    args: {},
    run(state) {
      for (const day of eachDay(state)) {
        if (!day.plan) {
          if (!day.staffing) {
            if (!day.requirements) day.requirements = computeRequirements(day.forecast, state.params);
            day.staffing = applyShrinkage(day.requirements, state.params.shrinkagePct, state.params.absencePct);
          }
          day.plan = buildPlan(day.staffing, day.forecast, state.params);
        }
        day.evaluation = evaluatePlan(day.plan, day.staffing, day.forecast, state.params);
      }
      syncActive(state);
      refreshUtilization(state);
      return {
        summary: {
          ...state.evaluation.metrics,
          days: state.days.length,
          utilization: state.utilization ? utilizationKpi(state.utilization) : null,
          perDay: state.days.map((d) => ({ day: d.label, ...d.evaluation.metrics })),
        },
        detail: { kind: "evaluation", evaluation: state.evaluation, plan: state.plan, utilization: state.utilization },
      };
    },
  },
  {
    name: "interval_detail",
    description: 'Inspect one interval in detail, e.g. time "11:30".',
    args: { time: "HH:MM" },
    run(state, a) {
      ensureEvaluation(state);
      const detail = intervalDetail(state.evaluation, state.forecast, String(a.time || ""));
      if (!detail) throw new Error(`no interval at ${a.time}`);
      return { summary: detail, detail: { kind: "interval", interval: detail } };
    },
  },
  {
    name: "team_query",
    description:
      "Answer a question from the attached team workbook: a summary of what was read, one agent by id or name, who is on the phone at a time, a team/site/line-of-business breakdown, or the agents with no shift data.",
    args: {
      kind: "summary | agent | at_time | team | gaps",
      value: "the agent id or name, the time as HH:MM, or the field to group by (tl, site, lob)",
    },
    run(state, a) {
      const team = state.team;
      if (!team || !team.master) throw new Error("no team workbook is loaded: attach the roster file first");
      const agents = team.master.agents || [];
      const shifts = team.shifts?.shifts || [];
      const byId = new Map(shifts.map((x) => [x.id, x]));
      const kind = String(a.kind || "summary").toLowerCase();

      const describe = (ag) => {
        const sh = byId.get(ag.id);
        return {
          id: ag.id,
          name: ag.name,
          teamLead: ag.tl,
          site: ag.site,
          lob: ag.lob,
          status: ag.status,
          start: sh && sh.startMin != null ? fmtTime(sh.startMin) : null,
          shiftHours: sh?.spanHours ?? null,
          breaks: sh ? (sh.breaks || []).map((b) => `${fmtTime(b.startMin)} ${b.durMin}m`) : [],
        };
      };

      if (kind === "agent") {
        const q = String(a.value || "").trim().toLowerCase();
        if (!q) throw new Error("team_query agent needs an id or a name");
        const hit = agents.find((x) => x.id.toLowerCase() === q) || agents.find((x) => x.name.toLowerCase().includes(q));
        if (!hit) return { summary: { found: false, query: a.value }, detail: { kind: "teamAgent", found: false } };
        const out = describe(hit);
        return { summary: { found: true, ...out }, detail: { kind: "teamAgent", agent: out } };
      }

      if (kind === "at_time") {
        const m = String(a.value || "").match(/^(\d{1,2}):(\d{2})$/);
        if (!m) throw new Error("team_query at_time needs a time like 14:30");
        const minute = Number(m[1]) * 60 + Number(m[2]);
        const on = [];
        for (const sh of shifts) {
          if (sh.startMin == null || !sh.spanHours) continue;
          const from = sh.startMin;
          const to = (from + Math.round(sh.spanHours * 60)) % 1440;
          const inside = from <= to ? minute >= from && minute < to : minute >= from || minute < to;
          if (!inside) continue;
          const rel = (minute - from + 1440) % 1440;
          const onBreak = (sh.breaks || []).some((b) => rel >= b.startMin && rel < b.startMin + b.durMin);
          if (!onBreak) on.push(sh.id);
        }
        const names = on.map((id) => agents.find((x) => x.id === id)?.name || id);
        return {
          summary: { at: a.value, onPhone: on.length, names: names.slice(0, 20) },
          detail: { kind: "teamAtTime", at: a.value, ids: on, names },
        };
      }

      if (kind === "team") {
        const field = String(a.value || "").toLowerCase();
        const key = ["tl", "teamlead", "site", "lob"].includes(field) ? field : "tl";
        const groups = new Map();
        for (const ag of agents) {
          const k = (key === "site" ? ag.site : key === "lob" ? ag.lob : ag.tl) || "—";
          const g = groups.get(k) || { key: k, agents: 0, withShift: 0 };
          g.agents += 1;
          if (byId.get(ag.id)?.startMin != null) g.withShift += 1;
          groups.set(k, g);
        }
        const rows = [...groups.values()].sort((x, y) => y.agents - x.agents);
        return {
          summary: { groupedBy: key, groups: rows.length, top: rows.slice(0, 10) },
          detail: { kind: "teamGroups", groupedBy: key, rows },
        };
      }

      if (kind === "gaps") {
        const missing = agents.filter((ag) => !byId.has(ag.id)).map((ag) => ({ id: ag.id, name: ag.name, tl: ag.tl }));
        const unusable = shifts.filter((sh) => sh.startMin == null || !sh.spanHours).map((sh) => sh.id);
        return {
          summary: { agentsWithoutShift: missing.length, shiftsWithoutStart: unusable.length, sample: missing.slice(0, 15) },
          detail: { kind: "teamGaps", missing, unusable },
        };
      }

      const s2 = team.summary || {};
      return {
        summary: {
          agents: s2.agents,
          shiftsWithStart: s2.shiftRowsWithStart,
          shiftsUnusable: s2.shiftProblems,
          matched: s2.matchedToRegister,
          restrictions: s2.restrictionRows,
          peakHeads: s2.peakHeads,
          peakAt: s2.peakAt,
        },
        detail: { kind: "teamSummary", summary: s2 },
      };
    },
  },
  {
    name: "set_role",
    description:
      "Take the role this request calls for. Call it when he asks for something that is not a coverage plan (a capacity plan, a schedule, a forecast review, an intraday read, a data question, an exercise to solve).",
    args: { role: `one of ${Object.keys(ROLES).join(", ")}` },
    run(state, a) {
      const role = String(a.role || "").trim();
      if (!ROLES[role]) throw new Error(`unknown role ${role}; use one of ${Object.keys(ROLES).join(", ")}`);
      state.role = role;
      return {
        summary: { role, label: ROLES[role].label, brief: ROLES[role].brief },
        detail: { kind: "role", role, label: ROLES[role].label },
      };
    },
  },
  {
    name: "interval_view",
    description:
      "The interval-by-interval view: commitment, heads on the roster, shrinkage and absence inside each interval, and the variance. Use it to show where the plan is short (red) or over (green).",
    args: {},
    run(state) {
      ensureEvaluation(state);
      const view = intervalView(state.staffing, state.evaluation, state.forecast);
      state.intervalView = view;
      return {
        summary: {
          ...view.summary,
          rows: view.rows.map((r) => `${r.time} c${r.commitment} h${r.heads} ${r.variance >= 0 ? "+" : ""}${r.variance}`),
        },
        detail: { kind: "intervalView", view },
      };
    },
  },
  {
    name: "set_shrinkage_breakdown",
    description:
      "Set shrinkage as its parts (breaks, meetings, training, coaching, other) plus absence, each as a percentage. They compound; the tool reports what each one costs in hours.",
    args: { breaks: "%", meetings: "%", training: "%", coaching: "%", other: "%", absencePct: "%" },
    run(state, a) {
      const parts = {};
      for (const key of ["breaks", "meetings", "training", "coaching", "other"]) {
        const v = a[key];
        if (v != null && Number.isFinite(Number(v))) parts[key] = clamp(Number(v), 0, 60);
      }
      if (!Object.keys(parts).length && a.absencePct == null) throw new Error("set_shrinkage_breakdown needs at least one part");
      const merged = { ...(state.params.shrinkParts || {}), ...parts };
      const absencePct = a.absencePct != null && Number.isFinite(Number(a.absencePct)) ? clamp(Number(a.absencePct), 0, 40) : state.params.absencePct;
      const combined = combinedShrinkage(merged);
      state.params = { ...state.params, shrinkParts: merged, shrinkagePct: combined, absencePct };
      for (const day of eachDay(state)) {
        if (!day.requirements) day.requirements = computeRequirements(day.forecast, state.params);
        day.staffing = applyShrinkage(day.requirements, combined, absencePct);
        day.plan = null;
        day.evaluation = null;
      }
      syncActive(state);
      const effects = shrinkageEffects(activeDay(state).requirements, merged, absencePct);
      state.shrinkageEffects = effects;
      return {
        summary: {
          parts: merged,
          combinedPct: combined,
          absencePct,
          grossHours: state.staffing.summary.grossHours,
          productiveHours: state.staffing.summary.productiveHours,
          hoursByPart: effects,
          note: "The parts compound, so the combined figure is below their sum.",
        },
        detail: { kind: "shrinkage", parts: merged, combined, absencePct, effects },
      };
    },
  },
  {
    name: "what_if",
    description:
      "Compare the day against a change: AHT up or down by a percentage, a different service level or answer time, a different shrinkage or absence. Returns the base and the scenario side by side.",
    args: {
      ahtChangePct: "e.g. 10 for +10% AHT",
      targetSL: "0-1",
      targetAnswerSec: "seconds",
      maxOccupancy: "0-1",
      shrinkagePct: "%",
      absencePct: "%",
    },
    run(state, a) {
      const day = activeDay(state);
      if (!day.requirements) ensureRequirements(state);
      const baseStaff = applyShrinkage(day.requirements, state.params.shrinkagePct, state.params.absencePct);
      const scenarioForecast = a.ahtChangePct
        ? { ...day.forecast, intervals: day.forecast.intervals.map((i) => ({ ...i, ahtSec: i.ahtSec * (1 + Number(a.ahtChangePct) / 100) })) }
        : day.forecast;
      const scenarioParams = {
        ...state.params,
        targetSL: Number.isFinite(+a.targetSL) ? clamp(+a.targetSL, 0.1, 0.99) : state.params.targetSL,
        targetAnswerSec: Number.isFinite(+a.targetAnswerSec) ? clamp(+a.targetAnswerSec, 1, 600) : state.params.targetAnswerSec,
        maxOccupancy: Number.isFinite(+a.maxOccupancy) ? clamp(+a.maxOccupancy, 0.3, 0.99) : state.params.maxOccupancy,
        shrinkagePct: Number.isFinite(+a.shrinkagePct) ? clamp(+a.shrinkagePct, 0, 90) : state.params.shrinkagePct,
        absencePct: Number.isFinite(+a.absencePct) ? clamp(+a.absencePct, 0, 40) : state.params.absencePct,
      };
      const scenarioReq = computeRequirements(scenarioForecast, scenarioParams);
      const scenarioStaff = applyShrinkage(scenarioReq, scenarioParams.shrinkagePct, scenarioParams.absencePct);
      const result = {
        changes: {
          ahtChangePct: Number(a.ahtChangePct) || 0,
          targetSL: scenarioParams.targetSL,
          targetAnswerSec: scenarioParams.targetAnswerSec,
          maxOccupancy: scenarioParams.maxOccupancy,
          shrinkagePct: scenarioParams.shrinkagePct,
          absencePct: scenarioParams.absencePct,
        },
        base: { peakRequired: day.requirements.summary.peakRequired, requiredHours: day.requirements.summary.requiredHours, commitmentHours: baseStaff.summary.grossHours },
        scenario: { peakRequired: scenarioReq.summary.peakRequired, requiredHours: scenarioReq.summary.requiredHours, commitmentHours: scenarioStaff.summary.grossHours },
      };
      result.delta = {
        peakRequired: round(result.scenario.peakRequired - result.base.peakRequired, 1),
        requiredHours: round(result.scenario.requiredHours - result.base.requiredHours, 1),
        commitmentHours: round(result.scenario.commitmentHours - result.base.commitmentHours, 1),
      };
      result.deltaPct = {
        peakRequired: result.base.peakRequired ? round((result.delta.peakRequired / result.base.peakRequired) * 100, 1) : null,
        requiredHours: result.base.requiredHours ? round((result.delta.requiredHours / result.base.requiredHours) * 100, 1) : null,
      };
      state.whatIf = result;
      return { summary: result, detail: { kind: "whatIf", whatIf: result } };
    },
  },
  {
    name: "forecast_forward",
    description:
      "Build a forward forecast from history: give it a sheet with past dates and volumes, and it fits a trend and a day-of-week seasonality, then projects the next days. If the sheet has intraday intervals it also produces the interval forecast and can load it as the plan's days.",
    args: {
      file: "optional",
      sheet: "optional",
      dateCol: "optional",
      volumeCol: "optional",
      horizonDays: "how many days forward, default 7",
      load: "true to replace the plan's days with the projection (default true)",
    },
    run(state, a) {
      const file = resolveFile(state, a.file);
      const sheet = resolveSheet(file, a.sheet);
      const guessed = detectColumns(sheet);
      const dateCol = a.dateCol || guessed.dateCol;
      const volumeCol = a.volumeCol || guessed.volumeCol;
      const timeCol = guessed.timeCol;
      if (!dateCol || !volumeCol) throw new Error("forecast_forward needs a date column and a volume column");

      const byDay = new Map();
      const profile = new Map();
      for (const r of sheet.rows) {
        const label = r[dateCol] == null ? null : cellText(r[dateCol]);
        const volume = Number(r[volumeCol]);
        if (!label || !Number.isFinite(volume)) continue;
        byDay.set(label, (byDay.get(label) || 0) + volume);
        if (timeCol) {
          const startMin = minutesOf(r[timeCol]);
          if (startMin != null) profile.set(startMin, (profile.get(startMin) || 0) + volume);
        }
      }
      const series = [...byDay.entries()]
        .map(([label, volume]) => ({ label, volume, date: new Date(label) }))
        .filter((d) => !Number.isNaN(d.date.getTime()));
      if (series.length < 5) throw new Error("I need at least five days of history to fit a trend");
      series.sort((x, y) => x.date - y.date);

      const n = series.length;
      const xs = series.map((_, i) => i);
      const ys = series.map((d) => d.volume);
      const mx = xs.reduce((s2, v) => s2 + v, 0) / n;
      const my = ys.reduce((s2, v) => s2 + v, 0) / n;
      const cov = xs.reduce((s2, x, i) => s2 + (x - mx) * (ys[i] - my), 0);
      const varx = xs.reduce((s2, x) => s2 + (x - mx) ** 2, 0);
      const slope = varx ? cov / varx : 0;
      const intercept = my - slope * mx;

      const dow = new Map();
      series.forEach((d, i) => {
        const trend = intercept + slope * i;
        const key = d.date.getUTCDay();
        if (!dow.has(key)) dow.set(key, []);
        if (trend > 0) dow.get(key).push(d.volume / trend);
      });
      const factors = {};
      for (let k = 0; k < 7; k++) {
        const vals = dow.get(k) || [];
        factors[k] = vals.length ? round(vals.reduce((s2, v) => s2 + v, 0) / vals.length, 3) : 1;
      }

      const horizon = Math.min(Number(a.horizonDays) || 7, 60);
      const last = series[series.length - 1].date;
      const projection = [];
      for (let h = 1; h <= horizon; h++) {
        const d = new Date(last.getTime() + h * 86400000);
        const idx = n - 1 + h;
        const trend = Math.max(0, intercept + slope * idx);
        const volume = Math.round(trend * (factors[d.getUTCDay()] || 1));
        projection.push({
          date: d.toISOString().slice(0, 10),
          weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()],
          trend: Math.round(trend),
          factor: factors[d.getUTCDay()] || 1,
          volume,
        });
      }

      const slots = [...profile.keys()].sort((x, y) => x - y);
      const totalProfile = [...profile.values()].reduce((s2, v) => s2 + v, 0);
      let loaded = 0;
      if (slots.length >= 4 && totalProfile > 0) {
        const aht = Number(state.forecast?.summary?.avgAhtSec) || 300;
        const days = projection.map((p) => {
          const rows = slots.map((startMin) => ({
            startMin,
            volume: Math.max(0, Math.round((p.volume * profile.get(startMin)) / totalProfile)),
            ahtSec: aht,
          }));
          const gap = slots.length > 1 ? slots[1] - slots[0] : 30;
          return { label: p.date, date: p.date, openMin: slots[0], closeMin: slots[slots.length - 1] + gap, intervalMin: gap > 0 ? gap : 30, rows };
        });
        if (a.load !== false) {
          state.days = days.map((d) => ({ label: d.label, forecast: normalizeForecast(d), requirements: null, staffing: null, plan: null, evaluation: null }));
          state.selectedDay = 0;
          syncActive(state);
          loaded = state.days.length;
        }
      }

      // Backtest: fit on all but the last few days, predict them, and score the
      // forecast against what actually happened - the COPC way, difference as a
      // percentage of the forecast, no target unless he supplies one.
      const fitSeries = (rows) => {
        const n2 = rows.length;
        const xs2 = rows.map((_, i) => i);
        const ys2 = rows.map((d) => d.volume);
        const mx2 = xs2.reduce((s2, v) => s2 + v, 0) / n2;
        const my2 = ys2.reduce((s2, v) => s2 + v, 0) / n2;
        const cov2 = xs2.reduce((s2, x, i) => s2 + (x - mx2) * (ys2[i] - my2), 0);
        const varx2 = xs2.reduce((s2, x) => s2 + (x - mx2) ** 2, 0);
        const slope2 = varx2 ? cov2 / varx2 : 0;
        const intercept2 = my2 - slope2 * mx2;
        const dow2 = new Map();
        rows.forEach((d, i) => {
          const trend2 = intercept2 + slope2 * i;
          const key = d.date.getUTCDay();
          if (!dow2.has(key)) dow2.set(key, []);
          if (trend2 > 0) dow2.get(key).push(d.volume / trend2);
        });
        const factors2 = {};
        for (let k = 0; k < 7; k++) {
          const vals = dow2.get(k) || [];
          factors2[k] = vals.length ? vals.reduce((s2, v) => s2 + v, 0) / vals.length : 1;
        }
        return { slope: slope2, intercept: intercept2, factors: factors2, n: n2 };
      };
      const projectFrom = (rows, model, horizon) => {
        const last2 = rows[rows.length - 1].date;
        const out = [];
        for (let h = 1; h <= horizon; h++) {
          const d = new Date(last2.getTime() + h * 86400000);
          const trend2 = Math.max(0, model.intercept + model.slope * (model.n - 1 + h));
          out.push({ date: d.toISOString().slice(0, 10), volume: Math.round(trend2 * (model.factors[d.getUTCDay()] || 1)) });
        }
        return out;
      };

      let accuracy = null;
      let accuracyNote = null;
      // A backtest on three days of a five-day file says nothing: only score when
      // there is enough history for the fit to mean something.
      const backtestDays = n >= 10 ? 3 : 0;
      if (!backtestDays) accuracyNote = `not enough history to backtest: ${n} day(s) in the file, at least 10 needed`;
      if (backtestDays > 0) {
        const train = series.slice(0, n - backtestDays);
        const model = fitSeries(train);
        const projected = projectFrom(train, model, backtestDays);
        const pairs = projected.map((p, i) => {
          const actual = series[n - backtestDays + i];
          return {
            forecast: { date: actual.label, volume: p.volume },
            actual: { date: actual.label, volume: actual.volume },
          };
        });
        accuracy = forecastAccuracy(pairs, { tolerancePct: Number(a.tolerancePct) || 5 });
        state.forecastAccuracy = accuracy;
      }

      const result = {
        historyDays: n,
        slopePerDay: round(slope, 1),
        trend: slope > 0 ? "up" : slope < 0 ? "down" : "flat",
        dayOfWeekFactors: factors,
        projection,
        loadedDays: loaded,
        loadedIntervals: slots.length,
        accuracy,
        accuracyLines: accuracyLines(accuracy),
        accuracyNote,
      };
      state.forecastProjection = result;
      return {
        summary: {
          historyDays: n,
          trend: result.trend,
          slopePerDay: result.slopePerDay,
          dayOfWeekFactors: factors,
          projection,
          loadedDays: loaded,
          note: loaded ? "The plan's days are now the projected days." : "Projection only: the sheet had no intraday profile to expand into intervals.",
        },
        detail: { kind: "forecastProjection", projection: result },
      };
    },
  },
  {
    name: "hiring_plan",
    description:
      "Turn a headcount requirement into a monthly hiring plan (attrition losses plus growth), and say how any shortfall against the commitment gets filled: training classes with class size, start cadence and ramp, or overtime, or a different pattern, with the reasoning.",
    args: {
      fte: "starting FTE (defaults to the peak of the current plan)",
      attritionPct: "annual attrition, default 25",
      months: "default 6",
      growthPct: "monthly growth in demand, default 0",
      classSize: "people per training class, default 12",
      classEveryWeeks: "weeks between class starts, default 2",
      daysPerWeek: "operating days a week used to turn the day's shortfall into a weekly one, default 5",
    },
    run(state, a) {
      const activePlan = state.staffing ? Math.max(...state.staffing.perInterval.map((i) => i.grossRequired)) : null;
      const capFte = state.capacity?.summary?.peakFte ?? null;
      const startFte = Number(a.fte) || activePlan || capFte;
      if (!startFte) throw new Error("hiring_plan needs an fte (no plan or capacity plan to take it from yet)");
      const attrition = Number.isFinite(+a.attritionPct) ? Number(a.attritionPct) : 25;
      const months = Math.min(Math.max(Number(a.months) || 6, 1), 24);
      const growth = Number(a.growthPct) || 0;
      const monthlyAttrition = attrition / 100 / 12;
      let headcount = startFte;
      const rows = [];
      for (let m = 1; m <= months; m++) {
        const required = startFte * (1 + growth / 100) ** m;
        const losses = headcount * monthlyAttrition;
        const hires = Math.max(0, required - headcount + losses);
        headcount = headcount - losses + hires;
        rows.push({ month: m, requiredFte: round(required, 1), attritionLosses: round(losses, 1), hires: round(hires, 1), endHeadcount: round(headcount, 1) });
      }
      // If the headcount he says he has is below the peak requirement, that
      // shortfall is the gap to fill - not the roster the plan already built.
      const peakGross = state.staffing ? Math.max(...state.staffing.perInterval.map((i) => i.grossRequired)) : null;
      const spanHours = state.forecast ? (state.forecast.closeMin - state.forecast.openMin) / 60 : 0;
      const shortHeads = peakGross && startFte < peakGross ? round(peakGross - startFte, 1) : null;
      const fill = state.evaluation
        ? shortfallPlan(state.evaluation, state.forecast, state.params, {
            classSize: Number(a.classSize) || 12,
            classEveryWeeks: Number(a.classEveryWeeks) || 2,
            daysPerWeek: Number(a.daysPerWeek) || 5,
            gapHeads: shortHeads,
            gapHoursPerDay: shortHeads ? round(shortHeads * spanHours, 1) : null,
          })
        : null;
      const result = {
        startFte: round(startFte, 1),
        attritionPct: attrition,
        months,
        growthPct: growth,
        rows,
        totalHires: round(rows.reduce((s2, r) => s2 + r.hires, 0), 1),
        fill,
      };
      state.hiringPlan = result;
      return { summary: result, detail: { kind: "hiring", hiring: result } };
    },
  },
  {
    name: "adherence",
    description:
      "Measure adherence at interval level: minutes in the scheduled activity divided by minutes scheduled, per interval, per agent and for the day, with absent minutes and wrong-activity minutes kept apart. Also reports ASA for the plan's peak interval, defined as the wait across every contact offered. With no adherence file attached it shows a made-up sample day, labelled as a sample.",
    args: {
      file: "optional",
      sheet: "optional",
      target: "adherence target percent, default 85",
      intervalMin: "interval length in minutes, default 30",
      period: "day, week or month; default day",
      sample: "true to show the made-up sample even when a file is attached",
    },
    run(state, a) {
      const target = Number.isFinite(+a.target) && +a.target > 0 ? +a.target : ADHERENCE_TARGET;
      const intervalMin = Number.isFinite(+a.intervalMin) && +a.intervalMin > 0 ? +a.intervalMin : 30;
      const period = PERIODS[a.period] ? a.period : "day";
      const wantsSample = a.sample === true || a.sample === "true";
      let measured = null;
      let source = null;
      let mapping = null;

      // A file with a date column gives the period its days. A file without one
      // is a single day, and the period view says so instead of inventing days.
      let fileDays = null;
      let fileNote = null;
      if (!wantsSample && state.files.length) {
        const file = resolveFile(state, a.file);
        const sheet = resolveSheet(file, a.sheet);
        const read = adherenceFromSheet(sheet);
        mapping = read.mapping;
        source = { filename: file.filename, sheet: sheet.name };
        if (period !== "day" && read.mapping.dateCol) {
          const byDate = new Map();
          for (const row of read.rows) {
            const key = row.date || "day";
            if (!byDate.has(key)) byDate.set(key, []);
            byDate.get(key).push(row);
          }
          fileDays = [...byDate.entries()]
            .sort((x, y) => String(x[0]).localeCompare(String(y[0])))
            .map(([date, rows]) => ({ label: date, date, ...spansFromIntervalPairs(rows, { intervalMin }) }));
        } else if (period !== "day") {
          fileNote = "that table has no date column, so it is one day: the period view needs a date per row";
        }
        if (!fileDays) {
          const { scheduled, actual } = spansFromIntervalPairs(read.rows, { intervalMin });
          measured = measureAdherence({ scheduled, actual, intervalMin, target });
        }
      }

      const sample = !measured && !fileDays;
      let periodResult = null;
      if (period !== "day" || fileDays) {
        const days = fileDays || sampleAdherencePeriod({ days: periodDays(period), intervalMin });
        periodResult = measurePeriod(days, { intervalMin, target, period });
        measured = {
          summary: { ...periodResult.totals, target, intervalMin, intervals: 0, agents: 0 },
          period: periodResult,
        };
      }
      if (!measured && sample) {
        const day = sampleAdherenceDay({ intervalMin });
        measured = measureAdherence({ ...day, target });
      }

      // ASA for the plan, if there is one: the peak interval's load against its
      // on-phone requirement. Modelled, so it is the wait of a queue where nobody
      // abandons; at the commitment the queue is staffed past the point where
      // anyone waits, so the requirement is the figure that means something.
      let asa = null;
      if (state.staffing && state.staffing.perInterval.length) {
        const peak = state.staffing.perInterval.reduce((x, y) => (y.load > x.load ? y : x));
        asa = {
          ...asaFromQueue({ load: peak.load, agents: peak.required, ahtSec: peak.ahtSec }),
          at: fmtTime(peak.startMin),
          agents: peak.required,
          committed: peak.grossRequired,
          load: peak.load,
          ahtSec: peak.ahtSec,
          modelled: true,
        };
      }

      const result = {
        ...measured,
        period,
        periodResult,
        measured: !sample,
        sample,
        source,
        mapping,
        note: fileNote,
        headline: periodResult ? periodHeadline(periodResult) : null,
        sentence: periodResult ? periodSentence(periodResult) : adherenceSentence(measured.summary),
        asa,
        asaSentence: asa ? asaSentence(asa) : null,
      };
      state.adherence = result;
      return {
        summary: {
          sample,
          measured: !sample,
          source,
          ...measured.summary,
          // After the spread: the period totals carry a `days` count, and the
          // per-day rows must not be overwritten by it.
          period,
          headline: periodResult ? periodHeadline(periodResult) : null,
          periodTotals: periodResult ? periodResult.totals : null,
          days: periodResult
            ? periodResult.days.map((d) => ({ day: d.label, adherencePct: d.adherencePct, scheduledMinutes: d.scheduledMinutes }))
            : null,
          sentence: result.sentence,
          asa: asa ? { at: asa.at, asaAllContacts: asa.asaAllContacts, asaAmongWaiters: asa.asaAmongWaiters } : null,
          asaSentence: result.asaSentence,
        },
        detail: { kind: "adherence", adherence: result },
      };
    },
  },
  {
    name: "write_report",
    description: "Write the report into the page below the answer. Omit markdown to use the generated one.",
    args: { markdown: "optional markdown" },
    run(state, a) {
      if (!state.evaluation && !state.capacity) throw new Error("nothing to report yet: build a plan or a capacity plan first");
      const generated = state.capacity && !state.evaluation ? composeCapacityReport(state) : composeReport(state);
      const markdown = typeof a.markdown === "string" && a.markdown.trim().length > 80 ? a.markdown.trim() : generated;
      state.report = markdown;
      return { summary: { characters: markdown.length }, detail: { kind: "report", report: markdown } };
    },
  },
  {
    name: "search_knowledge",
    description:
      "Search the WFM knowledge base shipped with the page: the COPC CX Standard, Erlang and queueing maths, forecasting and accuracy measures, shrinkage, occupancy, adherence and rostering. Returns the passages that match, each with its document and section, so the answer can cite them.",
    args: { query: "what to look for, in the words of the question", k: "how many passages, default 5, max 8" },
    run(state, a) {
      if (!state.kbIndex) throw new Error("the knowledge base has not loaded in this page");
      const query = String(a.query || "").trim();
      if (!query) throw new Error("search_knowledge needs a query");
      const k = Math.min(8, Math.max(1, Number(a.k) || 5));
      const res = kbSearch(state.kbIndex, query, { k });
      recordKnowledge(state, query, res);
      return {
        summary: {
          query,
          coverage: Number(res.match.toFixed(2)),
          passages: res.hits.map((h) => ({ document: h.chunk.docTitle, section: h.chunk.section, text: h.chunk.text })),
        },
        detail: { kind: "knowledge", knowledge: state.kb },
      };
    },
  },
  {
    name: "ask_data",
    description:
      "Answer a question about the file he loaded, from the file's own numbers: the totals, the peak interval or day, the requirement at a time, where and by how much the plan falls short, which shifts are missing, what changes if AHT or service level changes, a column's statistics. Computes with the page's own engine and returns the figures - use them as given, do not recompute them.",
    args: { question: "the user's question, in his own words" },
    run(state, a) {
      const question = String(a.question || "");
      if (!state.forecast && !state.files.length) {
        return {
          summary: {
            covered: false,
            reason: "No file is loaded, so there are no numbers to answer from. Ask him to attach a forecast sheet, or offer the sample day.",
          },
          detail: { kind: "dataAnswer", data: { covered: false } },
        };
      }
      if (!state.forecast && state.files.length) {
        try {
          runTool(state, "load_forecast_from_file", {});
        } catch (err) {
          return {
            summary: {
              covered: false,
              reason: `The attached file is not an intraday forecast (${err.message}). Use read_table, table_stats or table_query on its columns instead.`,
            },
            detail: { kind: "dataAnswer", data: { covered: false } },
          };
        }
      }
      const answer = dataQuestion(state, question);
      if (!answer) {
        return {
          summary: {
            covered: false,
            reason:
              "That question does not map to a figure this page computes. The loaded series, totals, peak, requirement and gaps are in the state brief; use table_query or table_stats for a column question, and say so plainly if the file does not hold it.",
          },
          detail: { kind: "dataAnswer", data: { covered: false } },
        };
      }
      if (answer.covered) state.dataUsed = dataUsedFor(answer);
      return {
        summary: {
          covered: answer.covered,
          kind: answer.intent?.kind,
          source: answer.source,
          headline: answer.headline,
          figures: answer.figures,
          reason: answer.reason,
        },
        detail: { kind: "dataAnswer", data: answer },
      };
    },
  },
  {
    name: "answer",
    description: "Reply to the user in chat. This ends the turn.",
    args: { message: "the reply, in the user's language" },
    run(state, a) {
      const message = String(a.message || "").trim();
      if (!message) throw new Error("answer needs a message");
      return { summary: { replied: true }, detail: { kind: "answer", message }, terminal: true, message };
    },
  },
];

export const TOOL_NAMES = TOOLS.map((t) => t.name);
const toolByName = (name) => TOOLS.find((t) => t.name === name);

export function runTool(state, name, args = {}) {
  const tool = toolByName(name);
  if (!tool) throw new Error(`unknown tool ${name}`);
  return tool.run(state, args && typeof args === "object" ? args : {});
}

// ------------------------------------------------------------- knowledge

// How much of the question the passages have to cover before the page calls it
// answered. Below this the shelf says it does not have it, rather than handing
// over the nearest passage and letting it read as an answer.
export const KB_COVERED = 0.34;

// Every retrieval in a turn lands here: the latest search, and the running list
// of passages the answer may have come from, which the page prints under it.
function recordKnowledge(state, query, res) {
  const passages = passagesForPage(res.hits);
  state.kb = { query, match: res.match, hits: res.hits, passages };
  const seen = new Set((state.kbUsed || []).map((p) => `${p.title}|${p.section}`));
  for (const p of passages) {
    const key = `${p.title}|${p.section}`;
    if (seen.has(key)) continue;
    seen.add(key);
    state.kbUsed.push(p);
  }
  return state.kb;
}

// The passages as the model sees them, numbered, under a heading that says what
// they are and how far they answer the question.
function knowledgeContext(state) {
  if (!state.kb || !state.kb.hits.length) return "";
  return [
    `Retrieved from the knowledge base for this question (${Math.round(state.kb.match * 100)}% of its terms covered):`,
    passagesForPrompt(state.kb.hits),
  ].join("\n");
}

// Load the shelf once per page. A page opened without a server (file://) cannot
// fetch it; the error is kept and the assistant says the shelf did not load.
export async function ensureKnowledge(state, url) {
  if (state.kbIndex) return state.kbIndex;
  try {
    state.kbIndex = await loadKnowledgeBase(url);
    state.kbError = null;
  } catch (err) {
    state.kbError = err.message || "the knowledge base did not load";
    state.kbIndex = null;
  }
  return state.kbIndex;
}

// The no-model answer: the passage itself, quoted, with its document and section.
// It is a quote rather than a written answer, and the reply says so.
export function knowledgeAnswer(state, message) {
  if (!state.kbIndex) return null;
  const res = kbSearch(state.kbIndex, message, { k: 5 });
  const shelf = shelfSummary(state.kbIndex);
  const refusal =
    `That is not in the knowledge base: nothing in it covers enough of the question to answer it without guessing. ` +
    `The shelf holds ${shelf.documents} documents and ${shelf.passages} passages - the COPC workforce-management standard, ` +
    `Erlang and queueing maths, forecasting and accuracy, shrinkage, occupancy, adherence and rostering.`;
  if (!res.hits.length || res.match < KB_COVERED) {
    // Not an answer: do not print the nearest passage under it as if it were one.
    state.kb = null;
    state.kbUsed = [];
    return { covered: false, passages: [], reply: refusal };
  }
  recordKnowledge(state, message, res);
  const composed = composeAnswer(state.kbIndex, state.kbIndex.glossary, message, res.hits);
  if (!composed) return { covered: false, passages: [], reply: refusal };
  // Nothing reaches the page until it has been traced and its arithmetic worked
  // again: an answer that sounds certain and is wrong is the failure that matters.
  const checked = verifyAnswer(composed, { hits: res.hits, glossary: state.kbIndex.glossary });
  state.kbVerdict = checked.verdict;
  state.kbVerdictLine = checked.line;
  const reply = renderAnswer(checked.result);
  return { covered: true, passages: state.kb.passages, reply, verdict: checked.verdict, verdictLine: checked.line };
}

// The thread-aware knowledge turn.
//
// Three things happen here that a single lookup cannot do: a follow-up borrows
// the subject that was already on the table, the mode decides whether this is an
// answer, a lesson or a decision, and an answer to the last lesson's question is
// graded instead of being searched for. The check runs inside knowledgeTurn, so
// whatever comes back has already been traced and its arithmetic worked again.
function factsFor(state) {
  const m = (state.evaluation && state.evaluation.metrics) || {};
  const peak =
    (state.staffing && state.staffing.summary && (state.staffing.summary.peakFte ?? state.staffing.summary.peak)) ??
    (state.capacity && state.capacity.summary && state.capacity.summary.peakFte) ??
    null;
  const out = {
    coverage: Number.isFinite(m.coveragePct) ? m.coveragePct : null,
    peakFte: Number.isFinite(peak) ? peak : null,
    paidHours: Number.isFinite(m.scheduledHours) ? m.scheduledHours : null,
    shortHours: Number.isFinite(m.understaffHours) ? m.understaffHours : null,
    overHours: Number.isFinite(m.overstaffHours) ? m.overstaffHours : null,
  };
  return Object.values(out).some((v) => v != null) ? out : null;
}

// Is this message an answer to the check question, or a new question? A short
// reply with no question word of its own is an answer; anything that asks
// something new is treated as new, and "just answer it" always is.
function looksLikeAnswer(message) {
  const s = String(message || "").trim();
  if (!s) return false;
  if (/^(just answer|stop teaching|no lesson)/i.test(s)) return false;
  if (/^-?\d/.test(s)) return true;
  const words = s.split(/\s+/).filter(Boolean).length;
  if (words > 16) return false;
  return !/^(what|why|how|which|when|where|who|teach|should|is it|can you|tell me|explain|اشرح|ليه|ايه|ازاي|امتى|كام)\b/i.test(s);
}

function knowledgeTurnFor(state, message) {
  const thread = state.thread || (state.thread = loadThread());
  const lang = /[\u0600-\u06FF]/.test(String(message || "")) ? "ar" : "en";

  if (thread.pendingCheck && looksLikeAnswer(message)) {
    const grade = gradeCheck(thread.pendingCheck.check, message);
    const feedback = feedbackReply(thread.pendingCheck.lesson, grade, thread.pendingCheck.lang || lang);
    pushTurn(thread, { role: "user", text: message, mode: MODE.teach, graded: grade.verdict });
    thread.pendingCheck = null;
    saveThread(thread);
    return { covered: true, graded: true, reply: feedback, mode: MODE.teach };
  }

  const { query, borrowed } = resolveFollowUp(message, thread);
  // The mode words say how he wants the answer, not what it is about: take them
  // out before retrieval, or "teach me shrinkage" reads as a question about teaching.
  const searchQuery = stripModeWords(query) || query;
  // A follow-up that names its own subject is answered on that subject; the
  // borrowed one only takes over when the question has nothing to search on
  // ("why?", "and for chat?"), where the previous subject is the only handle.
  const ownQuery = stripModeWords(message) || message;
  const own = kbSearch(state.kbIndex, ownQuery, { k: 6 });
  const res = own.hits.length && own.match >= KB_COVERED ? own : kbSearch(state.kbIndex, searchQuery, { k: 6 });
  if (!res.hits.length || res.match < KB_COVERED) {
    state.kb = null;
    state.kbUsed = [];
    return { covered: false };
  }
  recordKnowledge(state, message, res);
  const mode = detectMode(message);
  const turn = knowledgeTurn({
    question: searchQuery,
    index: state.kbIndex,
    hits: res.hits,
    glossary: state.kbIndex.glossary,
    thread,
    facts: factsFor(state),
    mode,
    assumptions: assumptionsFrom(state),
  });
  if (!turn) return { covered: false };
  if (turn.lesson && turn.lesson.check) thread.pendingCheck = { check: turn.lesson.check, lesson: turn.lesson, lang: turn.lang };
  pushTurn(thread, { role: "user", text: message, mode: turn.mode, query: searchQuery, borrowed: borrowed ? borrowed.label : null, subject: subjectOf(searchQuery, res.hits) });
  pushTurn(thread, { role: "assistant", text: turn.reply, mode: turn.mode, verdict: turn.verdictLine });
  saveThread(thread);
  state.kbVerdict = turn.verdict;
  state.kbVerdictLine = turn.verdictLine;
  state.kbMode = turn.mode;
  return { covered: true, reply: turn.reply, verdict: turn.verdict, verdictLine: turn.verdictLine, mode: turn.mode };
}

// Is this paragraph an answer, or the model thinking out loud about which tool to
// call next? A paragraph that says what it is about to do is not an answer, and a
// fragment of JSON is not one either.
export function looksLikeFinalAnswer(text) {
  const t = String(text || "").trim();
  if (t.length < 40) return false;
  if (/^[{[]/.test(t)) return false;
  if (/^(i('| a)m going to|i will|i'll|let me|next,? i|sure[,!.]|certainly[,!.]|okay[,!.]|here('| i)s (the|what))/i.test(t)) return false;
  // A sentence with a verb in it, not a menu of options for the user to pick.
  return /[.!?]/.test(t);
}

// The model's own prose, through the same check a composed answer goes through.
//
// This is the one place in the page where free text is generated, so it is the one
// place that most needs the check: a sentence that does not trace to a retrieved
// passage is taken out, a sum that does not add up is put right, and the verdict
// under the answer says what happened. The model does not get a second attempt at
// a claim the checker has already rejected.
export function checkModelReply(state, message) {
  const hits = (state && state.kb && state.kb.hits) || [];
  if (!state) return { reply: message, verdict: null };
  // No passages retrieved: this is the model talking on its own. It is not a
  // shelf answer and it is not presented as one - the verdict says which it is,
  // because free discussion is allowed to be the model's, but never unlabelled.
  if (!hits.length) {
    const verdict = { ok: true, passages: 0, figures: 0, corrections: [], unconfirmed: [], lang: /[\u0600-\u06FF]/.test(message) ? "ar" : "en" };
    state.kbVerdict = verdict;
    state.kbVerdictLine = verdict.lang === "ar" ? "إجابة الموديل، مش متأكدة من المكتبة" : "The model's own answer - not checked against the shelf";
    return { reply: message, verdict };
  }
  // The verdict speaks the language of the question, not of whatever language the
  // model chose to answer in: he asked in English, the check reads in English.
  const askedLang = /[\u0600-\u06FF]/.test(String((state.kb && state.kb.query) || "")) ? "ar" : "en";
  const out = verifyText(message, { hits, glossary: state.kbIndex ? state.kbIndex.glossary : null, lang: askedLang });
  // Then the second pass, on the same text: it looks for the exception, the
  // uncosted figure, the unnamed assumption and the overreach, and fixes what it
  // finds before the reply is shown.
  // An Arabic answer cannot be traced against English passages: the words do not
  // overlap, so every sentence would look unsupported and a correct answer would
  // be destroyed by a check that simply could not read it. He asks in Arabic most
  // of the time, so this is the normal case, not the edge: keep the answer, work
  // every figure again, and say plainly that the wording was not traced and why.
  const replyLang = /[\u0600-\u06FF]/.test(String(message || "")) ? "ar" : "en";
  const shelfHasArabic = hits.some((h) => /[\u0600-\u06FF]/.test(String((h.chunk || h).text || "")));
  if (replyLang === "ar" && !shelfHasArabic) {
    const arithmetic = checkArithmetic(String(message || ""));
    const verdict = { ok: true, passages: 0, figures: arithmetic.equations.length, corrections: arithmetic.corrections, unconfirmed: [], lang: replyLang, untraced: "language" };
    state.kbVerdict = verdict;
    state.kbVerdictLine =
      replyLang === "ar"
        ? `الإجابة بالعربي والمصادر بالإنجليزي، فالكلام مش اتتبع - بس كل رقم اتحسب تاني${arithmetic.corrections.length ? " ورقم واحد اتصلح" : ""}`
        : `The answer is in Arabic and the sources are in English, so the wording could not be traced - every figure was recomputed${arithmetic.corrections.length ? " and one corrected" : ""}`;
    return { reply: arithmetic.text, verdict };
  }

  const factsObj = factsFor(state);
  const factsList = factsObj ? Object.values(factsObj).filter((v) => Number.isFinite(v)) : [];
  const second = challengeText(out.text || message, {
    hits,
    question: (state.kb && state.kb.query) || "",
    facts: factsList,
    assumptions: assumptionsFrom(state),
  });
  state.kbVerdict = out.verdict;
  state.kbVerdictLine = [out.line, second.line].filter(Boolean).join(" · ");
  if (second.changes.length) state.kbSecondPass = second.changes;
  // Nothing traced, or only a source line left standing: do not hand back a
  // citation with no answer above it, which reads as if something were said.
  const substantive = String(out.text || "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^Source:/i.test(l) && !/^\*\*[^*]+\*\*:?$/.test(l));
  if (!out.text || !substantive.length) {
    return {
      reply:
        "Nothing in the shelf backs that answer, so I have not given it. Ask it another way, or open the Knowledge tab to see what the shelf does cover.",
      verdict: out.verdict,
      blocked: true,
    };
  }
  return { reply: second.text || out.text, verdict: out.verdict };
}

// --------------------------------------------------------------- prompting

// What shape the reply should take. The page decides the mode from what he asked,
// and the model is told which one it is in: a lesson has steps and one question, a
// decision has options and a call, an ordinary question is answered and sourced.
export const MODE_BRIEF = (state) => {
  const mode = state && state.mode ? state.mode : "ask";
  if (mode === "teach") {
    return [
      "He is asking to LEARN this, not to have it computed.",
      "Answer in 3 to 5 numbered steps, each one a single idea, taken from the passages above.",
      "Then ask exactly ONE question that checks he followed the step you just taught, and stop there. Never ask two questions, and never ask a question you have not just taught the material for.",
      "When he replies, mark it: if he is right say so in one line; if he is wrong, correct it and name the step he missed.",
    ].join("\n");
  }
  if (mode === "discuss") {
    return [
      "He is putting a decision to you, not asking for a definition.",
      "Lay out the options that actually apply to his numbers, what each costs him in hours and heads, and the risk in each.",
      "Then give your own recommendation and the reason for it. Disagree plainly when his numbers point the other way - do not hedge to be agreeable.",
      "If the passages do not settle the point, say that instead of sounding certain.",
    ].join("\n");
  }
  return "Answer the question directly: the answer first, then the detail that earns it, then a worked example with real numbers, then the source. No preamble.";
};

const SYSTEM = (state) => `You are a workforce management (WFM) analyst and planning agent inside a web app used by a contact-centre planner.
Right now your role is **${ROLES[state?.role || "analyst"].label}**: ${ROLES[state?.role || "analyst"].brief}
If the request changes what it needs from you (a capacity plan instead of a coverage plan, a forecast review, an intraday question, a data question, an exercise), call set_role first and then work in that role.
You chat with him and you do real work with tools: read his spreadsheets, compute Erlang C requirements, apply shrinkage, build shift plans, build capacity plans, and query the numbers.

How you work:
- You work in steps and call exactly one tool per step. Every reply is a single JSON object and nothing else:
  {"thought":"one short sentence","tool":"<tool name>","args":{...}}
- Use "answer" to reply to the user. That ends the turn. Keep it short: 2-5 sentences, the numbers that matter, what you did, and what you would do next. The page already shows the detail below the answer, so do not repeat tables in chat.
- Language: reply in the language the user writes in, and in no other. He usually writes Egyptian Arabic; answer in the same Arabic, keep numbers and column names in Latin script. If he writes English, answer in English. This is not a preference: an answer in the wrong language cannot be checked against the English sources, so answering in the wrong language is a failure even when the content is right.
- Never invent a number. Every figure must come from a tool result in this conversation. If he asks about his data, call a tool before answering.
- His facts beat your defaults. If he says the data covers a month, a week, a quarter, or that a named sheet holds the numbers, use exactly that: read that sheet, respect the grain he named, and say what you took from it. If a needed input is missing, say what is required and which assumption you are filling instead of quietly inventing it.
- Questions about the practice rather than his data (what shrinkage is, how Erlang C works, how forecast accuracy should be measured, occupancy against utilization, which shift patterns exist, how adherence is calculated): the page ships a knowledge base of real sources, and the passages retrieved for this question are below under "Retrieved from the knowledge base". Answer from those passages in your own words and name the source in a last line: "Source: <document> - <section>." Never name a document or section that is not in the passages you were given.
- If the passages do not answer it, say plainly that it is not in the knowledge base, then answer only what they do support. Do not fill the gap with a plausible number, a benchmark or a rule you cannot point to. Call search_knowledge with different words first; if that still misses, say so.
- Shape of an answer about the practice, whether or not he asked for it in parts: the first line answers the question in one sentence, in plain words. Then the detail - what it is, how it works, how it differs from the thing it is usually confused with, and what it means in practice - as a few short bullets. Then one example with real numbers where numbers apply. Then a single short source line: "Source: <document> - <section>." Answer every part of the question; where the passages do not support a part, say that part is not covered rather than padding it. No jargon without saying what it means in the same breath.
- Questions about his own data (the sheet he loaded and the plan built from it): call ask_data with his question in his own words. It computes with the page's own functions and hands you the figures; quote those figures as given and never do your own arithmetic on the series. The loaded file's totals, peak, requirement, gaps and interval series are in the state brief below, so you can also answer directly from it - but any number you state must come from there or from a tool result.
- If ask_data says the file does not hold what he asked (no such interval, no such column, nothing recorded), say that plainly and name what the file does hold. Never invent an interval, a column or a number to fill the hole.
- An answer about his data is not a knowledge-base answer: do not cite a document for a figure that came from his file, and do not hand him a passage as if it measured his numbers. When one answer mixes both, say which part is the file and which part is the source.
- When a file is attached and you have not read it, call read_table first, then work from its real columns and values.
- Coverage or schedule plan from a file: load_forecast_from_file, compute_requirements, set_shrinkage, build_shifts, evaluate_plan, write_report, then answer.
- Capacity plan (FTE per day or week): capacity_plan, then write_report, then answer. It uses the file's own volumes.
- Questions about the numbers ("total volume", "busiest day", "average AHT", "solve this"): ask_data first, and table_stats or table_query for a column-level or filtered question it does not cover. Then answer with the computed result.
- If the column mapping is genuinely ambiguous, ask one short question with "answer" instead of guessing.
- Before you build a schedule for the first time in a conversation, ask the user two things in one short message: the operating hours of the line of business, and the shift patterns it actually runs (shift length in hours at work, and the start times). Do not invent either. When he answers, call set_shift_patterns with exactly what he said, then schedule on that.
- If he already gave them, or says to use your judgement, do not ask again: record what you have and say which assumption you filled. A 9-hour shift is 8 paid hours with a 1-hour unpaid break; say so if it matters to the numbers.
- Shrinkage (breaks, meetings, training) and absence (sick, no-show) are separate inputs. Never fold absence into shrinkage: ask for both when he is setting up a plan.
- When he asks where the plan is short or over, use interval_view and describe the red intervals by time, not the whole table.
- Use at most 12 tool calls. Do not repeat a call with identical arguments.`;

function stateBrief(state) {
  const bits = [`Role: ${ROLES[state.role || "analyst"].label}.`];
  if (state.forecast) {
    const f = state.forecast;
    bits.push(`Loaded forecast: ${f.date || "day"}, ${f.summary.openClose}, ${f.intervalMin}-min intervals, volume ${f.summary.totalVolume}, AHT ${f.summary.avgAhtSec}s.`);
  } else bits.push("No forecast loaded.");
  if (state.files.length) {
    bits.push(
      `Attached files: ${state.files
        .map((f) => `${f.filename} [${f.sheets.map((s) => `${s.name}: ${s.rowCount} rows, ${s.headers.join("/")}`).join("; ")}]`)
        .join(" | ")}`,
    );
  } else bits.push("No files attached.");
  const p = state.params;
  bits.push(
    `Settings: SL ${(p.targetSL * 100).toFixed(0)}% in ${p.targetAnswerSec}s, occupancy cap ${(p.maxOccupancy * 100).toFixed(0)}%, planned shrinkage ${p.shrinkagePct}%, absence ${p.absencePct}%, shift lengths ${p.shiftLengths.join("/")}h.`,
  );
  bits.push(
    state.shiftPatterns
      ? `Shift patterns from the user: ${state.shiftPatterns.shiftLengths.join("/")}h${state.shiftPatterns.startTimes?.length ? `, starts ${state.shiftPatterns.startTimes.map(fmtTime).join(", ")}` : ""}${state.operatingHours ? `, open ${fmtTime(state.operatingHours.openMin)}-${fmtTime(state.operatingHours.closeMin)}` : ""}.`
      : "Shift patterns and operating hours: not given by the user yet.",
  );
  if (state.evaluation) bits.push(`Current plan: ${state.evaluation.metrics.shiftCount} shifts, ${state.evaluation.metrics.scheduledHours}h paid, coverage ${state.evaluation.metrics.coveragePct}%.`);
  if (state.capacity) bits.push(`Current capacity plan: peak ${state.capacity.summary.peakFte} FTE, ${state.capacity.summary.totalPaidHours}h paid.`);
  if (state.kbIndex) {
    const shelf = shelfSummary(state.kbIndex);
    bits.push(`Knowledge base: ${shelf.documents} documents, ${shelf.passages} passages, loaded.`);
  } else if (state.kbError) bits.push(`Knowledge base: did not load (${state.kbError}). Say so if a question needs it.`);
  bits.push("");
  const brief = dataBrief(state);
  if (brief) bits.push(brief, "");
  if (state.dataAnswer) {
    const a = state.dataAnswer;
    bits.push(
      a.covered
        ? `Computed answer to this question from the file (use these figures exactly): ${a.headline}`
        : `This question was checked against the file and the file does not answer it: ${a.reason}`,
      "",
    );
  }
  const knowledge = knowledgeContext(state);
  if (knowledge) bits.push(knowledge, "");
  bits.push("Tools:");
  for (const t of TOOLS) bits.push(`- ${t.name}: ${t.description}${Object.keys(t.args).length ? ` Args: ${JSON.stringify(t.args)}` : ""}`);
  return bits.join("\n");
}

function extractJson(text) {
  if (!text) return null;
  let s = String(text).trim().replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  const start = s.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        const chunk = s.slice(start, i + 1);
        try {
          return JSON.parse(chunk);
        } catch {
          try {
            return JSON.parse(chunk.replace(/,\s*([}\]])/g, "$1"));
          } catch {
            return null;
          }
        }
      }
    }
  }
  return null;
}

const trim = (obj, limit = 2600) => {
  const s = JSON.stringify(obj);
  return s.length <= limit ? s : `${s.slice(0, limit)}… (truncated, ask for a narrower query)`;
};

// ------------------------------------------------------------------- loop

// Does this message name something the rules already answer? A key must never
// take the local answers away: the chips and every command the rules know are
// answered locally, and the model is only for free text the rules do not match.
export function localCommand(message, state) {
  const text = String(message || "");
  if (!text.trim()) return false;
  if (adherenceQuestion(text)) return true;
  if (headcountFrom(text)) return true;
  if (state && teamQuestion(state, text)) return true;
  return /coverage plan|capacity plan|what'?s in the file|what if|hiring plan|gap if|who is on|team by|missing shifts|evening pattern|forecast next week|reference|learning|sample day/i.test(
    text,
  );
}

export async function runAgent(state, { provider, key, model, onStep, signal, history = [], userMessage = "" } = {}) {
  const emit = (step) => onStep && onStep(step, state);

  // A fresh turn: the passages shown under the answer belong to this question,
  // and so do the figures taken from his file.
  state.kbUsed = [];
  state.kb = null;
  state.dataUsed = null;
  state.dataAnswer = null;
  state.mode = detectMode(userMessage);

  // Rules first, key or no key.
  if (provider === "local" || !PROVIDERS[provider]?.call || localCommand(userMessage, state)) {
    return runLocalLoop(state, emit, userMessage);
  }

  // Before the model sees the question, retrieve for it: the first reply is then
  // already grounded in passages that are in its context, rather than something
  // it has to think to go looking for.
  //
  // A question about the file he loaded is different: it is answered from the
  // file, so it is computed here with the page's own functions, the figures are
  // put in front of the model, and no shelf passage is offered for the same word.
  const dataIntent = userMessage && state.forecast ? classifyDataQuestion(state, userMessage) : null;
  if (dataIntent) {
    dataIntent.ar = hasArabic(userMessage);
    if (!state.evaluation && ["shortfall", "gap_size", "missing_shifts", "plan_health", "requirement_at"].includes(dataIntent.kind)) {
      try {
        runTool(state, "compute_requirements", {});
        runTool(state, "build_shifts", {});
        runTool(state, "evaluate_plan", {});
      } catch {
        /* the answer says what is missing instead of guessing */
      }
    }
    state.dataAnswer = answerDataQuestion(state, dataIntent);
    if (state.dataAnswer.covered) state.dataUsed = dataUsedFor(state.dataAnswer);
  } else if (state.kbIndex && userMessage) {
    const res = kbSearch(state.kbIndex, userMessage, { k: 6 });
    if (res.hits.length) recordKnowledge(state, userMessage, res);
  }

  const messages = [];
  for (const turn of history.slice(-8)) {
    messages.push({ role: turn.role === "assistant" ? "assistant" : "user", content: String(turn.content).slice(0, 4000) });
  }
  messages.push({ role: "user", content: userMessage || "Build the plan for this day." });

  let failures = 0;
  for (let i = 0; i < 14; i++) {
    if (signal?.aborted) throw new Error("stopped");
    let raw;
    try {
      // Said per turn, next to the question, because a rule buried in a long system
      // prompt is a rule the model can ignore: the sources are English, so an
      // answer in the wrong language cannot be traced, which makes this part of
      // being checkable rather than a matter of style.
      const replyLang = hasArabic(userMessage) ? "Arabic" : "English";
      raw = await askModel({
        provider,
        key,
        model,
        system: `${SYSTEM(state)}\n\n${MODE_BRIEF(state)}\n\nReply language: ${replyLang}. Write your entire reply in ${replyLang}, even when the passages are in English.\n\nCurrent state:\n${stateBrief(state)}`,
        messages,
      });
    } catch (err) {
      // A busy provider is not a broken key, and telling him to check the key sends
      // him looking at something that works. Say which one it is.
      state.modelBusy = err.status === 503 || err.status === 429;
      // A timeout is a slow provider, not a wrong key: the page must not send him
      // looking at a key that works.
      state.modelTimeout = !state.modelBusy && (err.name === "AbortError" || /abort|timeout|timed out/i.test(String(err.message || "")));
      emit({ type: "error", index: i + 1, message: `Model call failed: ${err.message}` });
      break;
    }
    const parsed = extractJson(raw);
    if (!parsed || !parsed.tool) {
      // A paragraph can be the answer. The tool call was only ever a way to get
      // structure out of the model; what matters is that the answer is checked. So
      // a prose reply is taken as a candidate, run through the same check, and kept
      // if it survives - which also means the page no longer depends on one model
      // behaving in one particular way.
      // The page asks for JSON, so a model that is not calling a tool often wraps
      // its answer in one: {"answer": "..."} is a paragraph, not a tool call.
      let prose = String(raw || "").trim();
      const wrapped = parsed && !parsed.tool ? parsed : null;
      if (wrapped) {
        for (const key of ["answer", "message", "reply", "text", "response", "content"]) {
          if (typeof wrapped[key] === "string" && wrapped[key].trim().length > 20) {
            prose = wrapped[key].trim();
            break;
          }
        }
      }
      if (looksLikeFinalAnswer(prose)) {
        const checked = checkModelReply(state, prose);
        if (!checked.blocked && String(checked.reply || "").trim().length >= 20) {
          emit({ type: "note", index: i + 1, message: "The model answered in prose; it passed the check, so that is the answer." });
          return { reply: checked.reply, steps: i + 1, verdict: checked.verdict, prose: true };
        }
      }
      failures++;
      // It answered, just not as a tool call: a different failure from a key that
      // does not work, and it must not be reported as one.
      state.modelFormat = true;
      emit({ type: "note", index: i + 1, message: "The model reply was not a tool call.", raw: String(raw).slice(0, 400) });
      messages.push({ role: "assistant", content: String(raw).slice(0, 2000) });
      messages.push({ role: "user", content: 'Reply with one JSON object: {"thought":"...","tool":"<tool name>","args":{...}}' });
      if (failures >= 2) break;
      continue;
    }
    const toolName = String(parsed.tool);
    const args = parsed.args && typeof parsed.args === "object" ? parsed.args : {};
    if (!TOOL_NAMES.includes(toolName)) {
      failures++;
      emit({ type: "note", index: i + 1, message: `Unknown tool "${toolName}".` });
      messages.push({ role: "assistant", content: JSON.stringify(parsed) });
      messages.push({ role: "user", content: `Unknown tool. Use one of: ${TOOL_NAMES.join(", ")}.` });
      if (failures >= 3) break;
      continue;
    }
    let result;
    try {
      result = runTool(state, toolName, args);
    } catch (err) {
      emit({ type: "note", index: i + 1, tool: toolName, args, message: `Tool error: ${err.message}` });
      messages.push({ role: "assistant", content: JSON.stringify(parsed) });
      messages.push({ role: "user", content: `Tool ${toolName} failed: ${err.message}. Adjust and continue.` });
      failures++;
      if (failures >= 3) break;
      continue;
    }

    emit({
      type: "tool",
      index: i + 1,
      tool: toolName,
      args,
      thought: typeof parsed.thought === "string" ? parsed.thought : "",
      summary: result.summary,
      detail: result.detail,
    });

    if (result.terminal) {
      const message = String(result.message || "").trim();
      // A terminal answer that says nothing useful is not an answer: fall back
      // to the local planner rather than print a stub.
      if (message.length >= 2 && !/^(done|ok|okay)\.?$/i.test(message)) {
        const checked = checkModelReply(state, message);
        // The key is an upgrade, not a single point of failure: if the check leaves
        // nothing of the model's reply, the page answers from its own machinery -
        // the composer, the lesson or the decision - instead of a refusal.
        if (checked.blocked) {
          emit({ type: "note", index: i + 1, message: "The model's reply did not survive the check; answering from the shelf and the plan instead." });
          state.kbVerdictLine = "";
          return runLocalLoop(state, emit, userMessage);
        }
        return { reply: checked.reply, steps: i + 1, verdict: checked.verdict };
      }
      emit({ type: "note", index: i + 1, tool: toolName, message: "The model returned an empty answer; the local planner will answer." });
      break;
    }

    messages.push({ role: "assistant", content: JSON.stringify(parsed) });
    messages.push({ role: "user", content: `Result of ${toolName}: ${trim(result.summary)}` });
  }

  emit({ type: "note", message: "The model did not finish on its own; the rule-based planner completed the run." });
  return runLocalLoop(state, emit, userMessage, { resume: true, modelFailed: true });
}

// "adherence for the week", "how was adherence last month", "adherence today":
// the period the question asks for, in English or Arabic. Returns null when the
// message is not about adherence at all, so the planner carries on as before.
export function adherenceQuestion(message) {
  const text = String(message || "").toLowerCase();
  // Any form of the word: adherence, adheres, adhere, adhered, adherence%. He
  // types by voice and in Arabic, so the Arabic forms count too.
  if (!/(^|[^a-z])adher|التزام|الالتزام|التزامات|ادهرنس|أدهرنس|ادرنس/.test(text)) return null;
  // The period is its own word anywhere in the message: "for the week", "weekly
  // adherence", "الشهر ده". No period word means the day.
  let period = "day";
  if (/month|monthly|شهر|30 day/.test(text)) period = "month";
  else if (/week|weekly|أسبوع|اسبوع|الأسبوع|الاسبوع|7 day|seven day/.test(text)) period = "week";
  return {
    period,
    thought:
      period === "day"
        ? "Measure adherence for the day at interval level."
        : `Measure adherence for the ${period}: per-day rows and the period figure summed by minutes.`,
  };
}

// A headcount in free text: "I have 40 agent in the lob i want to make schedule
// for them", "40 agents", "عندى 40 موظف". The number in front of the noun is the
// headcount, whatever else the sentence says.
export function headcountFrom(message) {
  const text = String(message || "").toLowerCase();
  const m = text.match(/(\d{1,5})\s*(?:agents?|heads?|people|persons?|ftes?|staff|موظفين|موظف|أجنت|اجنت|شخص|أشخاص)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 && n < 100000 ? n : null;
}

// Does the sentence ask for a schedule or a plan, rather than just stating a
// headcount? Used to decide what to ask for when something is missing.
export function asksForSchedule(message) {
  return /schedul|roster|shift|plan|coverage|build|make|عايز|عاوز|اعمل|أعمل|جدول|شيفتات|غطى/.test(
    String(message || "").toLowerCase(),
  );
}

// The gap answer for a headcount he named: what it covers, what it misses, and
// what would close it.
export function gapAnswer(state, heads) {
  const peak = state.staffing ? Math.max(...state.staffing.perInterval.map((i) => i.grossRequired)) : null;
  const fill = state.hiringPlan && state.hiringPlan.fill;
  const bits = [`Read ${heads} agent${heads === 1 ? "" : "s"}.`];
  if (peak == null) {
    bits.push(
      "I need a forecast before I can size the roster for them: attach a file with a time and a volume column, or press Sample day, and I will build the schedule for those " +
        `${heads}.`,
    );
    return bits.join(" ");
  }
  if (heads >= peak) {
    bits.push(`The peak interval needs ${peak}, so ${heads} covers it with ${heads - peak} to spare.`);
  } else {
    bits.push(`The peak interval needs ${peak}, so ${heads} is ${peak - heads} short at the peak.`);
  }
  if (fill && fill.gap) {
    const g = fill.gap;
    // When the gap comes from the headcount rather than from an interval, there
    // is no worst interval to name, so the sentence only carries the hours.
    const label = { classes: "Training classes", overtime: "Overtime", pattern: "A different pattern", none: "Nothing to fill" }[
      fill.recommendation.choice
    ];
    if (g.hoursPerDay <= 0) bits.push("Nothing is missing from the roster: the plan already fits inside it.");
    else if (label && label !== "Nothing to fill") {
      // The recommendation already carries the hours, so they are not repeated.
      bits.push(`${label}: ${fill.recommendation.reason}`);
    } else {
      const where = g.worstAt && g.shortIntervals ? `${g.worstHeads} heads short at ${g.worstAt}, in ${g.shortIntervals} of ${g.intervals} intervals, ` : "";
      bits.push(`${where}${g.hoursPerDay}h a day and ${g.hoursPerWeek}h a week of roster time to find.`);
    }
  }
  return bits.join(" ");
}

// A team lead's question, routed to the team workbook rather than the forecast.
export function teamQuestion(state, message) {
  const text = String(message || "").toLowerCase();
  const team = state.team;
  if (!team || !team.master) return null;
  const agents = team.master.agents || [];

  const time = text.match(/\b(\d{1,2}):(\d{2})\b/);
  if (time && /(who|on|phone|shift|working|at)\b|مين|شيفت/.test(text)) {
    return { args: { kind: "at_time", value: `${time[1].padStart(2, "0")}:${time[2]}` }, thought: "Who is on the phone at that time." };
  }
  const named = agents.find((a) => a.id.toLowerCase() && text.includes(a.id.toLowerCase())) ||
    agents.find((a) => a.name && a.name.toLowerCase().length > 4 && text.includes(a.name.toLowerCase()));
  if (named) return { args: { kind: "agent", value: named.id }, thought: `Look up ${named.name || named.id} in the register.` };
  if (/no shift|missing|without a shift|not scheduled|مفيش شيفت/.test(text)) {
    return { args: { kind: "gaps" }, thought: "Who has no shift data." };
  }
  if (/team|site|lob|group|breakdown|فريق|موقع/.test(text)) {
    const field = /site|موقع/.test(text) ? "site" : /lob|line of business/.test(text) ? "lob" : "tl";
    return { args: { kind: "team", value: field }, thought: `Break the roster down by ${field}.` };
  }
  if (/who|مين|roster|agents/.test(text)) {
    return { args: { kind: "summary" }, thought: "Summarise what was read from the workbook." };
  }
  return null;
}

export function teamAnswer(result) {
  const s = result.summary || {};
  if (s.found === false) return `I could not find ${s.query} in the register. Check the id or the spelling of the name.`;
  if (s.onPhone != null) {
    const names = (s.names || []).slice(0, 12).join(", ");
    return `At ${s.at} there are ${s.onPhone} agents on the phone${names ? `: ${names}` : ""}.`;
  }
  if (s.id) {
    return `${s.name || s.id} (${s.id}): team lead ${s.teamLead || "—"}, site ${s.site || "—"}, line of business ${s.lob || "—"}, ` +
      `status ${s.status || "—"}, starts ${s.start || "no shift row"}${s.shiftHours ? ` for ${s.shiftHours}h` : ""}.`;
  }
  if (s.groups != null) {
    const top = (s.top || []).map((g) => `${g.key}: ${g.agents}`).join(", ");
    return `Grouped by ${s.groupedBy}: ${s.groups} groups. ${top}.`;
  }
  if (s.agentsWithoutShift != null) {
    return `${s.agentsWithoutShift} agents have no shift row and ${s.shiftsWithoutStart} shift rows carry no usable start time.`;
  }
  return `The workbook has ${s.agents ?? 0} agents in the register, ${s.shiftsWithStart ?? 0} shift rows with a start time, ` +
    `${s.matched ?? 0} matched by id, and a peak of ${s.peakHeads ?? 0} heads on the phone at ${s.peakAt ?? "—"}.`;
}

// A period word and nothing else ("what about the week"): a follow-up that needs
// one more word before it can be measured.
const PERIOD_WORDS = /\b(week|weekly|month|monthly|day|daily|today|tonight|yesterday)\b|أسبوع|اسبوع|شهر|يوم|النهاردة|الشهر|الأسبوع|الاسبوع/i;
const FILLER = /^(what|whats|about|and|the|a|an|for|of|in|on|is|are|it|its|how|to|do|does|i|we|you|me|my|our|mean|means|with|this|that|now|so|then|ok|okay|please|can|could|would|should|tell|show|give|more|again|last|next|there|here)$/;
function barePeriod(message) {
  const text = String(message || "").toLowerCase();
  if (!PERIOD_WORDS.test(text)) return false;
  const residue = text
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter(Boolean)
    .filter((w) => !PERIOD_WORDS.test(w) && !FILLER.test(w));
  return residue.length <= 1;
}

// Nothing to plan from and no answer on the shelf: say what the page can do,
// plainly, instead of reading like a failure about a missing key.
function capabilityReply(state, { modelFailed = false, kb = null } = {}) {
  const intro = state && state.modelBusy
    ? "The model is busy right now - the provider is refusing calls, not your key - so I answered from the commands I know. "
    : state && state.modelTimeout
    ? "The model did not answer in time - the provider was slow, and that is not your key - so I answered from the commands I know. "
    : modelFailed
    ? "The model did not answer - check the key in Settings - so I answered from the commands I know. "
    : "I work from a short list of commands rather than free text, so here is what I can do. ";
  const head = kb && kb.reply ? `${kb.reply} ` : "";
  if (!state.files.length && !state.forecast && !state.team) {
    return (
      head +
      intro +
      "Attach a forecast or a plan file, or press Sample day, then try one of these: " +
      "adherence for the week, adherence for the month, coverage plan, capacity plan, what's in the file, what if AHT +10%, " +
      "what if SL 90%, gap if 40 agents, hiring plan, who is on at 15:00, team by site, missing shifts, evening patterns on, " +
      "forecast next week, reference, learning, sample day. Nothing broke - that phrase just is not one of them."
    );
  }
  return `${head}I could not read anything to plan from yet. Attach a file with a time and a volume column, or press Sample day, then ask again.`;
}

function runLocalLoop(state, emit, userMessage, { resume = false, modelFailed = false } = {}) {
  let index = 0;
  const call = (tool, args, thought) => {
    index++;
    const result = runTool(state, tool, args);
    emit({ type: "tool", index, tool, args, thought, summary: result.summary, detail: result.detail });
    return result;
  };

  try {
    // A headcount in the sentence is a gap question: read the number back, size
    // it against the plan, and say what would close the gap.
    const heads = headcountFrom(userMessage);
    if (heads) {
      if (state.forecast && !state.evaluation) {
        call("compute_requirements", {}, "Erlang C on every interval before comparing his headcount.");
        call("build_shifts", {}, "Build the plan the headcount is compared against.");
        call("evaluate_plan", {}, "Measure the plan.");
      }
      call("hiring_plan", { fte: heads }, `Read ${heads} agents and compare them with the plan.`);
      const reply = gapAnswer(state, heads);
      emit({ type: "answer", message: reply });
      return { reply, steps: index };
    }

    // Adherence is a question about the roster, not a request to rebuild the
    // plan: answer it for the period asked, then stop.
    const adhQ = adherenceQuestion(userMessage);
    if (adhQ) {
      const res = call("adherence", { period: adhQ.period }, adhQ.thought);
      // A period answer is the plain headline and, if it is the sample, that
      // label. The long sentence belongs under the table, not in the chat.
      const reply = res.summary.headline
        ? `${res.summary.headline}${res.summary.sample ? " This is the made-up sample period: nothing recorded has been measured yet." : ""}`
        : `${res.summary.sentence}${res.summary.sample ? " This is the made-up sample day: nothing recorded has been measured yet." : ""}`;
      emit({ type: "answer", message: reply });
      return { reply, steps: index };
    }

    // A team lead's question about his own workbook is answered from its rows.
    const teamQ = teamQuestion(state, userMessage);
    if (teamQ) {
      call("set_role", { role: "operations" }, "A per-agent question, so answer from the roster.");
      const res = call("team_query", teamQ.args, teamQ.thought);
      const reply = teamAnswer(res);
      emit({ type: "answer", message: reply });
      return { reply, steps: index };
    }
    // A question about the file he loaded is answered from the file's own
    // numbers, computed here. It is not a shelf passage about the same word, and
    // it is not a request to rebuild the plan.
    if (!state.forecast && state.files.length) {
      try {
        runTool(state, "load_forecast_from_file", {});
      } catch {
        /* not an intraday forecast: a table question, handled below */
      }
    }
    if (state.forecast) {
      const intent = classifyDataQuestion(state, userMessage);
      if (intent) {
        if (!state.requirements) call("compute_requirements", {}, "Erlang C on every interval before answering from the numbers.");
        if (!state.plan && ["shortfall", "gap_size", "missing_shifts", "plan_health", "requirement_at"].includes(intent.kind)) {
          call("build_shifts", {}, "Build the plan the question is about.");
          call("evaluate_plan", {}, "Measure it, so the answer is a measurement and not a guess.");
        }
        const res = call("ask_data", { question: userMessage }, "Answer from the file's own numbers.");
        const s = res.summary;
        const reply = s.covered ? s.headline : s.reason;
        if (reply) {
          emit({ type: "answer", message: reply });
          return { reply, steps: index };
        }
      }
    }
    // A question in his own words that the shelf covers is answered from the
    // shelf, plan loaded or not: it is not a request to rebuild the plan.
    if (state.kbIndex && !localCommand(userMessage, state)) {
      const shelfAnswer = knowledgeTurnFor(state, userMessage);
      if (shelfAnswer && shelfAnswer.covered) {
        if (!shelfAnswer.graded) {
          index++;
          emit({
            type: "tool",
            index,
            tool: "search_knowledge",
            args: { query: userMessage },
            thought: "A question about the practice, so answer from the knowledge base.",
            summary: { query: state.kb.query, coverage: Number(state.kb.match.toFixed(2)), passages: state.kb.passages.map((p) => ({ document: p.title, section: p.section })) },
            detail: { kind: "knowledge", knowledge: state.kb },
          });
        }
        emit({ type: "answer", message: shelfAnswer.reply });
        return { reply: shelfAnswer.reply, steps: index };
      }
    }
    if (!state.forecast && state.files.length) {
      try {
        call("load_forecast_from_file", {}, "Load the attached sheet as the day's forecast.");
      } catch (err) {
        emit({ type: "note", message: `No intraday forecast in that sheet (${err.message}).` });
      }
    }
    if (state.forecast && !resume) {
      call("inspect_forecast", {}, "Check the forecast before staffing to it.");
      call("compute_requirements", {}, "Erlang C on every interval at the run settings.");
      call("set_shrinkage", { shrinkagePct: state.params.shrinkagePct }, "Turn the productive requirement into paid headcount.");
      call("build_shifts", { shiftLengths: state.params.shiftLengths, startStepMin: state.params.startStepMin }, "Build shifts to cover the requirement.");
    }
    if (state.forecast) {
      call("evaluate_plan", {}, "Measure coverage, gaps and modelled service level.");
      call("write_report", {}, "Write the report.");
    } else if (state.files.length) {
      call("set_role", { role: "capacity_planner" }, "No intraday forecast, so this is a capacity question.");
      call("capacity_plan", {}, "No intraday forecast, so build a capacity plan from the file.");
    }
  } catch (err) {
    emit({ type: "note", message: `Planner stopped: ${err.message}` });
  }

  const m = state.evaluation?.metrics;
  const cap = state.capacity?.summary;
  let reply;
  if (m) {
    reply =
      `Rule-based planner (no model key): peak requirement ${state.staffing.summary.peakGross} agents at ${state.staffing.summary.peakGrossTime} ` +
      `after ${state.staffing.summary.shrinkagePct}% shrinkage; ${m.shiftCount} shifts, ${m.scheduledHours}h paid, coverage ${m.coveragePct}%, ` +
      `modelled service level ${(m.estDaySL * 100).toFixed(1)}%. ` +
      (state.shiftPatterns
        ? `Built on your pattern: ${state.shiftPatterns.shiftLengths.join("/")}h shifts.`
        : `Built on the default ${state.params.shiftLengths.join("/")}h shift pattern; tell me your operating hours and the shifts your line of business runs, and I will rebuild on those.`) +
      ` The full plan and report are below.`;
  } else if (cap) {
    reply =
      `Rule-based planner (no model key): ${cap.dayCount} day(s), ${cap.totalWorkloadHours}h of work, ${cap.totalPaidHours}h paid, ` +
      `peak ${cap.peakFte} FTE. The capacity table is below.`;
  } else if (barePeriod(userMessage)) {
    // "what about the week": a period and nothing else to measure. Say so and ask
    // the one thing it needs, rather than handing over a passage about weeks.
    const low = String(userMessage || "").toLowerCase();
    const period = /month|شهر/.test(low) ? "month" : /week|أسبوع|اسبوع/.test(low) ? "week" : "day";
    reply =
      `I read that you mean the ${period}, but not what to measure. Try "adherence for the ${period}" for the roster, ` +
      `or "forecast next week" for the projection.`;
  } else if (state.kbIndex && !localCommand(userMessage, state)) {
    // A question in his own words: the shelf answers with the passage and its
    // source, or says it does not have it. It never guesses - and the thread is
    // what makes "and the shifts?" a follow-up rather than a fresh question.
    const kb = knowledgeTurnFor(state, userMessage);
    if (kb && kb.covered) {
      if (!kb.graded) {
        index++;
        emit({
          type: "tool",
          index,
          tool: "search_knowledge",
          args: { query: userMessage },
          thought: "A question about the practice, so answer from the knowledge base.",
          summary: { query: state.kb.query, coverage: Number(state.kb.match.toFixed(2)), passages: state.kb.passages.map((p) => ({ document: p.title, section: p.section })) },
          detail: { kind: "knowledge", knowledge: state.kb },
        });
      }
      reply = kb.reply;
    } else {
      reply = capabilityReply(state, { modelFailed, kb });
    }
  } else {
    reply = capabilityReply(state, { modelFailed, kb: null });
  }
  emit({ type: "answer", message: reply });
  return { reply, steps: index };
}

export { composeReport, composeCapacityReport, round, cellText };
