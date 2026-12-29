import assert from "node:assert/strict";
import fs from "node:fs";
import { requireFixture } from "./fixtures.mjs";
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
  const day = parseWorkbook(requireFixture("forecast-day.xlsx"), "forecast-day.xlsx");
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

  const week = parseWorkbook(requireFixture("weekly-capacity.xlsx"), "weekly-capacity.xlsx");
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

// --- LOB shift patterns drive the schedule
{
  const state = createState({ forecastInput: sampleForecast(30) });
  const built = runTool(state, "build_shifts", {});
  assert.equal(built.summary.patternsFromUser, false);
  assert.ok(/rests on defaults/.test(built.summary.warning || ""), "warns when patterns are missing");
  // 9 is the default and comes first; the set he uses is 8, 9, 10 and 11 - no 12.
  assert.equal(state.params.shiftLengths[0], 9, "default is a 9-hour shift");
  assert.deepEqual([...state.params.shiftLengths].sort((a, b) => a - b), [8, 9, 10, 11]);
  assert.ok(!state.params.shiftLengths.includes(12), "there is no 12-hour shift");

  const rec = runTool(state, "set_shift_patterns", { shiftLengths: [9], startTimes: ["09:00", "13:00"], openTime: "08:00", closeTime: "22:00" });
  assert.equal(rec.summary.recorded.shiftLengths[0], 9);
  assert.deepEqual(state.params.startTimes, [540, 780]);
  assert.equal(state.operatingHours.openMin, 480);

  const plan = runTool(state, "build_shifts", {});
  assert.equal(plan.summary.patternsFromUser, true);
  assert.equal(plan.summary.warning, undefined);
  const starts = new Set(state.plan.shifts.map((s) => s.startMin));
  assert.deepEqual([...starts].sort((a, b) => a - b), [540, 780], "only the LOB's start times");
  // 9 hours at work: 8 on the phone, 1 hour of breaks (15 + 15 + 30), 8.5 paid.
  assert.ok(state.plan.shifts.every((s) => s.paidMin === 510), "9h shift is 8.5 paid hours");
  for (const sh of state.plan.shifts) {
    const breakMin = sh.breaks.reduce((acc, b) => acc + b.durMin, 0);
    assert.equal(breakMin, 60, "one hour of breaks inside a 9-hour shift");
    assert.equal(sh.endMin - sh.startMin, 540);
    const sorted = [...sh.breaks].sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) {
      assert.ok(sorted[i].start >= sorted[i - 1].start + sorted[i - 1].durMin, "breaks do not overlap");
    }
  }
  assert.equal(state.plan.shifts[0].endMin - state.plan.shifts[0].startMin, 540);

  const oh = runTool(state, "set_operating_hours", { open: "09:00", close: "23:00" });
  assert.equal(oh.summary.hours, 14);
  assert.throws(() => runTool(state, "set_operating_hours", { open: "22:00", close: "08:00" }), /HH:MM/);
  console.log("shift patterns ok");
}

// --- roles
{
  const state = createState({ forecastInput: sampleForecast(30) });
  assert.equal(state.role, "analyst");
  const r = runTool(state, "set_role", { role: "tutor" });
  assert.equal(state.role, "tutor");
  assert.equal(r.summary.label, "Tutor");
  assert.ok(r.summary.brief.length > 20);
  assert.throws(() => runTool(state, "set_role", { role: "wizard" }), /unknown role/);
  for (const role of ["capacity_planner", "scheduler", "analyst"]) {
    assert.equal(runTool(state, "set_role", { role }).summary.role, role);
  }
  console.log("roles ok");
}
