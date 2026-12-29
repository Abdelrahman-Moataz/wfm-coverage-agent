import assert from "node:assert/strict";
import { measurePeriod, sampleAdherencePeriod, periodSentence, PERIODS } from "../js/adherence-period.js";

// --- the period figure is summed by minutes, never an average of daily percentages
{
  // A long day at 50% and a short day at 100%: summed minutes give 60%, the mean
  // of the two daily figures would claim 75%.
  const long = {
    label: "Mon 01",
    scheduled: [
      { agent: "a", startMin: 540, endMin: 1080, state: "on-phone" }, // 9h scheduled
    ],
    actual: [
      { agent: "a", startMin: 540, endMin: 810, state: "on-phone" }, // 4.5h adherent
    ],
  };
  const short = {
    label: "Tue 02",
    scheduled: [{ agent: "b", startMin: 540, endMin: 600, state: "on-phone" }], // 1h scheduled
    actual: [{ agent: "b", startMin: 540, endMin: 600, state: "on-phone" }], // 1h adherent
  };
  const r = measurePeriod([long, short], { intervalMin: 30, target: 85 });
  assert.equal(r.totals.scheduledMinutes, 600, `scheduled ${r.totals.scheduledMinutes}`);
  assert.equal(r.totals.adherentMinutes, 330, `adherent ${r.totals.adherentMinutes}`);
  assert.equal(r.totals.adherencePct, 55, `period ${r.totals.adherencePct}`);
  assert.equal(r.totals.meanOfDailyPct, 75, `mean ${r.totals.meanOfDailyPct}`);
  assert.notEqual(r.totals.adherencePct, r.totals.meanOfDailyPct, "the period figure must not be the mean of the days");
  assert.equal(r.totals.daysBelowTarget, 1);
  console.log("weighted:", r.totals.adherencePct, "vs mean", r.totals.meanOfDailyPct);
}

// --- a day with nothing scheduled is "-", not 0% and not 100%
{
  const r = measurePeriod([
    { label: "Mon 01", scheduled: [], actual: [] },
    { label: "Tue 02", scheduled: [{ agent: "a", startMin: 540, endMin: 600, state: "on-phone" }], actual: [{ agent: "a", startMin: 540, endMin: 600, state: "on-phone" }] },
  ], { intervalMin: 30 });
  assert.equal(r.days[0].adherencePct, null, "empty day must be null");
  assert.equal(r.days[0].measured, false);
  assert.equal(r.totals.measuredDays, 1);
  assert.equal(r.totals.adherencePct, 100, "the empty day must not drag the period");
  assert.equal(r.totals.daysBelowTarget, 0, "an empty day is not below target");
  console.log("empty day:", JSON.stringify(r.days[0].adherencePct), "period", r.totals.adherencePct);
}

// --- absent, wrong activity and extra time stay apart, and extra time never counts
{
  const scheduled = [{ agent: "a", startMin: 540, endMin: 660, state: "on-phone" }]; // 2h scheduled
  const actual = [
    { agent: "a", startMin: 540, endMin: 570, state: "on-phone" }, // 30 min adherent
    { agent: "a", startMin: 570, endMin: 600, state: "break" }, // 30 min wrong activity
    // 600-660 absent: 60 min
    { agent: "a", startMin: 660, endMin: 720, state: "on-phone" }, // 60 min outside the schedule
  ];
  const r = measurePeriod([{ label: "Mon 01", scheduled, actual }], { intervalMin: 30 });
  const d = r.days[0];
  assert.equal(d.scheduledMinutes, 120);
  assert.equal(d.adherentMinutes, 30);
  assert.equal(d.wrongActivityMinutes, 30, `wrong ${d.wrongActivityMinutes}`);
  assert.equal(d.absentMinutes, 60, `absent ${d.absentMinutes}`);
  assert.equal(d.extraMinutes, 60, `extra ${d.extraMinutes}`);
  assert.equal(d.adherencePct, 25, "the 60 minutes worked off-roster must not enter the numerator");
  console.log("buckets:", JSON.stringify({ scheduled: d.scheduledMinutes, adherent: d.adherentMinutes, absent: d.absentMinutes, wrong: d.wrongActivityMinutes, extra: d.extraMinutes }));
}

