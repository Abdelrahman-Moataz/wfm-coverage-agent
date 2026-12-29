// The gap-filling logic: classes, overtime or a pattern change, with the numbers.
import assert from "node:assert/strict";
import { normalizeForecast, computeRequirements, applyShrinkage, buildPlan, evaluatePlan, shortfallPlan, sampleForecast, DEFAULT_PARAMS } from "../js/engine.js";

const params = { ...DEFAULT_PARAMS };
const forecast = normalizeForecast(sampleForecast(30));
const req = computeRequirements(forecast, params);
const st = applyShrinkage(req, params.shrinkagePct, params.absencePct);

function planWith(shrink) {
  const staffing = applyShrinkage(req, shrink, params.absencePct);
  const plan = buildPlan(staffing, forecast, params);
  return evaluatePlan(plan, staffing, forecast, params);
}

// A structural gap: short in most intervals, the day is short overall.
const wide = {
  perInterval: st.perInterval.map((i) => ({ ...i, delta: -6 })),
  metrics: { overstaffHours: 4, understaffHours: 240 },
};

// 1. A plan that is short everywhere recommends classes and ramps to full.
const fill = shortfallPlan(wide, forecast, params, { classSize: 12, classEveryWeeks: 2 });
assert.ok(fill.gap.shortIntervals > 0, "the synthetic plan should be short somewhere");
assert.equal(fill.recommendation.choice, "classes");
assert.ok(fill.classes.classCount >= 1);
assert.equal(fill.classes.hires, fill.classes.classCount * 12);
assert.equal(fill.classes.schedule[0].startingClasses.length, 1, "first class starts in week 1");
assert.equal(fill.classes.schedule[0].productiveHeads, 0, "a class produces nothing in week 1");
const last = fill.classes.schedule[fill.classes.schedule.length - 1];
assert.equal(last.gapClosedPct, 100, "by the last week the gap is closed");
assert.ok(fill.classes.fullyProductiveWeek >= fill.classes.weeksToProductive);
assert.equal(fill.options.length, 3);
assert.equal(fill.options.filter((o) => o.verdict === "recommended").length, 1);

// 1b. On a real evaluated plan it returns a complete shape.
const real = planWith(30);
const realFill = shortfallPlan(real, forecast, params, {});
assert.ok(realFill.gap && realFill.classes && realFill.overtime && realFill.pattern);
assert.ok(["classes", "overtime", "pattern", "none"].includes(realFill.recommendation.choice));

// 2. A shortfall of one or two heads is an overtime answer, not a class.
const light = { ...wide, perInterval: wide.perInterval.map((i) => ({ ...i, delta: i.delta < -0.34 ? -1.2 : Math.max(i.delta, 0) })) };
light.metrics = { ...wide.metrics, overstaffHours: 40, understaffHours: 6 };
const small = shortfallPlan(light, forecast, params, {});
assert.equal(small.gap.worstHeads, 1.2);
assert.equal(small.recommendation.choice, "overtime");
assert.match(small.recommendation.reason, /overtime/i);

// 3. A day that is long overall but short in a couple of blocks is a shape problem.
const shaped = {
  perInterval: wide.perInterval.map((i, idx) => ({ ...i, delta: idx >= 6 && idx <= 8 ? -4 : 3 })),
  metrics: { overstaffHours: 120, understaffHours: 18 },
};
const shape = shortfallPlan(shaped, forecast, params, {});
assert.equal(shape.pattern.blockCount, 1, "one block of short intervals");
assert.equal(shape.recommendation.choice, "pattern");
assert.match(shape.recommendation.reason, /shape problem/i);

// 4. Nothing short -> nothing to fill.
const covered = { perInterval: wide.perInterval.map((i) => ({ ...i, delta: 2 })), metrics: { overstaffHours: 90, understaffHours: 0 } };
const none = shortfallPlan(covered, forecast, params, {});
assert.equal(none.recommendation.choice, "none");
assert.equal(none.classes.classCount, 0);
assert.equal(none.classes.schedule.length, 0);

// 5. The report carries the recommendation when there is a gap.
import { composeReport } from "../js/engine.js";
const report = composeReport({ forecast, params, staffing: st, plan: buildPlan(st, forecast, params), evaluation: { perInterval: wide.perInterval, metrics: { ...wide.metrics, underIntervals: [], overIntervals: [] } } });
assert.match(report, /Filling the gap/);
assert.match(report, /Training classes|Overtime|A different pattern/);
console.log("shortfall.test.mjs ok");
