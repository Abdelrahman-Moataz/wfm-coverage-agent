import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { createState, runAgent, runTool } from "../js/agent.js";
import { parseWorkbook } from "../js/files.js";
import { sampleForecast, DEFAULT_PARAMS } from "../js/engine.js";

const require = createRequire(import.meta.url);
globalThis.XLSX = require("../vendor/xlsx.full.min.js");

{
  const state = createState({ forecastInput: sampleForecast(30), params: { ...DEFAULT_PARAMS, shiftLengths: [4, 6, 8] } });
  const steps = [];
  const out = await runAgent(state, { provider: "local", onStep: (s) => steps.push(s) });
  assert.ok(out.reply.includes("peak requirement"), `reply: ${out.reply}`);
  assert.ok(state.report.includes("# Coverage plan"));
  assert.ok(state.evaluation.metrics.coveragePct >= 95);
  const tools = steps.filter((s) => s.type === "tool").map((s) => s.tool);
  assert.ok(tools.includes("build_shifts") && tools.includes("write_report"), tools.join(","));
  console.log("local loop ok:", tools.join(" -> "));
}

{
  const day = parseWorkbook(fs.readFileSync("/tmp/forecast-day.xlsx"), "forecast-day.xlsx");
  const state = createState({});
  state.files.push(day);
  const loaded = runTool(state, "load_forecast_from_file", {});
  assert.equal(loaded.summary.intervalCount, 28, `intervals ${loaded.summary.intervalCount}`);
  assert.ok(state.forecast);
  runTool(state, "compute_requirements", { targetSL: 0.85, targetAnswerSec: 20 });
  assert.equal(state.params.targetSL, 0.85);
  runTool(state, "set_shrinkage", { shrinkagePct: 35 });
  const plan = runTool(state, "build_shifts", { shiftLengths: [6, 8], startStepMin: 30 });
  assert.ok(plan.summary.shiftCount > 0);
  const ev = runTool(state, "evaluate_plan", {});
  assert.ok(ev.summary.coveragePct >= 95, `coverage ${ev.summary.coveragePct}`);
  const detail = runTool(state, "interval_detail", { time: "11:00" });
  assert.equal(detail.summary.time, "11:00-11:30");
  const report = runTool(state, "write_report", {});
  assert.ok(report.summary.characters > 400);

  const week = parseWorkbook(fs.readFileSync("/tmp/weekly-capacity.xlsx"), "weekly-capacity.xlsx");
  state.files.push(week);
  const cap = runTool(state, "capacity_plan", { file: "weekly" });
  assert.equal(cap.summary.dayCount, 7);
  assert.ok(cap.summary.peakFte > 0);
  assert.ok(state.report.includes("Capacity plan"), "capacity report written");

  const q = runTool(state, "table_query", { file: "weekly", groupBy: "Day", aggregate: { column: "Calls offered", fn: "sum" }, limit: 3 });
  assert.equal(q.summary.groups.length, 3);

  assert.throws(() => runTool(state, "nope", {}), /unknown tool/);
  assert.throws(() => runTool(state, "interval_detail", { time: "03:00" }), /no interval/);
  console.log("file tools ok");
}

{
  const state = createState({ forecastInput: sampleForecast(30) });
  const res = runTool(state, "answer", { message: "hello" });
  assert.equal(res.terminal, true);
  assert.throws(() => runTool(state, "answer", {}), /needs a message/);
  console.log("answer ok");
}

console.log("agent tests passed");