// --- the sample period: deterministic, right length, and it contains a closed day
{
  const week = sampleAdherencePeriod({ days: PERIODS.week });
  const again = sampleAdherencePeriod({ days: PERIODS.week });
  assert.equal(week.length, 7);
  assert.deepEqual(week.map((d) => d.label), again.map((d) => d.label));
  const measured = measurePeriod(week, { intervalMin: 30, target: 85, period: "week" });
  assert.equal(measured.totals.days, 7);
  assert.ok(measured.totals.measuredDays >= 5, `measured days ${measured.totals.measuredDays}`);
  assert.ok(measured.totals.adherencePct > 0 && measured.totals.adherencePct < 100, `period ${measured.totals.adherencePct}`);
  const closed = measured.days.filter((d) => !d.measured);
  assert.ok(closed.length >= 1, "the sample week should include a day with nothing scheduled");
  assert.ok(closed.every((d) => d.adherencePct === null));
  assert.equal(measured.days.length, 7);
  assert.ok(measured.totals.extraMinutes > 0, "the sample week should carry work outside the schedule");
  console.log("week:", JSON.stringify({ pct: measured.totals.adherencePct, below: measured.totals.daysBelowTarget, closed: closed.map((d) => d.label), extra: measured.totals.extraMinutes }));
  console.log("sentence:", periodSentence(measured));
}

// --- the plain headline: one number, the target, the days that missed
{
  const { periodHeadline } = await import("../js/adherence-period.js");
  const week = measurePeriod(sampleAdherencePeriod({ days: 7 }), { period: "week", target: 85 });
  const line = periodHeadline(week);
  assert.match(line, /^\d+(\.\d)?% for the week at 85% target, /, line);
  assert.ok(!/scheduled|summed|mean|minute/i.test(line), `headline must stay plain: ${line}`);
  assert.ok(/1 day under, worst /.test(line), line);

  const clean = measurePeriod(
    [{ label: "Mon 01", scheduled: [{ agent: "a", startMin: 540, endMin: 600, state: "on-phone" }], actual: [{ agent: "a", startMin: 540, endMin: 600, state: "on-phone" }] }],
    { period: "week", target: 85 },
  );
  assert.equal(periodHeadline(clean), "100% for the week at 85% target, no day under.");

  const nothing = measurePeriod([{ label: "Mon 01", scheduled: [], actual: [] }], { period: "month", target: 85 });
  assert.equal(periodHeadline(nothing), "Nothing scheduled for the month.");
  console.log("headline:", line);
}

// --- a month is 30 days of the same code
{
  const month = measurePeriod(sampleAdherencePeriod({ days: PERIODS.month }), { intervalMin: 30, target: 85, period: "month" });
  assert.equal(month.days.length, 30);
  assert.ok(month.totals.measuredDays >= 25);
  console.log("month:", JSON.stringify({ pct: month.totals.adherencePct, measured: month.totals.measuredDays, below: month.totals.daysBelowTarget }));
}

console.log("adherence-period.test.mjs ok");

// --- the chat command: "adherence for the week" reaches the tool with the period
{
  const { adherenceQuestion, createState, runTool, runAgent } = await import("../js/agent.js");
  const { sampleForecast, DEFAULT_PARAMS } = await import("../js/engine.js");
  assert.equal(adherenceQuestion("adherence for the week").period, "week");
  assert.equal(adherenceQuestion("adherence for the month").period, "month");
  assert.equal(adherenceQuestion("how was adherence today").period, "day");
  assert.equal(adherenceQuestion("build the coverage plan"), null, "a plan request is not an adherence question");

  const state = createState({ forecastInput: sampleForecast(30), params: DEFAULT_PARAMS });
  runTool(state, "compute_requirements", {});
  runTool(state, "build_shifts", {});
  runTool(state, "evaluate_plan", {});
  const steps = [];
  const out = await runAgent(state, { provider: "local", userMessage: "adherence for the week", onStep: (s) => steps.push(s) });
  // The period answer is the plain headline: one number, the target, the days
  // that missed - and the sample label. No hour count, no mean-versus-summed.
  assert.match(out.reply, /^\d+(\.\d)?% for the week at 85% target, 1 day under, worst /, `reply ${out.reply}`);
  assert.ok(!/summed by minutes/.test(out.reply), "the long explanation belongs under the table, not in the chat");
  assert.ok(!/\dh scheduled/.test(out.reply), "no hour count in the headline");
  assert.ok(/sample period/.test(out.reply), "the sample label stays");
  const toolStep = steps.find((s) => s.type === "tool");
  assert.equal(toolStep.tool, "adherence");
  assert.equal(toolStep.args.period, "week");
  assert.equal(state.adherence.period, "week");
  assert.equal(state.adherence.periodResult.days.length, 7);
  console.log("chat command:", out.reply.slice(0, 110));

  // The forms he actually types, by voice and in Arabic, in any order.
  for (const [message, period] of [
    ["Adheres for the week", "week"],
    ["adherence for the month", "month"],
    ["weekly adherence please", "week"],
    ["show adherence", "day"],
    ["الالتزام الأسبوع", "week"],
    ["الادهرنس الشهر ده", "month"],
  ]) {
    assert.equal(adherenceQuestion(message).period, period, message);
  }

  // Nothing understood and nothing to plan from: the reply says what it can do
  // and lists the commands, rather than reading like a failure about a key.
  const bare = createState({ params: DEFAULT_PARAMS });
  const bareOut = await runAgent(bare, { provider: "local", userMessage: "please make it better", onStep: () => {} });
  assert.match(bareOut.reply, /commands/i, bareOut.reply);
  assert.match(bareOut.reply, /adherence for the week/, "the fallback must list the commands it understands");
  assert.ok(!/No \w+ key in this browser/.test(bareOut.reply), "the fallback must not read like a missing-key error");
  console.log("fallback:", bareOut.reply.slice(0, 120));
}

