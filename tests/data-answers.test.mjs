import assert from "node:assert/strict";
import { createState, runAgent, runTool } from "../js/agent.js";
import { sampleForecast, DEFAULT_PARAMS } from "../js/engine.js";
import { parseDelimited } from "../js/files.js";
import { classifyDataQuestion, dataBrief, dataQuestion } from "../js/data-answers.js";

// A day whose plan is genuinely short: a roster capped at ten shifts cannot
// cover a 14-hour day, so the shortfall is real and stable.
const shortDay = () =>
  createState({ forecastInput: sampleForecast(30), params: { ...DEFAULT_PARAMS, shiftLengths: [9, 8], startStepMin: 60, maxShifts: 10 } });

{
  const state = shortDay();
  const steps = [];
  const out = await runAgent(state, { provider: "local", userMessage: "Where is the shortfall?", onStep: (s) => steps.push(s) });
  assert.ok(state.evaluation, "the plan is built before the question is answered");
  assert.ok(/short/i.test(out.reply), `reply: ${out.reply}`);
  assert.ok(state.dataUsed, "the answer records the file it came from");
  assert.equal(state.dataUsed.file, "sample day (support line)", `source: ${JSON.stringify(state.dataUsed)}`);
  assert.equal(state.kbUsed.length, 0, "an answer about his data is not a shelf answer");
  assert.ok(steps.some((s) => s.tool === "ask_data"), "the computation is in the trace");
  assert.ok(state.dataUsed.figures.length >= 3, "the card carries the figures");
  console.log("shortfall:", out.reply);
}

{
  // The same question in Arabic gets an Arabic answer from the same numbers.
  const state = shortDay();
  const out = await runAgent(state, { provider: "local", userMessage: "فين النقص في الشيت؟" });
  assert.ok(/النقص|فترة/.test(out.reply), `reply: ${out.reply}`);
  assert.ok(!/\b(the|and|interval|coverage|plan)\b/i.test(out.reply), `Arabic answer should not fall back to English: ${out.reply}`);
  assert.ok(state.dataUsed, "Arabic question still records the file");
  console.log("shortfall (ar):", out.reply);
}

{
  // The requirement at a time, computed from the interval series.
  const state = shortDay();
  const out = await runAgent(state, { provider: "local", userMessage: "What is the requirement at 15:00?" });
  assert.match(out.reply, /15:00/, `reply: ${out.reply}`);
  assert.match(out.reply, /requirement/i, `reply: ${out.reply}`);
  const idx = state.forecast.intervals.findIndex((i) => i.startMin === 15 * 60);
  const required = state.requirements.perInterval[idx].required;
  assert.ok(out.reply.includes(String(Math.round(required * 10) / 10)), `reply should carry the computed requirement ${required}: ${out.reply}`);
  console.log("requirement at 15:00:", out.reply);
}

{
  // A bare hour reads as the working day; a time outside the file is refused.
  const state = shortDay();
  const bare = await runAgent(state, { provider: "local", userMessage: "how many agents do I need at 3?" });
  assert.match(bare.reply, /15:00/, `a bare "3" should read as 15:00: ${bare.reply}`);
  const arabicHour = await runAgent(state, { provider: "local", userMessage: "محتاج كام واحد الساعة 7:30؟" });
  assert.match(arabicHour.reply, /19:30/, `"الساعة 7:30" is the evening on an 08:00-22:00 file: ${arabicHour.reply}`);
  const outside = await runAgent(state, { provider: "local", userMessage: "What is the requirement at 03:00?" });
  assert.match(outside.reply, /no interval at 03:00|08:00-22:00/, `reply: ${outside.reply}`);
  assert.equal(outside.state?.dataUsed ?? state.dataUsed, state.dataUsed, "state is shared");
  console.log("outside the file:", outside.reply);
}

{
  // The peak interval and the peak day.
  const state = shortDay();
  const out = await runAgent(state, { provider: "local", userMessage: "Which interval is the peak?" });
  assert.ok(out.reply.includes(state.forecast.summary.peakTime), `reply: ${out.reply}`);
  assert.match(out.reply, new RegExp(String(state.forecast.summary.peakVolume)), `reply: ${out.reply}`);
  console.log("peak:", out.reply);
}

