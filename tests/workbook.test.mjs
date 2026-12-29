// The Excel export must carry formulas, not pasted numbers.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { normalizeForecast, computeRequirements, applyShrinkage, buildPlan, evaluatePlan, sampleForecast, DEFAULT_PARAMS, fmtTime } from "../js/engine.js";
import { buildFormulaWorkbook } from "../js/workbook.js";

const require = createRequire(import.meta.url);
const X = require("../vendor/xlsx.full.min.js");

const params = { ...DEFAULT_PARAMS };
const forecast = normalizeForecast(sampleForecast(30));
const staffing = applyShrinkage(computeRequirements(forecast, params), params.shrinkagePct, params.absencePct);
const plan = buildPlan(staffing, forecast, params);
const evaluation = evaluatePlan(plan, staffing, forecast, params);
const state = { forecast, staffing, plan, evaluation, params };

const wb = buildFormulaWorkbook(X, state, { fmtTime });
assert.deepEqual(wb.SheetNames.slice(0, 3), ["Inputs", "Erlang C", "Calc"], "formula sheets come first");

const inputs = wb.Sheets["Inputs"];
assert.equal(inputs["A1"].v, "Interval");
assert.equal(inputs["B2"].t, "n", "volume is a number he can change");
assert.equal(inputs["D2"].t, "n", "heads is a number he can change");

const calc = wb.Sheets["Calc"];
for (const [addr, pattern] of [
  ["D2", /B2\*C2\/Inputs!/],
  ["E2", /MATCH\(1,'Erlang C'!/],
  ["H2", /ROUNDUP\(E2\/\(1-F2\)\/\(1-G2\),0\)/],
  ["J2", /I2\*\(1-G2\)/],
  ["K2", /I2-H2/],
  ["L2", /IF\(K2>=0/],
]) {
  assert.ok(calc[addr] && calc[addr].f, `${addr} should be a formula`);
  assert.match(calc[addr].f, pattern);
}

const erl = wb.Sheets["Erlang C"];
assert.ok(erl["C2"].f && erl["C2"].f.includes("/"), "first Erlang B is a formula");
assert.match(erl["D2"].f, /C2/, "each Erlang B builds on the previous one");
assert.ok(Object.keys(erl).filter((k) => erl[k].f).length > 100, "the whole chain is formulas");

assert.equal(wb.Workbook?.CalcPr?.fullCalcOnLoad, true);
assert.ok(evaluation.perInterval[0].grossRequired > 0);
console.log("workbook.test.mjs ok", `(${Object.keys(calc).filter((k) => calc[k].f).length} formula cells in Calc)`);