// --- a headcount in free text is a gap question, not the fallback
{
  const { headcountFrom, createState, runTool, runAgent } = await import("../js/agent.js");
  const { sampleForecast, DEFAULT_PARAMS } = await import("../js/engine.js");

  assert.equal(headcountFrom("I have 40 agent in the lob i want to make schedule for them"), 40);
  assert.equal(headcountFrom("40 agents"), 40);
  assert.equal(headcountFrom("we have 12 people"), 12);
  assert.equal(headcountFrom("عندى 40 موظف عايز جدول"), 40);
  assert.equal(headcountFrom("what about the week"), null);

  const state = createState({ forecastInput: sampleForecast(30), params: DEFAULT_PARAMS });
  runTool(state, "compute_requirements", {});
  runTool(state, "build_shifts", {});
  runTool(state, "evaluate_plan", {});
  const steps = [];
  const out = await runAgent(state, {
    provider: "local",
    userMessage: "I have 40 agent in the lob i want to make schedule for them",
    onStep: (s) => steps.push(s),
  });
  assert.match(out.reply, /^Read 40 agents\./, out.reply);
  assert.ok(/peak interval needs \d+/.test(out.reply), out.reply);
  assert.ok(!/short list of commands/.test(out.reply), "a headcount must not fall to the command list");
  assert.ok(!/at null|in 0 of/.test(out.reply), "no empty interval clause");
  assert.equal(steps.find((s) => s.type === "tool" && s.tool === "hiring_plan").args.fte, 40);
  console.log("headcount:", out.reply.slice(0, 150));

  const bare = createState({ params: DEFAULT_PARAMS });
  const bareOut = await runAgent(bare, {
    provider: "local",
    userMessage: "I have 40 agent in the lob i want to make schedule for them",
    onStep: () => {},
  });
  assert.match(bareOut.reply, /^Read 40 agents\./, bareOut.reply);
  assert.ok(/need a forecast/i.test(bareOut.reply), bareOut.reply);
  assert.ok(!/short list of commands/.test(bareOut.reply));

  const periodOut = await runAgent(bare, { provider: "local", userMessage: "what about the week", onStep: () => {} });
  assert.match(periodOut.reply, /mean the week/, periodOut.reply);
  assert.ok(!/short list of commands/.test(periodOut.reply));
  console.log("bare:", bareOut.reply.slice(0, 130));
}

// --- a key never takes the local answers away
{
  const { localCommand, createState, runTool, runAgent } = await import("../js/agent.js");
  const { sampleForecast, DEFAULT_PARAMS } = await import("../js/engine.js");
  const state = createState({ forecastInput: sampleForecast(30), params: DEFAULT_PARAMS });
  runTool(state, "compute_requirements", {});
  runTool(state, "build_shifts", {});
  runTool(state, "evaluate_plan", {});

  assert.ok(localCommand("adherence for the week", state), "a command the rules know stays local with a key set");
  assert.ok(localCommand("I have 40 agent in the lob i want to make schedule for them", state));
  assert.ok(localCommand("build the coverage plan", state));
  assert.ok(!localCommand("please make it better", state), "free text the rules do not match may go to the model");

  const steps = [];
  const out = await runAgent(state, {
    provider: "gemini",
    key: "not-a-real-key",
    userMessage: "adherence for the week",
    onStep: (s) => steps.push(s),
  });
  assert.match(out.reply, /^\d+(\.\d)?% for the week at 85% target/, out.reply);
  assert.ok(steps.some((s) => s.type === "tool" && s.tool === "adherence"));
  console.log("key set, local answer:", out.reply.slice(0, 90));
}
