// Capacity plan and the evening-pattern switch.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import { requireFixture } from "./fixtures.mjs";

const require = createRequire(import.meta.url);
globalThis.XLSX = require("../vendor/xlsx.full.min.js");
const { parseWorkbook, capacityPlan } = await import("../js/files.js");
const { normalizeForecast, computeRequirements, applyShrinkage, buildPlan, evaluatePlan, sampleForecast, DEFAULT_PARAMS, fmtTime } = await import("../js/engine.js");

// ---------------------------------------------------------------- capacity plan
const wb = parseWorkbook(requireFixture("weekly-capacity.xlsx"), "weekly-capacity.xlsx");
const sheet = wb.sheets[0];
const noAbsence = capacityPlan(sheet, { shrinkagePct: 30, absencePct: 0 });
const withAbsence = capacityPlan(sheet, { shrinkagePct: 30, absencePct: 5 });

assert.equal(noAbsence.summary.hoursPerFte, 8.5, "one FTE base: a 9-hour shift pays 8.5 hours");
assert.equal(withAbsence.summary.absencePct, 5, "absence is reported, not silently dropped");
assert.ok(
  withAbsence.summary.totalPaidHours > noAbsence.summary.totalPaidHours,
  "absence raises the paid hours needed",
);
const ratio = withAbsence.summary.totalPaidHours / noAbsence.summary.totalPaidHours;
assert.ok(Math.abs(ratio - 1 / 0.95) < 0.01, `absence should scale paid hours by 1/(1-5%), got ${ratio.toFixed(3)}`);
assert.ok(withAbsence.summary.peakFte > noAbsence.summary.peakFte, "and the FTE with it");

// ---------------------------------------------------------------- evening patterns
const forecast = normalizeForecast(sampleForecast(30));
const build = (extra) => {
  const params = { ...DEFAULT_PARAMS, ...extra };
  const staffing = applyShrinkage(computeRequirements(forecast, params), params.shrinkagePct, params.absencePct);
  const plan = buildPlan(staffing, forecast, params);
  return { params, staffing, plan, evaluation: evaluatePlan(plan, staffing, forecast, params) };
};

const day = build({});
const evening = build({ eveningPatterns: true });

// Off by default.
assert.equal(day.params.eveningPatterns, undefined, "evening patterns are not on unless asked for");
assert.ok(day.plan.shifts.every((s) => s.endMin - s.startMin >= 480), "default set has no short evening shift");

// On, it may use a 6-hour shift and it costs less.
const short = evening.plan.shifts.filter((s) => s.endMin - s.startMin === 360);
assert.ok(short.length > 0, "the evening pattern is available when switched on");
assert.ok(short.every((s) => s.startMin >= 900), "the short shift starts in the evening (15:00 or later)");
assert.ok(
  evening.evaluation.metrics.scheduledHours < day.evaluation.metrics.scheduledHours,
  `evening patterns should cut paid hours: ${evening.evaluation.metrics.scheduledHours} vs ${day.evaluation.metrics.scheduledHours}`,
);
assert.equal(evening.evaluation.metrics.coveragePct, 100, "and coverage still holds");
const last = (ev) => ev.evaluation.perInterval[ev.evaluation.perInterval.length - 1];
assert.ok(
  last(evening).staffed - last(evening).grossRequired <= last(day).staffed - last(day).grossRequired,
  "the closing interval is no worse with the evening pattern",
);

console.log(
  "capacity.test.mjs ok",
  `(paid ${day.evaluation.metrics.scheduledHours}h -> ${evening.evaluation.metrics.scheduledHours}h with evening patterns)`,
);
