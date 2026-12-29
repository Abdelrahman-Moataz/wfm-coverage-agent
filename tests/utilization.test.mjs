// Utilization as COPC defines it: its own metric, its own denominator, and
// never the same number as occupancy.
import assert from "node:assert/strict";
import {
  COPC_UTILIZATION_BENCHMARK,
  copcUtilization,
  planUtilization,
  utilizationKpi,
  utilizationCardHtml,
  describeUtilization,
  UTILIZATION_REFERENCE_GROUP,
} from "../js/utilization.js";
import {
  sampleForecast,
  normalizeForecast,
  computeRequirements,
  applyShrinkage,
  buildPlan,
  evaluatePlan,
  DEFAULT_PARAMS,
} from "../js/engine.js";

// --- the formula, on round numbers
assert.equal(COPC_UTILIZATION_BENCHMARK, 0.86, "benchmark is 86%");

const atBenchmark = copcUtilization({ productiveHours: 62, availableHours: 24, paidHoursOnsite: 100 });
assert.equal(atBenchmark.utilizationPct, 86, `utilization ${atBenchmark.utilizationPct}`);
assert.equal(atBenchmark.gapPoints, 0);
assert.equal(atBenchmark.status, "meets");
assert.equal(atBenchmark.cls, "good");
assert.equal(atBenchmark.meetsBenchmark, true);
assert.equal(atBenchmark.onPhoneHours, 86);
assert.equal(atBenchmark.nonProductiveHours, 14);
assert.equal(atBenchmark.nonProductiveSharePct, 14);

// Occupancy on the same buckets divides by 86, not 100, so it is a different number.
assert.equal(atBenchmark.occupancyPct, 72.1, `occupancy ${atBenchmark.occupancyPct}`);
assert.equal(atBenchmark.spreadPoints, -13.9, `spread ${atBenchmark.spreadPoints}`);

// The two are not ordered: idle time lifts utilization and drops occupancy.
const idle = copcUtilization({ productiveHours: 50, availableHours: 40, paidHoursOnsite: 100 });
assert.equal(idle.utilizationPct, 90);
assert.equal(idle.occupancyPct, 55.6);
assert.ok(idle.utilizationPct > idle.occupancyPct, "idle time: utilization above occupancy");

// A tight queue is the other way round.
const tight = copcUtilization({ productiveHours: 62, availableHours: 6, paidHoursOnsite: 100 });
assert.equal(tight.utilizationPct, 68);
assert.equal(tight.occupancyPct, 91.2);
assert.ok(tight.occupancyPct > tight.utilizationPct, "busy queue: occupancy above utilization");

// --- status bands
const near = copcUtilization({ productiveHours: 50, availableHours: 34, paidHoursOnsite: 100 });
assert.equal(near.utilizationPct, 84);
assert.equal(near.status, "near");
assert.equal(near.cls, "warn");
assert.equal(near.gapPoints, -2);

const below = copcUtilization({ productiveHours: 50, availableHours: 20, paidHoursOnsite: 100 });
assert.equal(below.utilizationPct, 70);
assert.equal(below.status, "below");
assert.equal(below.cls, "bad");
assert.equal(below.gapPoints, -16);
assert.equal(below.meetsBenchmark, false);

const above = copcUtilization({ productiveHours: 70, availableHours: 20, paidHoursOnsite: 100 });
assert.equal(above.utilizationPct, 90);
assert.equal(above.status, "meets");
assert.equal(above.gapPoints, 4);

// --- no paid hours: nothing to divide by, and it says so
const empty = copcUtilization({ productiveHours: 10, availableHours: 5, paidHoursOnsite: 0 });
assert.equal(empty.utilization, null);
assert.equal(empty.utilizationPct, null);
assert.equal(empty.status, "unknown");
assert.equal(empty.meetsBenchmark, null);
assert.equal(empty.gapPoints, null);
assert.ok(empty.notes.some((n) => /paid hours onsite/i.test(n)), "explains the missing denominator");

// --- logged-in time above paid time is a data error, flagged not hidden
const inconsistent = copcUtilization({ productiveHours: 80, availableHours: 30, paidHoursOnsite: 100 });
assert.equal(inconsistent.utilizationPct, 110);
assert.ok(inconsistent.notes.some((n) => /above paid hours onsite/i.test(n)), "flags the impossible denominator");

// --- nothing on the phone at all
const noneOnPhone = copcUtilization({ productiveHours: 0, availableHours: 0, paidHoursOnsite: 100 });
assert.equal(noneOnPhone.utilizationPct, 0);
assert.equal(noneOnPhone.occupancy, null, "no on-phone time means no occupancy");

// --- the same metric on a built plan
const forecast = normalizeForecast(sampleForecast(30));
const requirements = computeRequirements(forecast, { ...DEFAULT_PARAMS });
const staffing = applyShrinkage(requirements, DEFAULT_PARAMS.shrinkagePct, DEFAULT_PARAMS.absencePct);
const plan = buildPlan(staffing, forecast, { ...DEFAULT_PARAMS });
const evaluation = evaluatePlan(plan, staffing, forecast, { ...DEFAULT_PARAMS });
const params = { ...DEFAULT_PARAMS };
const model = planUtilization(evaluation, { plan, params });

