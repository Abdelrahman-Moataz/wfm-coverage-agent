// Adherence at interval level, and ASA stated the way the standard states it.
//
// Two things the planner did not do. It plans a roster and never checks whether
// the roster was followed, and its reference explained ASA as the wait among the
// contacts that wait while the formula printed beside it returns the wait across
// every contact offered. Both live here, in one module the page can wire without
// the planning engine changing.
//
// Adherence is measured at the interval, because that is the grain a real-time
// team acts on: an agent who is 12 minutes late is invisible in a day figure and
// obvious in the interval they were late in.
//
// Everything here is pure: spans in, numbers out. No DOM, no state, no files.
//
// Wiring, for the page: measureAdherence() takes the roster and the recorded
// activity and returns interval rows, agent rows and a day summary;
// spansFromIntervalPairs()/spansFromRows() turn a parsed adherence table into
// those two lists; asaFromQueue gives the modelled ASA and
// asaFromMeasured/asaFromIntervals the measured one; asaSentence and
// adherenceSentence are the lines the report prints; REFERENCE_PATCH carries the
// corrected reference entries; sampleAdherenceDay is a made-up day for the card to
// show before a file is loaded.

import { erlangC } from "./erlang.js";

const round = (v, d = 1) => {
  const f = 10 ** d;
  return Math.round(v * f) / f;
};

export const clock = (minutes) => {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
};

// ---------------------------------------------------------------- states

// The activity an agent can be scheduled for, and be found in. "off" is the one
// state that is not scheduled time: it is the absence of a schedule, so it never
// enters the adherence denominator.
export const ADHERENCE_STATES = ["on-phone", "break", "meeting", "training", "coaching", "off"];

// A target is a setting, not a standard: the tool takes it from the page and
// reports how many intervals fall under it.
export const ADHERENCE_TARGET = 85;

const ALIASES = new Map(
  Object.entries({
    "on-phone": "on-phone",
    "on phone": "on-phone",
    phone: "on-phone",
    call: "on-phone",
    calls: "on-phone",
    voice: "on-phone",
    chat: "on-phone",
    email: "on-phone",
    work: "on-phone",
    working: "on-phone",
    available: "on-phone",
    ready: "on-phone",
    idle: "on-phone",
    wrap: "on-phone",
    acw: "on-phone",
    "after call": "on-phone",
    "after-call": "on-phone",
    hold: "on-phone",
    productive: "on-phone",
    break: "break",
    breaks: "break",
    lunch: "break",
    rest: "break",
    prayer: "break",
    meeting: "meeting",
    meetings: "meeting",
    huddle: "meeting",
    "1:1": "meeting",
    "one to one": "meeting",
    training: "training",
    coaching: "coaching",
    coach: "coaching",
    off: "off",
    "off-phone": "off",
    "off phone": "off",
    "not scheduled": "off",
    "off-schedule": "off",
    unscheduled: "off",
    leave: "off",
    vacation: "off",
    holiday: "off",
    absent: "off",
    absence: "off",
  }),
);

// Any label the table above does not know keeps its own name, lowercased, so two
// spans that carry the same unknown label still match each other instead of both
// turning into a deviation.
export function normalizeState(value) {
  const raw = String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!raw) return "on-phone";
  return ALIASES.get(raw) ?? raw;
}

// ---------------------------------------------------------------- spans

