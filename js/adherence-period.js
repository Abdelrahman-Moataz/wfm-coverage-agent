// Adherence over a period: a day, a week, a month.
//
// The rule that makes this different from a dashboard that averages the daily
// percentages: adherence for a period is minutes in adherence divided by minutes
// scheduled, summed across every day in it. A four-hour day and a nine-hour day
// do not weigh the same, because a day where an agent was scheduled for one
// interval cannot drag the period the way a full day can.
//
// Everything else the day view guarantees still holds here:
//   - a day with nothing scheduled has no adherence: null, shown as "-", never
//     0% and never 100%
//   - absent minutes and wrong-activity minutes stay separate
//   - work outside the schedule is extra time and never enters the numerator
//
// Pure functions over the spans measureAdherence() already takes.

import { measureAdherence, sampleAdherenceDay, ADHERENCE_TARGET } from "./adherence-asa.js";

const round = (v, d = 1) => {
  const f = 10 ** d;
  return Math.round(v * f) / f;
};

// A period is a length in days. The day view is the same code with one day in it.
export const PERIODS = { day: 1, week: 7, month: 30 };

export const periodDays = (period) => PERIODS[period] || 1;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const dayLabel = (date) => `${WEEKDAYS[date.getUTCDay()]} ${String(date.getUTCDate()).padStart(2, "0")}`;

// ---------------------------------------------------------------- measuring

// Measure a list of days. Each day is { label, date, scheduled, actual } in the
// span shape measureAdherence() takes. Returns the per-day rows and the period
// totals, with the totals summed by minutes - never an average of percentages.
export function measurePeriod(days = [], { intervalMin = 30, target = ADHERENCE_TARGET, period = "day" } = {}) {
  const rows = (days || []).map((d) => {
    const measured = measureAdherence({
      scheduled: d.scheduled || [],
      actual: d.actual || [],
      intervalMin,
      target,
    });
    const s = measured.summary;
    return {
      label: d.label,
      date: d.date || null,
      // A day with nothing scheduled keeps a null percentage all the way through.
      scheduledMinutes: s.scheduledMinutes,
      adherentMinutes: s.adherentMinutes,
      adherencePct: s.adherencePct,
      absentMinutes: s.absentMinutes,
      wrongActivityMinutes: s.wrongActivityMinutes,
      extraMinutes: s.extraMinutes,
      agents: s.agents,
      intervals: s.intervals,
      measured: s.scheduledMinutes > 0,
      belowTarget: s.adherencePct != null && s.adherencePct < target,
    };
  });

  const sum = (key) => rows.reduce((total, r) => total + (Number(r[key]) || 0), 0);
  const scheduledMinutes = sum("scheduledMinutes");
  const adherentMinutes = sum("adherentMinutes");
  const measuredDays = rows.filter((r) => r.measured);

  return {
    period,
    intervalMin,
    target,
    days: rows,
    totals: {
      days: rows.length,
      measuredDays: measuredDays.length,
      scheduledMinutes: round(scheduledMinutes, 1),
      adherentMinutes: round(adherentMinutes, 1),
      // The period figure: summed minutes, not the mean of the daily figures.
      adherencePct: scheduledMinutes > 0 ? round((adherentMinutes / scheduledMinutes) * 100, 1) : null,
      absentMinutes: round(sum("absentMinutes"), 1),
      wrongActivityMinutes: round(sum("wrongActivityMinutes"), 1),
      extraMinutes: round(sum("extraMinutes"), 1),
      scheduledHours: round(scheduledMinutes / 60, 1),
      daysBelowTarget: measuredDays.filter((r) => r.belowTarget).length,
      // Kept so a report can say what the average would have claimed, and why it
      // is not the number used.
      meanOfDailyPct: measuredDays.length
        ? round(measuredDays.reduce((t, r) => t + r.adherencePct, 0) / measuredDays.length, 1)
        : null,
      worstDay: measuredDays.length
        ? measuredDays.reduce((a, b) => (b.adherencePct < a.adherencePct ? b : a)).label
        : null,
    },
  };
}