assert.equal(model.source, "plan");
assert.equal(model.intervals, evaluation.perInterval.length);
assert.equal(model.paidHoursOnsite, evaluation.metrics.scheduledHours, "paid hours come from the plan");
assert.ok(model.paidHoursOnsite > 0, `paid hours ${model.paidHoursOnsite}`);
assert.ok(model.utilizationPct > 0 && model.utilizationPct <= 100, `utilization ${model.utilizationPct}`);

// Paid breaks come off the on-phone hour, and the shift records supply them.
assert.ok(model.paidBreakHours > 0, `break hours ${model.paidBreakHours}`);
assert.equal(model.offPhoneSharePct, 10, "meetings 5 + training 3 + coaching 2");

// The three buckets add up to the paid hours.
const bucketSum = model.productiveHours + model.availableHours + model.nonProductiveHours;
assert.ok(Math.abs(bucketSum - model.paidHoursOnsite) < 0.02, `buckets ${bucketSum} vs paid ${model.paidHoursOnsite}`);

// On-phone time is paid time less what is not on the phone.
const expectedLoggedIn = model.paidHoursOnsite - model.paidBreakHours - model.otherOffPhoneHours;
assert.ok(Math.abs(model.loggedInHours - expectedLoggedIn) < 0.02, `logged in ${model.loggedInHours}`);

// Productive time is the workload the plan covers, so it can never exceed it.
const workload = forecast.summary.workloadHours;
assert.ok(model.productiveHours <= workload + 0.02, `productive ${model.productiveHours} vs workload ${workload}`);

// This sample plan is far over its requirement, so occupancy shows the idle time.
assert.ok(model.occupancyPct < model.utilizationPct, `occupancy ${model.occupancyPct} vs utilization ${model.utilizationPct}`);
assert.ok(model.notes.some((n) => /idle agents/i.test(n)), "warns that utilization alone can look healthy");
assert.ok(model.notes.some((n) => /scheduled paid hours/i.test(n)), "says the figure is a planning one");
assert.ok(["meets", "near", "below"].includes(model.status), `status ${model.status}`);

// Without shift records the break time cannot come out, and the model says so.
const noShifts = planUtilization(evaluation, { params });
assert.ok(noShifts.utilizationPct >= model.utilizationPct, "no break data, higher utilization");
assert.ok(noShifts.notes.some((n) => /break time/i.test(n)), "flags the missing breaks");

// Without the shrinkage parts, only the breaks come out.
const noParts = planUtilization(evaluation, { plan });
assert.ok(noParts.utilizationPct > model.utilizationPct, "no meeting share, higher utilization");
assert.equal(noParts.otherOffPhoneHours, 0);

// Measured system data goes through the metric directly, not the plan.
const measured = copcUtilization({ productiveHours: 520, availableHours: 88, paidHoursOnsite: 700 });
assert.equal(measured.utilizationPct, 86.9, `measured ${measured.utilizationPct}`);
assert.equal(measured.occupancyPct, 85.5);
assert.equal(measured.status, "meets");

// --- display pieces
const kpi = utilizationKpi(model);
assert.equal(kpi.label, "Utilization");
assert.match(kpi.value, /^\d+\.\d%$/);
assert.match(kpi.sub, /86%/);
assert.ok(["good", "warn", "bad"].includes(kpi.cls), `kpi cls ${kpi.cls}`);

const card = utilizationCardHtml(model);
assert.ok(card.includes('id="utilization-card"'));
assert.ok(card.includes("Utilization"));
assert.ok(card.includes("Productive time"));
assert.ok(card.includes("Available time"));
assert.ok(card.includes("Not on the phone"));
assert.ok(card.includes("COPC"));
assert.equal(utilizationCardHtml(null), "");

const line = describeUtilization(model);
assert.match(line, /Utilization is \d+\.\d%/);
assert.match(line, /COPC's 86% benchmark/);
assert.match(line, /Occupancy/);
assert.match(describeUtilization(null), /paid hours onsite/);

// --- reference entry
const items = UTILIZATION_REFERENCE_GROUP.items;
assert.equal(items.length, 2);
const utilItem = items.find((i) => i.term === "Utilization (COPC)");
assert.ok(utilItem, "utilization term present");
assert.equal(utilItem.formula, "utilization = (productive time + available time) ÷ paid hours onsite");
assert.ok(utilItem.plain.length > 20);
assert.ok(utilItem.steps.length >= 3);
assert.ok(utilItem.steps.join(" ").includes("86%"));
assert.ok(utilItem.source.url.includes("copc.com"));
const vsItem = items.find((i) => i.term === "Utilization vs occupancy");
assert.ok(vsItem, "the comparison entry present");
assert.equal(vsItem.formula, "occupancy = handle time ÷ (handle time + available time)");
assert.ok(vsItem.steps.join(" ").includes("85% occupancy cap"), "the cap is named as a design choice");

console.log("utilization.test.mjs ok");