const toNumber = (value) => {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

// A span is one agent doing one thing from startMin to endMin, in minutes from
// midnight. Anything malformed is dropped rather than guessed at.
function normalizeSpans(spans, { dayStart = 0, dayEnd = 1440 } = {}) {
  const out = [];
  for (const span of spans || []) {
    const start = toNumber(span.startMin);
    const end = toNumber(span.endMin);
    if (start == null || end == null) continue;
    const a = Math.max(dayStart, Math.min(start, end));
    const b = Math.min(dayEnd, Math.max(start, end));
    if (!(b > a)) continue;
    out.push({
      agent: String(span.agent ?? "").trim() || "unassigned",
      startMin: a,
      endMin: b,
      state: normalizeState(span.state),
    });
  }
  return out;
}

// Overlaps between two spans, in minutes.
export function overlapMinutes(aStart, aEnd, bStart, bEnd) {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

// The union of a set of spans: the minutes actually covered, with overlaps
// counted once. Used for the work-outside-the-schedule figure, where two records
// of the same minute are still one minute.
function unionSpans(spans) {
  const sorted = [...spans].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  const out = [];
  for (const span of sorted) {
    const last = out[out.length - 1];
    if (last && span.startMin <= last.endMin) last.endMin = Math.max(last.endMin, span.endMin);
    else out.push({ startMin: span.startMin, endMin: span.endMin });
  }
  return out;
}

const unionLength = (spans) => spans.reduce((total, s) => total + (s.endMin - s.startMin), 0);

const unionOverlap = (a, b) =>
  a.reduce(
    (total, x) => total + b.reduce((inner, y) => inner + overlapMinutes(x.startMin, x.endMin, y.startMin, y.endMin), 0),
    0,
  );

// Rows from a table - agent, a time or a start minute, a state, minutes - become
// spans, so a parsed adherence file needs no reshaping before it is measured.
// `minutes` wins over an end time when both are given.
export function spansFromRows(rows = [], { intervalMin = 30, defaultState = "on-phone" } = {}) {
  const spans = [];
  for (const row of rows || []) {
    const agent = String(row.agent ?? row.name ?? "").trim();
    if (!agent) continue;
    const state = normalizeState(row.state ?? row.activity ?? defaultState);
    let start = toNumber(row.startMin);
    if (start == null && row.time != null) start = parseClock(row.time);
    if (start == null) continue;
    const minutes = toNumber(row.minutes);
    const end = minutes != null ? start + minutes : toNumber(row.endMin) ?? start + intervalMin;
    spans.push({ agent, startMin: start, endMin: end, state });
  }
  return spans;
}

export function parseClock(value) {
  const m = String(value ?? "").trim().match(/^(\d{1,2}):?(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const mm = Number(m[2]);
  if (h > 24 || mm > 59) return null;
  return h * 60 + mm;
}

// An adherence export usually carries both sides in one row: the agent, the
// interval, the activity the schedule asked for and the activity recorded. Each
// row becomes one scheduled span and one recorded span, and a row with no
// recorded activity becomes a scheduled span with nothing against it - which is
// what an absence looks like.
export function spansFromIntervalPairs(rows = [], { intervalMin = 30, defaultState = "on-phone" } = {}) {
  const scheduled = [];
  const actual = [];
  for (const row of rows || []) {
    const agent = String(row.agent ?? row.name ?? "").trim();
    if (!agent) continue;
    let start = toNumber(row.startMin);
    if (start == null && row.time != null) start = parseClock(row.time);
    if (start == null) continue;
    const minutes = toNumber(row.minutes) ?? (Number(intervalMin) > 0 ? Number(intervalMin) : 30);
    const span = { agent, startMin: start, endMin: start + minutes };
    const planned = normalizeState(row.scheduled ?? row.schedule ?? row.planned ?? defaultState);
    const recorded = row.actual ?? row.recorded ?? row.worked ?? null;
    if (planned !== "off") scheduled.push({ ...span, state: planned });
    if (recorded != null) {
      const state = normalizeState(recorded);
      if (state !== "off") actual.push({ ...span, state });
    }
  }
  return { scheduled, actual };
}

// ----------------------------------------------------------------- adherence

// Measure adherence at interval level.
//
//   scheduled: [{ agent, startMin, endMin, state }]  what the roster said
//   actual:    [{ agent, startMin, endMin, state }]  what the system recorded
//
// For each agent and each interval:
//   scheduled minutes  - every scheduled minute that is not "off"
//   adherent minutes   - scheduled minutes spent in the scheduled activity
//   absent minutes     - scheduled minutes with no recorded activity at all
//   wrong activity     - recorded, but not the scheduled activity (a break taken
//                        during on-phone time, a meeting during a break)
// Minutes worked outside the schedule are not adherence: they are reported as
// extra time, because a contact answered off-roster does not make the roster
// have been followed.
export function measureAdherence({
  scheduled = [],
  actual = [],
  intervalMin = 30,
  openMin = null,
  closeMin = null,
  target = ADHERENCE_TARGET,
  dayStart = 0,
  dayEnd = 1440,
} = {}) {
  const step = Number(intervalMin) > 0 ? Number(intervalMin) : 30;
  const sched = normalizeSpans(scheduled, { dayStart, dayEnd });
  const act = normalizeSpans(actual, { dayStart, dayEnd });
  const exceptions = [];

  const agents = [...new Set([...sched.map((s) => s.agent), ...act.map((s) => s.agent)])].sort();

  const byAgent = new Map(agents.map((a) => [a, { sched: [], act: [] }]));
  for (const s of sched) byAgent.get(s.agent).sched.push(s);
  for (const a of act) byAgent.get(a.agent).act.push(a);

  const open =
    toNumber(openMin) ??
    (sched.length ? Math.floor(Math.min(...sched.map((s) => s.startMin)) / step) * step : null);
  const close =
    toNumber(closeMin) ??
    (sched.length ? Math.ceil(Math.max(...sched.map((s) => s.endMin)) / step) * step : null);

  const empty = {
    intervalMin: step,
    target,
    intervals: [],
    agents: [],
    exceptions,
    summary: {
      intervalMin: step,
      target,
      intervals: 0,
      agents: 0,
      scheduledMinutes: 0,
      adherentMinutes: 0,
      adherencePct: null,
      absentMinutes: 0,
      wrongActivityMinutes: 0,
      extraMinutes: 0,
      scheduledHours: 0,
      intervalsBelowTarget: 0,
      agentsBelowTarget: 0,
      worstInterval: null,
    },
  };
  if (open == null || close == null || !(close > open)) return empty;

  const slots = [];
  for (let t = open; t < close; t += step) slots.push({ startMin: t, endMin: t + step });

  const intervalRows = slots.map((slot) => ({
    startMin: slot.startMin,
    endMin: slot.endMin,
    time: clock(slot.startMin),
    scheduledAgents: 0,
    scheduledMinutes: 0,
    adherentMinutes: 0,
    absentMinutes: 0,
    wrongActivityMinutes: 0,
    extraMinutes: 0,
  }));

  const agentRows = [];

  for (const agent of agents) {
    const { sched: s, act: a } = byAgent.get(agent);
    const mine = {
      agent,
      scheduledMinutes: 0,
      adherentMinutes: 0,
      absentMinutes: 0,
      wrongActivityMinutes: 0,
      extraMinutes: 0,
    };

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const row = intervalRows[i];

      // Scheduled minutes in this interval, split by the state they were meant for.
      let scheduledHere = 0;
      const perState = [];
      for (const span of s) {
        if (span.state === "off") continue;
        const m = overlapMinutes(span.startMin, span.endMin, slot.startMin, slot.endMin);
        if (m <= 0) continue;
        perState.push({ state: span.state, minutes: m });
        scheduledHere += m;
      }

      // A single agent cannot be scheduled for more minutes than the interval
      // holds. Overlapping rows are a data fault, so they are scaled back to the
      // interval and reported instead of quietly inflating the denominator.
      if (scheduledHere > step + 1e-9) {
        const excess = scheduledHere - step;
        const factor = step / scheduledHere;
        for (const p of perState) p.minutes *= factor;
        scheduledHere = step;
        exceptions.push({ kind: "overlapping-schedule", agent, time: row.time, minutes: round(excess, 1) });
      }

      // Recorded minutes in this interval, per state. "off" is not coverage.
      let actualHere = 0;
      const actualByState = new Map();
      for (const span of a) {
        if (span.state === "off") continue;
        const m = overlapMinutes(span.startMin, span.endMin, slot.startMin, slot.endMin);
        if (m <= 0) continue;
        actualByState.set(span.state, (actualByState.get(span.state) || 0) + m);
        actualHere += m;
      }
      if (actualHere > step + 1e-9) {
        exceptions.push({ kind: "overlapping-actual", agent, time: row.time, minutes: round(actualHere - step, 1) });
      }

      let adherent = 0;
      for (const p of perState) {
        const same = actualByState.get(p.state) || 0;
        adherent += Math.min(p.minutes, same);
      }
      // Coverage is what the agent was actually doing, whatever it was, capped by
      // the time scheduled - so the same minutes are never both adherent and absent.
      const coveredByAny = Math.min(scheduledHere, actualHere);
      const absent = Math.max(0, scheduledHere - coveredByAny);
      const wrong = Math.max(0, coveredByAny - adherent);

      // Recorded work in this interval that the schedule did not ask for. Only the
      // scheduled window is visible here; the agent and day figures below add the
      // work that happened outside the window entirely.
      const extra = Math.max(0, actualHere - coveredByAny);

      row.scheduledMinutes += scheduledHere;
      row.adherentMinutes += adherent;
      row.absentMinutes += absent;
      row.wrongActivityMinutes += wrong;
      row.extraMinutes += extra;
      if (scheduledHere > 0) row.scheduledAgents += 1;

      mine.scheduledMinutes += scheduledHere;
      mine.adherentMinutes += adherent;
      mine.absentMinutes += absent;
      mine.wrongActivityMinutes += wrong;
    }

    // Work outside the schedule, over the whole record rather than the window:
    // minutes the agent was present, minus the minutes the roster had them in.
    const scheduledUnion = unionSpans(s.filter((span) => span.state !== "off"));
    const presentUnion = unionSpans(a.filter((span) => span.state !== "off"));
    mine.extraMinutes = Math.max(0, unionLength(presentUnion) - unionOverlap(presentUnion, scheduledUnion));

    agentRows.push({
      ...mine,
      scheduledMinutes: round(mine.scheduledMinutes, 1),
      adherentMinutes: round(mine.adherentMinutes, 1),
      absentMinutes: round(mine.absentMinutes, 1),
      wrongActivityMinutes: round(mine.wrongActivityMinutes, 1),
      extraMinutes: round(mine.extraMinutes, 1),
      adherencePct: mine.scheduledMinutes > 0 ? round((mine.adherentMinutes / mine.scheduledMinutes) * 100, 1) : null,
      belowTarget:
        mine.scheduledMinutes > 0 ? round((mine.adherentMinutes / mine.scheduledMinutes) * 100, 1) < target : false,
    });
  }

  const intervals = intervalRows.map((row) => ({
    ...row,
    scheduledMinutes: round(row.scheduledMinutes, 1),
    adherentMinutes: round(row.adherentMinutes, 1),
    absentMinutes: round(row.absentMinutes, 1),
    wrongActivityMinutes: round(row.wrongActivityMinutes, 1),
    extraMinutes: round(row.extraMinutes, 1),
    // No scheduled minutes means no adherence to report: empty, not 0% and not 100%.
    adherencePct: row.scheduledMinutes > 0 ? round((row.adherentMinutes / row.scheduledMinutes) * 100, 1) : null,
    belowTarget: row.scheduledMinutes > 0 ? round((row.adherentMinutes / row.scheduledMinutes) * 100, 1) < target : false,
  }));

  const totals = intervals.reduce(
    (acc, r) => {
      acc.scheduledMinutes += r.scheduledMinutes;
      acc.adherentMinutes += r.adherentMinutes;
      acc.absentMinutes += r.absentMinutes;
      acc.wrongActivityMinutes += r.wrongActivityMinutes;
      return acc;
    },
    { scheduledMinutes: 0, adherentMinutes: 0, absentMinutes: 0, wrongActivityMinutes: 0, extraMinutes: 0 },
  );
  totals.extraMinutes = agentRows.reduce((total, a) => total + a.extraMinutes, 0);

  const measured = intervals.filter((r) => r.scheduledMinutes > 0);
  const worst = measured.length ? measured.reduce((a, b) => (b.adherencePct < a.adherencePct ? b : a)) : null;
  const dayPct = totals.scheduledMinutes > 0 ? round((totals.adherentMinutes / totals.scheduledMinutes) * 100, 1) : null;

  return {
    intervalMin: step,
    target,
    openMin: open,
    closeMin: close,
    intervals,
    agents: agentRows,
    exceptions,
    summary: {
      intervalMin: step,
      target,
      intervals: intervals.length,
      measuredIntervals: measured.length,
      agents: agentRows.length,
      scheduledMinutes: round(totals.scheduledMinutes, 1),
      adherentMinutes: round(totals.adherentMinutes, 1),
      adherencePct: dayPct,
      absentMinutes: round(totals.absentMinutes, 1),
      wrongActivityMinutes: round(totals.wrongActivityMinutes, 1),
      extraMinutes: round(totals.extraMinutes, 1),
      scheduledHours: round(totals.scheduledMinutes / 60, 1),
      intervalsBelowTarget: measured.filter((r) => r.belowTarget).length,
      agentsBelowTarget: agentRows.filter((a) => a.belowTarget).length,
      worstInterval: worst ? { time: worst.time, adherencePct: worst.adherencePct, scheduledMinutes: worst.scheduledMinutes } : null,
    },
  };
}

// ---------------------------------------------------------------------- ASA

// Modelled ASA from the same queue maths the planner uses. Erlang C has no
// abandonment in it, so this is the wait of a queue where nobody gives up.
//
// Two different numbers come out of the same load:
//   asaAllContacts  - the average wait across every contact offered, immediate
//                     answers included at zero. This is the ASA.
//   asaAmongWaiters - the average wait across the contacts that actually waited.
// They differ by the probability of waiting, so they are never interchangeable.
export function asaFromQueue({ load, agents, ahtSec } = {}) {
  const l = Number(load);
  const n = Number(agents);
  const aht = Number(ahtSec);
  if (!Number.isFinite(l) || !Number.isFinite(n) || !Number.isFinite(aht)) {
    return { load: null, agents: null, ahtSec: null, waitProbability: null, asaAllContacts: null, asaAmongWaiters: null, occupancy: null, blocked: false };
  }
  const occupancy = n > 0 ? l / n : l > 0 ? 1 : 0;
  if (!(l > 0) || n <= 0) {
    return { load: round(l, 2), agents: n, ahtSec: aht, waitProbability: 0, asaAllContacts: 0, asaAmongWaiters: 0, occupancy: round(occupancy, 3), blocked: false };
  }
  if (n <= l) {
    // The queue never clears, so no finite average wait exists.
    return { load: round(l, 2), agents: n, ahtSec: aht, waitProbability: 1, asaAllContacts: Infinity, asaAmongWaiters: Infinity, occupancy: round(occupancy, 3), blocked: true };
  }
  const waitProbability = erlangC(l, n);
  const asaAmongWaiters = aht / (n - l);
  return {
    load: round(l, 2),
    agents: n,
    ahtSec: aht,
    waitProbability: round(waitProbability, 4),
    asaAllContacts: round(waitProbability * asaAmongWaiters, 1),
    asaAmongWaiters: round(asaAmongWaiters, 1),
    occupancy: round(occupancy, 3),
    blocked: false,
  };
}

// Measured ASA from queue records. The headline figure is the wait across all
// contacts offered, with the abandoned contacts stated next to it: an abandoned
// contact waited too, and leaving it out flatters the number.
export function asaFromMeasured({
  offered = null,
  answered = null,
  abandoned = 0,
  waitAnsweredSec = 0,
  waitAbandonedSec = null,
  answeredInTarget = null,
  targetSec = null,
} = {}) {
  const ab = toNumber(abandoned) ?? 0;
  const off = toNumber(offered);
  const ans = toNumber(answered) ?? (off != null ? off - ab : null);
  const totalOffered = off ?? (ans != null ? ans + ab : null);
  const waitAnswered = toNumber(waitAnsweredSec) ?? 0;
  const waitAbandoned = toNumber(waitAbandonedSec);
  const abandonedWaitIncluded = waitAbandoned != null;
  const inTarget = toNumber(answeredInTarget);

  const totalWait = waitAnswered + (waitAbandoned ?? 0);
  const valid = totalOffered != null && totalOffered > 0;
  return {
    offered: totalOffered,
    answered: ans,
    abandoned: ab,
    abandonmentPct: valid ? round((ab / totalOffered) * 100, 1) : null,
    waitAnsweredSec: round(waitAnswered, 0),
    waitAbandonedSec: waitAbandoned == null ? null : round(waitAbandoned, 0),
    abandonedWaitIncluded,
    asaAllContacts: valid ? round(totalWait / totalOffered, 1) : null,
    asaAnswered: ans != null && ans > 0 ? round(waitAnswered / ans, 1) : null,
    answeredInTargetPct: valid && inTarget != null ? round((inTarget / totalOffered) * 100, 1) : null,
    targetSec: toNumber(targetSec),
  };
}

// Interval records are summed, never averaged: the day figure is total wait over
// total contacts offered. Averaging the interval ASAs would weight a quiet
// interval with four contacts the same as a busy one with eighty.
export function asaFromIntervals(rows = []) {
  const sum = { offered: 0, answered: 0, abandoned: 0, waitAnsweredSec: 0, waitAbandonedSec: 0, answeredInTarget: 0 };
  let anyAbandonedWait = false;
  let anyInTarget = false;
  for (const row of rows || []) {
    const offered = toNumber(row.offered) ?? 0;
    const abandoned = toNumber(row.abandoned) ?? 0;
    sum.offered += offered;
    sum.abandoned += abandoned;
    sum.answered += toNumber(row.answered) ?? Math.max(0, offered - abandoned);
    sum.waitAnsweredSec += toNumber(row.waitAnsweredSec) ?? 0;
    if (toNumber(row.waitAbandonedSec) != null) {
      sum.waitAbandonedSec += toNumber(row.waitAbandonedSec);
      anyAbandonedWait = true;
    }
    if (toNumber(row.answeredInTarget) != null) {
      sum.answeredInTarget += toNumber(row.answeredInTarget);
      anyInTarget = true;
    }
  }
  const result = asaFromMeasured({
    offered: sum.offered,
    answered: sum.answered,
    abandoned: sum.abandoned,
    waitAnsweredSec: sum.waitAnsweredSec,
    waitAbandonedSec: anyAbandonedWait ? sum.waitAbandonedSec : null,
    answeredInTarget: anyInTarget ? sum.answeredInTarget : null,
    targetSec: rows.length ? rows[0].targetSec : null,
  });
  return { ...result, intervals: (rows || []).length };
}

// A sentence the page or the report can print, so the number never travels
// without its definition.
export function asaSentence(asa = {}) {
  if (!asa || asa.asaAllContacts == null) return "ASA: no contacts offered in the period.";
  const secs = (v) => (v == null ? "n/a" : `${Math.round(v * 10) / 10}s`);
  const offered = asa.offered == null ? "all contacts offered" : `all ${asa.offered} contacts offered`;
  const parts = [`ASA ${secs(asa.asaAllContacts)} across ${offered}`];
  if (asa.abandoned > 0) {
    parts.push(
      asa.abandonedWaitIncluded
        ? `${asa.abandoned} abandoned (${asa.abandonmentPct}%), counted at the wait they left after (${secs(asa.waitAbandonedSec)} average)`
        : `${asa.abandoned} abandoned (${asa.abandonmentPct}%), not counted in the wait because their wait was not in the data`,
    );
  } else {
    parts.push("none abandoned");
  }
  if (asa.asaAnswered != null) parts.push(`${secs(asa.asaAnswered)} among the ${asa.answered} answered`);
  return `${parts.join("; ")}.`;
}

export function adherenceSentence(summary = {}) {
  if (!summary || summary.adherencePct == null) return "Adherence: nothing scheduled in the period.";
  const parts = [
    `Adherence ${summary.adherencePct}% at ${summary.target}% target, over ${summary.agents} agents and ${summary.measuredIntervals} intervals`,
  ];
  parts.push(`${summary.intervalsBelowTarget} interval${summary.intervalsBelowTarget === 1 ? "" : "s"} below target`);
  parts.push(`${Math.round(summary.absentMinutes)} minutes of scheduled time missing`);
  if (summary.wrongActivityMinutes > 0) parts.push(`${Math.round(summary.wrongActivityMinutes)} minutes on the wrong activity`);
  if (summary.extraMinutes > 0) parts.push(`${Math.round(summary.extraMinutes)} minutes worked outside the schedule, reported apart`);
  return `${parts.join("; ")}.`;
}

// -------------------------------------------------------------- sample day

// A small, made-up day so the card has something to show before a file is
// loaded: eight agents, 09:00-17:00, staggered breaks, and four ordinary
// deviations - one late start, one long break, one early leave, one late finish.
export function sampleAdherenceDay({ intervalMin = 30, team = 8 } = {}) {
  const scheduled = [];
  const actual = [];
  const start = 540;
  const end = 1020;
  for (let i = 1; i <= team; i++) {
    const agent = `agent ${i}`;
    const breakStart = start + 240 + ((i - 1) % 4) * 30;
    const breakEnd = breakStart + 30;
    scheduled.push({ agent, startMin: start, endMin: breakStart, state: "on-phone" });
    scheduled.push({ agent, startMin: breakStart, endMin: breakEnd, state: "break" });
    scheduled.push({ agent, startMin: breakEnd, endMin: end, state: "on-phone" });

    const late = i === 1 ? 12 : i === 2 ? 30 : i === 4 ? 7 : 0;
    const longBreak = i === 3 ? 10 : 0;
    const leftEarly = i === 5 ? 60 : 0;
    const stayedLate = i === 7 ? 30 : 0;

    actual.push({ agent, startMin: start + late, endMin: breakStart, state: "on-phone" });
    actual.push({ agent, startMin: breakStart, endMin: breakEnd + longBreak, state: "break" });
    actual.push({ agent, startMin: breakEnd + longBreak, endMin: end - leftEarly, state: "on-phone" });
    if (stayedLate) actual.push({ agent, startMin: end, endMin: end + stayedLate, state: "on-phone" });
  }
  return { scheduled, actual, intervalMin };
}

// -------------------------------------------------------- reference patch

// The reference shelf lives in reference.js and is wired by the page. This patch
// carries the corrected ASA definition and the adherence entries, in the same
// shape as the shelf, so the two pages cannot disagree about what ASA means.
const AS = (() => {
  const volume = 45;
  const ahtSec = 310;
  const intervalSec = 1800;
  const agents = 11;
  const load = (volume * ahtSec) / intervalSec;
  return { volume, ahtSec, agents, load, cRaw: erlangC(load, agents), ...asaFromQueue({ load, agents, ahtSec }) };
})();

export const REFERENCE_PATCH = {
  // Replace these items in place, matched on group and term.
  replace: [
    {
      group: "queue",
      term: "ASA (average speed of answer)",
      item: {
        term: "ASA (average speed of answer)",
        plain:
          "The average wait across every contact offered to the queue, not only the ones that waited: a contact answered the moment it arrived counts as zero, and the abandoned contacts are stated next to the number because leaving them out flatters it.",
        formula: "ASA = C × AHT ÷ (agents − load), the wait across all contacts offered",
        steps: [
          `Example: ${AS.load.toFixed(2)} erlangs over ${AS.agents} agents at ${AS.ahtSec}s AHT gives C = ${AS.cRaw.toFixed(3)}, so ASA = ${AS.asaAllContacts}s across all ${AS.volume} contacts offered.`,
          `The wait among the contacts that wait is a different number: AHT ÷ (agents − load) = ${AS.asaAmongWaiters}s on the same interval. The two differ by the factor C, so here they are ${(AS.asaAmongWaiters / AS.asaAllContacts).toFixed(1)}× apart.`,
          "On measured data: ASA = (wait of the answered contacts + wait of the abandoned contacts) ÷ contacts offered, with the abandonment rate beside it. Sum waits and sum contacts across intervals; never average the interval ASAs.",
          "Erlang C has no abandonment in it, so a modelled ASA is the wait of a queue where nobody gives up. Compare it with a measured ASA only while abandonment is low.",
        ],
        where: "ASA card, beside service level and abandonment.",
      },
    },
    {
      group: "people",
      term: "Adherence and conformance",
      item: {
        term: "Adherence and conformance",
        plain:
          "Adherence is whether agents are where the schedule says, when it says. Conformance is whether the time worked matches the time scheduled. The two are measured apart: work done off-roster is conformance, and it never makes adherence look better.",
        formula: "adherence = minutes in adherence ÷ minutes scheduled",
        steps: [
          "Adherence is measured after the fact against the roster, at interval level - see Adherence at interval level.",
          "Conformance compares the hours worked with the hours scheduled, so overtime and undertime show up there, not here.",
          "The plan is only as good as the adherence to it: 5 points of missed adherence eats most of a 5% coverage cushion.",
        ],
        where: "Adherence card, and the report headline.",
      },
    },
    {
      group: "copc",
      term: "Adherence (COPC)",
      item: {
        term: "Adherence (COPC)",
        plain:
          "Whether agents follow the schedule they were given. The standard allows more than one way to define it and asks for the definition to be stated; it asks for adherence to be managed at interval level.",
        formula: "see Adherence at interval level above",
        steps: [
          "The standard's own worked example: 15 minutes scheduled, 5 minutes late, 5 minutes of extra break, gives (15 − 5 − 5) ÷ 15 = 33%.",
          "The benchmarking survey behind this page reports interval-level measurement at 64% of voice operations and 47% of chat operations, so the interval view earns its keep most on voice.",
          "A plan with no adherence measurement is an intention, not a plan.",
        ],
        where: "Adherence card.",
      },
    },
    {
      group: "queue",
      term: "Abandonment and patience",
      item: {
        term: "Abandonment and patience",
        plain:
          "Real queues lose contacts who hang up. The planner does not simulate abandonment: it staffs to a service-level target, which is the standard planning assumption. Measured data does have abandonment in it, and the ASA card reports it rather than leaving it out.",
        formula: "abandonment % = contacts abandoned ÷ contacts offered",
        steps: [
          "The modelled service level and ASA assume nobody gives up. Read them as the plan's intent, not as a measured result.",
          "On measured data, abandonment is stated beside ASA and beside the share answered in target, so the queue's real behaviour is visible.",
          "A rising abandonment rate with a healthy modelled service level means the forecast or the schedule has drifted, not that the queue is fine.",
        ],
        where: "ASA card, and the report assumptions.",
      },
    },
  ],
  // Add these items; `after` names the item they read best below.
  add: [
    {
      group: "people",
      after: "Adherence and conformance",
      item: {
        term: "Adherence at interval level",
        plain:
          "Whether each agent was doing what the schedule said, interval by interval: the minutes spent on the scheduled activity divided by the minutes scheduled for it.",
        formula: "adherence % = minutes in adherence ÷ minutes scheduled, per interval and summed over the day",
        steps: [
          "Worked example: an agent scheduled for 15 minutes who starts 5 minutes late and takes 5 extra minutes of break is in adherence for 15 − 5 − 5 = 5 minutes, so 5 ÷ 15 = 33%.",
          "Every scheduled minute is in the denominator, including the minutes an absent agent never worked. Only minutes spent exactly as scheduled are in the numerator.",
          "Minutes worked outside the schedule are reported separately as extra time. Counting them in the numerator is how a report reaches 100% adherence while the queue starves.",
          "An interval where nobody was scheduled has no adherence: it is left empty, not scored 0% and not scored 100%.",
          "The day figure is minutes in adherence ÷ minutes scheduled across all agents, so a long shift weighs more than a short one. The interval rows are the ones a real-time team acts on.",
        ],
        where: "Adherence card: interval rows, agent rows, and the day figure.",
      },
    },
    {
      group: "copc",
      after: "Average Handle Time (COPC)",
      item: {
        term: "ASA (COPC)",
        plain:
          "The average time all customers wait in queue before being answered, with the treatment of abandoned contacts stated in the same report.",
        formula: "ASA = total wait ÷ contacts offered, abandoned contacts stated",
        steps: [
          "The definition is over all customers who arrived, so an abandoned contact is not dropped from the average: its wait is either counted at the time it left or the report says it was left out.",
          "Report the abandonment rate beside it, and the share answered inside the target. An ASA without those two hides how the number was made.",
          "A day can meet its service level and still have a poor ASA, when the contacts that waited waited a long time.",
        ],
        where: "ASA card.",
      },
    },
  ],
};
