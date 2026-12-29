// The action-plan variance grid: 24 hours down, days across, variance against the
// commitment grossed up by the shrinkage factor.
import assert from "node:assert/strict";
import { normalizeForecast, computeRequirements, applyShrinkage, buildPlan, evaluatePlan, sampleForecast, DEFAULT_PARAMS, varianceGrid } from "../js/engine.js";

const params = { ...DEFAULT_PARAMS };
const forecast = normalizeForecast(sampleForecast(30));
const staffing = applyShrinkage(computeRequirements(forecast, params), params.shrinkagePct, params.absencePct);
const plan = buildPlan(staffing, forecast, params);
const evaluation = evaluatePlan(plan, staffing, forecast, params);
const day = { label: "day 1", forecast, staffing, evaluation };

const g = varianceGrid([day], { intervalMin: 30, factor: 1.1 });
assert.equal(g.slots.length, 48, "24 hours of half-hour intervals");
assert.equal(g.slots[0], 0);
assert.equal(g.slots[47], 1410);
assert.equal(g.factor, 1.1);
assert.equal(g.columns.length, 1);
const col = g.columns[0];

const first = staffing.perInterval[0];
const cell = col.cells[first.startMin];
assert.ok(cell, "the first interval has a cell");
assert.equal(cell.commitment, first.commitment);
assert.equal(cell.grossed, Math.round(first.commitment * 1.1 * 100) / 100, "commitment grossed up by the factor");
assert.equal(cell.variance, Math.round((cell.heads - cell.grossed) * 100) / 100, "variance against the grossed-up commitment");

const bare = varianceGrid([day], { factor: 1 });
const bareCell = bare.columns[0].cells[first.startMin];
assert.ok(cell.variance <= bareCell.variance, "the 110% factor can only lower the variance");
assert.equal(bareCell.grossed, first.commitment);

assert.equal(col.summary.intervals, staffing.perInterval.length);
assert.equal(col.summary.short + col.summary.over, col.summary.intervals);
const sum = Object.values(col.cells).reduce((s, c) => s + c.variance, 0);
assert.equal(col.summary.varianceHours, Math.round(sum * 0.5 * 10) / 10, "hours = variance x interval hours");

const g2 = varianceGrid([{ ...day, label: "Mon" }, { ...day, label: "Tue" }]);
assert.deepEqual(g2.columns.map((c) => c.label), ["Mon", "Tue"]);
console.log("variance.test.mjs ok");
