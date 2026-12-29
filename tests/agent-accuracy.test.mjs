import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { createState, runTool } from "../js/agent.js";
import { parseWorkbook } from "../js/files.js";
import { sampleForecast, DEFAULT_PARAMS } from "../js/engine.js";
import { requireFixture } from "./fixtures.mjs";

const require = createRequire(import.meta.url);
globalThis.XLSX = require("../vendor/xlsx.full.min.js");

// --- a 21-day history file: the backtest needs at least 10 days to score anything
const hist = parseWorkbook(requireFixture("history-21.xlsx"), "history-21.xlsx");
{
  const state = createState({ forecastInput: sampleForecast(30), params: { ...DEFAULT_PARAMS, shiftLengths: [4, 6, 8] }, files: [hist] });
  const out = runTool(state, "forecast_forward", { file: 0, horizonDays: 7 });
  const p = out.detail.projection;
  assert.equal(p.historyDays, 21, `historyDays ${p.historyDays}`);
  assert.ok(p.accuracy, "accuracy should be measured with 21 days of history");
  assert.equal(p.accuracyNote, null, "no note when the backtest ran");
  assert.ok(p.accuracyLines && p.accuracyLines.length > 0, "accuracy lines should be present");
  assert.equal(p.accuracy.dayCount, 3, `scored days ${p.accuracy.dayCount}`);
  assert.ok(Number.isFinite(p.accuracy.run.accuracyPct), "run-rate accuracyPct should be a number");
  assert.ok(p.accuracy.run.measuredDays === 3, `measured days ${p.accuracy.run.measuredDays}`);
  assert.equal(p.accuracy.run.targetPct, null, "no target unless one is supplied");
  assert.equal(p.accuracy.run.onTarget, null, "no verdict without a target");
  assert.equal(p.projection.length, 7);
  console.log(
    "backtest:",
    JSON.stringify({
      runRatePct: p.accuracy.run.accuracyPct,
      daysWithin: p.accuracy.run.daysWithin,
      biasPct: p.accuracy.run.biasPct,
      peakMeasured: p.accuracy.peak.measuredDays,
      lines: p.accuracyLines.length,
    }),
  );
}

// --- too little history: no score, a plain reason, never a fake 0%
{
  const short = parseWorkbook(requireFixture("forecast-day.xlsx"), "forecast-day.xlsx");
  const state = createState({ forecastInput: sampleForecast(30), params: { ...DEFAULT_PARAMS, shiftLengths: [4, 6, 8] }, files: [short] });
  let out = null;
  let threw = null;
  try {
    out = runTool(state, "forecast_forward", { file: 0, horizonDays: 7 });
  } catch (err) {
    threw = err;
  }
  if (out) {
    const p = out.detail.projection;
    assert.equal(p.accuracy, null, "accuracy must be null when there is too little history");
    assert.ok(/not enough history/.test(p.accuracyNote || ""), `note ${p.accuracyNote}`);
    console.log("short history note:", p.accuracyNote);
  } else {
    assert.ok(threw, "either a projection or a clear error");
    console.log("short history error (accepted):", threw.message);
  }
}

console.log("agent forecast-accuracy ok");