// The plain headline for a period: one number, the target beside it, and the
// days that missed. Nothing else - the table underneath carries the rest.
export function periodHeadline(result) {
  const t = result && result.totals;
  if (!t) return null;
  const unit = result.period === "month" ? "month" : result.period === "week" ? "week" : "day";
  if (t.adherencePct == null) return `Nothing scheduled for the ${unit}.`;
  const under =
    t.daysBelowTarget === 0
      ? "no day under"
      : `${t.daysBelowTarget} day${t.daysBelowTarget === 1 ? "" : "s"} under${t.worstDay ? `, worst ${t.worstDay}` : ""}`;
  return `${t.adherencePct}% for the ${unit} at ${result.target}% target, ${under}.`;
}

// One sentence for the chat and the report. Summed by minutes, and it says so.
export function periodSentence(result) {
  const t = result?.totals;
  if (!t || t.adherencePct == null) return "Adherence: nothing scheduled in the period.";
  const bits = [
    `Adherence ${t.adherencePct}% at ${result.target}% target over ${t.measuredDays} day${t.measuredDays === 1 ? "" : "s"} ` +
      `(${t.scheduledHours}h scheduled, summed by minutes, not an average of daily figures)`,
  ];
  bits.push(`${t.daysBelowTarget} day${t.daysBelowTarget === 1 ? "" : "s"} below target`);
  bits.push(`${Math.round(t.absentMinutes)} minutes of scheduled time missing`);
  if (t.wrongActivityMinutes > 0) bits.push(`${Math.round(t.wrongActivityMinutes)} minutes on the wrong activity`);
  if (t.extraMinutes > 0) bits.push(`${Math.round(t.extraMinutes)} minutes worked outside the schedule, reported apart`);
  return `${bits.join("; ")}.`;
}

// ------------------------------------------------------------- sample period

// A made-up period so the card has something to show before a file is loaded.
// Deterministic: the same day index always produces the same deviations, so the
// picture does not move between renders. Eight agents, 09:00-17:00, with one
// ordinary problem on most days and one day where nobody was scheduled at all.
const SAMPLE_ANCHOR = "2026-12-01";

function perturb(day, index) {
  const scheduled = day.scheduled.map((s) => ({ ...s }));
  let actual = day.actual.map((a) => ({ ...a }));

  // Every seventh day in the sample has no roster at all: a closed day.
  if (index % 7 === 6) return { scheduled: [], actual: [] };

  // An agent absent for the whole day.
  // One day with two agents away: a day that lands under the 85% target, so the
  // period view has a day to point at.
  if (index % 7 === 2) actual = actual.filter((a) => a.agent !== "agent 2" && a.agent !== "agent 5");
  if (index % 7 === 4) actual = actual.filter((a) => a.agent !== "agent 5");

  // A long break, a late start and a wrong activity on the agents that are there.
  actual = actual.map((a) => {
    if (a.agent === "agent 3" && index % 5 === 1) return { ...a, endMin: a.endMin + 20 };
    if (a.agent === "agent 6" && index % 4 === 3) return { ...a, startMin: a.startMin + 25 };
    return a;
  });

  // A half-hour in a meeting that the roster had them on the phone for: a wrong
  // activity, not an absence, so the report can say why the gap exists.
  if (index % 6 === 3) {
    const out = [];
    let done = false;
    for (const a of actual) {
      if (!done && a.agent === "agent 4" && a.state === "on-phone" && a.endMin - a.startMin >= 60) {
        out.push({ ...a, endMin: a.startMin + 30, state: "meeting" });
        out.push({ ...a, startMin: a.startMin + 30 });
        done = true;
      } else out.push(a);
    }
    actual = out;
  }

  // Work outside the schedule: an agent stays on after the day ends.
  if (index % 3 === 0) actual.push({ agent: "agent 7", startMin: 1020, endMin: 1050, state: "on-phone" });

  return { scheduled, actual };
}

export function sampleAdherencePeriod({ days = 7, intervalMin = 30, team = 8, anchor = SAMPLE_ANCHOR } = {}) {
  const start = new Date(`${anchor}T00:00:00Z`);
  const out = [];
  for (let i = 0; i < days; i++) {
    const date = new Date(start.getTime() + i * 86400000);
    const base = sampleAdherenceDay({ intervalMin, team });
    const { scheduled, actual } = perturb(base, i);
    out.push({ label: dayLabel(date), date: date.toISOString().slice(0, 10), scheduled, actual });
  }
  return out;
}
