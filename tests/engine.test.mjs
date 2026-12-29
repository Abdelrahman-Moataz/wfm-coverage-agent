import assert from "node:assert/strict";
import {
  normalizeForecast,
  computeRequirements,
  applyShrinkage,
  buildPlan,
  evaluatePlan,
  composeReport,
  intervalDetail,
  intervalView,
  sampleForecast,
  DEFAULT_PARAMS,
  parseTime,
  fmtTime,
} from "../js/engine.js";
import { erlangC, erlangB, serviceLevel, requiredAgents } from "../js/erlang.js";

// 1. Erlang C against the textbook case: A = 1.5 erlangs, 3 agents -> C = 0.2368
assert.ok(Math.abs(erlangB(1.5, 3) - 0.13433) < 1e-4, `Erlang B got ${erlangB(1.5, 3)}`);
assert.ok(Math.abs(erlangC(1.5, 3) - 0.23683) < 1e-4, `Erlang C got ${erlangC(1.5, 3)}`);
// 3 agents, AHT 180s, 20s target -> ~79.9% service level
const sl = serviceLevel(1.5, 3, 180, 20);
assert.ok(Math.abs(sl - 0.7995) < 1e-3, `service level got ${sl}`);
// 4 agents is comfortably above 80%
assert.ok(serviceLevel(1.5, 4, 180, 20) > 0.93, `SL at 4 agents ${serviceLevel(1.5, 4, 180, 20)}`);

// 2. requiredAgents respects both the SL target and the occupancy cap.
const r = requiredAgents({ load: 1.5, ahtSec: 180, targetSec: 20, targetSL: 0.8, maxOccupancy: 0.85 });
// 3 agents gives 79.95% SL, just under the 80% target, so 4 is correct.
assert.equal(r.agents, 4, `agents ${r.agents}`);
assert.ok(r.occupancy <= 0.85 + 1e-9);
const occBound = requiredAgents({ load: 10, ahtSec: 180, targetSec: 60, targetSL: 0.5, maxOccupancy: 0.85 });
assert.ok(occBound.occupancy <= 0.85 + 1e-9, `occupancy cap breached: ${occBound.occupancy}`);

// 3. Full pipeline on the sample day.
const raw = sampleForecast(30);
const forecast = normalizeForecast(raw);
assert.equal(forecast.intervals.length, 28);
assert.equal(forecast.summary.openClose, "08:00-22:00");
assert.ok(forecast.summary.workloadHours > 300 && forecast.summary.workloadHours < 450, `workload ${forecast.summary.workloadHours}`);

const params = { ...DEFAULT_PARAMS };
const req = computeRequirements(forecast, params);
assert.ok(req.summary.peakRequired > 20, `peak ${req.summary.peakRequired}`);
// Requirement must rise with volume: the peak interval needs more than the first.
assert.ok(req.perInterval[0].required < req.summary.peakRequired);

const staffing = applyShrinkage(req, 30);
const grossPeak = Math.max(...staffing.perInterval.map((i) => i.grossRequired));
assert.ok(grossPeak > req.summary.peakRequired, "shrinkage must raise headcount");
// gross = ceil(required / 0.7) for every interval
for (const i of staffing.perInterval) {
  assert.equal(i.grossRequired, Math.ceil(i.required / 0.7), `interval ${i.startMin}`);
}

const plan = buildPlan(staffing, forecast, params);
assert.ok(plan.shifts.length > 0, "plan must contain shifts");
const ev = evaluatePlan(plan, staffing, forecast, params);
assert.ok(ev.metrics.coveragePct >= 90, `coverage ${ev.metrics.coveragePct}%`);
assert.ok(ev.metrics.estDaySL > 0.6, `day SL ${ev.metrics.estDaySL}`);
assert.ok(ev.metrics.overstaffHours < ev.metrics.scheduledHours, "sanity: overstaff below total hours");