{
  // What-if: recomputed, not guessed.
  const state = shortDay();
  const before = runTool(state, "compute_requirements", {}).summary.peakRequired;
  const out = await runAgent(state, { provider: "local", userMessage: "What if AHT goes up 10%?" });
  assert.match(out.reply, /AHT \+10%/, `reply: ${out.reply}`);
  const after = Number(out.reply.match(/from ([\d.]+) to ([\d.]+)/)?.[2]);
  assert.ok(Number.isFinite(after), `reply should carry both figures: ${out.reply}`);
  assert.ok(after >= before, `a higher AHT cannot need fewer agents: ${before} -> ${after}`);
  console.log("what if:", out.reply);
}

{
  // A column of the sheet, and a column that is not there.
  const sheet = parseDelimited("Time,Volume,AHT,Site\n09:00,120,300,Cairo\n09:30,140,310,Cairo\n10:00,160,305,Giza\n", "plan.csv");
  const state = createState({});
  state.files.push({ filename: "plan.csv", sheets: [sheet] });
  const hit = dataQuestion(state, "what is the max of Volume?");
  assert.equal(hit.covered, true, JSON.stringify(hit));
  assert.match(hit.headline, /160/, hit.headline);
  const miss = dataQuestion(state, "what is the average of Handle Time?");
  assert.equal(miss.covered, false);
  assert.match(miss.reason, /Time, Volume, AHT, Site/, miss.reason);
  console.log("column:", hit.headline, "|", miss.reason);
}

{
  // A practice question is not a data question, and a file answer never cites
  // a document.
  const state = shortDay();
  assert.equal(classifyDataQuestion(state, "What is shrinkage?"), null);
  assert.equal(classifyDataQuestion(state, "What is the difference between occupancy and utilization?"), null);
  assert.ok(classifyDataQuestion(state, "Where is the shortfall?"), "a data question is recognised");
  const out = await runAgent(state, { provider: "local", userMessage: "What is shrinkage?" });
  assert.ok(!state.dataUsed, "a practice question does not claim the file");
  assert.equal(state.kbUsed.length, 0, "no shelf loaded in this test, so no citations either");
  console.log("practice question:", out.reply.slice(0, 120));
}

{
  // The brief the model is given: the series, the totals, the peak, the gaps.
  const state = shortDay();
  runTool(state, "compute_requirements", {});
  runTool(state, "build_shifts", {});
  runTool(state, "evaluate_plan", {});
  const brief = dataBrief(state);
  for (const needle of ["Totals:", "Requirement:", "The plan:", "Interval series", "08:00 |", state.forecast.summary.peakTime]) {
    assert.ok(brief.includes(needle), `brief is missing ${needle}:\n${brief.slice(0, 400)}`);
  }
  assert.ok(brief.split("\n").length < 90, "the brief stays compact");
  console.log("brief lines:", brief.split("\n").length);
}

{
  // The tool the model calls hands back the computed figures, and marks the turn.
  const state = shortDay();
  runTool(state, "compute_requirements", {});
  runTool(state, "build_shifts", {});
  runTool(state, "evaluate_plan", {});
  const res = runTool(state, "ask_data", { question: "how much does the plan miss by?" });
  assert.equal(res.summary.covered, true, JSON.stringify(res.summary));
  assert.equal(res.summary.kind, "gap_size");
  assert.ok(res.summary.figures.length >= 3);
  assert.ok(state.dataUsed && state.dataUsed.figures.length >= 3, "the card is filled by the tool too");
  console.log("ask_data:", res.summary.headline.slice(0, 160));
}

{
  // No file: it says so instead of inventing a number.
  const state = createState({});
  const res = runTool(state, "ask_data", { question: "where is the shortfall?" });
  assert.equal(res.summary.covered, false);
  assert.match(res.summary.reason, /No file is loaded/);
  console.log("no file:", res.summary.reason);
}

console.log("data-answers ok");