// Every interval's staffed count equals the sum of the shifts covering it.
const step = forecast.intervalMin;
for (let i = 0; i < forecast.intervals.length; i++) {
  const a = forecast.openMin + i * step;
  const b = a + step;
  let sum = 0;
  for (const s of plan.shifts) {
    let working = Math.max(0, Math.min(b, s.endMin) - Math.max(a, s.startMin));
    for (const br of s.breaks) {
      working -= Math.max(0, Math.min(b, br.start + br.durMin) - Math.max(a, br.start));
    }
    sum += Math.max(0, working) / step;
  }
  assert.ok(Math.abs(sum - plan.coverage[i]) < 1e-6, `coverage mismatch at ${fmtTime(a)}: ${sum} vs ${plan.coverage[i]}`);
}

// 4. Breaks sit inside their shift and inside the day.
for (const s of plan.shifts) {
  for (const br of s.breaks) {
    assert.ok(br.start >= s.startMin && br.start + br.durMin <= s.endMin, `break outside shift ${s.startMin}`);
  }
}

// 5. Report and detail render.
const report = composeReport({ forecast, params, staffing, plan, evaluation: ev });
assert.ok(report.includes("## Shift plan"));
assert.ok(report.includes("Coverage plan"));
const detail = intervalDetail(ev, forecast, "11:30");
assert.ok(detail && detail.time === "11:30-12:00", "interval detail");

// 6. Shrinkage 0 means no uplift; shrinkage 50 doubles headcount.
const s0 = applyShrinkage(req, 0);
assert.deepEqual(
  s0.perInterval.map((i) => i.grossRequired),
  req.perInterval.map((i) => i.required),
);
const s50 = applyShrinkage(req, 50);
for (const i of s50.perInterval) assert.equal(i.grossRequired, Math.ceil(i.required / 0.5));

// 7. Time helpers.
assert.equal(parseTime("08:30"), 510);
assert.equal(fmtTime(510), "08:30");
assert.equal(parseTime("nope"), null);

console.log("engine tests passed");
console.log(
  JSON.stringify(
    {
      peakRequired: req.summary.peakRequired,
      peakTime: req.summary.peakTime,
      grossPeak,
      shifts: ev.metrics.shiftCount,
      scheduledHours: ev.metrics.scheduledHours,
      coveragePct: ev.metrics.coveragePct,
      estDaySL: ev.metrics.estDaySL,
      overstaffHours: ev.metrics.overstaffHours,
      understaffHours: ev.metrics.understaffHours,
    },
    null,
    2,
  ),
);
console.log(plan.lines.map((l) => `${l.label} x${l.count}`).join("\n"));

// 8. Absence is its own input, on top of planned shrinkage.
{
  const withAbs = applyShrinkage(req, 30, 5);
  for (const i of withAbs.perInterval) {
    assert.equal(i.commitment, Math.ceil(i.required / 0.7 / 0.95), `commitment at ${i.startMin}`);
    assert.ok(i.commitment >= i.afterShrink);
    assert.ok(i.absenceAgents >= 0 && i.shrinkageAgents >= 0);
  }
  assert.equal(withAbs.absencePct, 5);
  assert.ok(withAbs.summary.absenceHours > 0);
  assert.ok(withAbs.summary.grossHours > applyShrinkage(req, 30, 0).summary.grossHours);

  const planAbs = buildPlan(withAbs, forecast, params);
  const evAbs = evaluatePlan(planAbs, withAbs, forecast, params);
  const view = intervalView(withAbs, evAbs, forecast);
  assert.equal(view.rows.length, forecast.intervals.length);
  for (const r of view.rows) {
    assert.equal(r.variance, Math.round((r.heads - r.commitment) * 100) / 100, `variance at ${r.time}`);
    assert.equal(r.status, r.variance >= 0 ? "over" : "under");
  }
  const under = view.rows.filter((r) => r.variance < 0).length;
  assert.equal(view.summary.underIntervals, under);
  assert.equal(view.summary.overIntervals, view.rows.length - under);
  assert.ok(view.summary.commitmentHours > 0 && view.summary.headsHours > 0);
}
