// Adherence at interval level and ASA as the standard defines it: the minutes an
// agent spent exactly as scheduled, and the wait across every contact offered
// with the abandoned ones stated.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  measureAdherence,
  spansFromRows,
  spansFromIntervalPairs,
  normalizeState,
  overlapMinutes,
  sampleAdherenceDay,
  asaFromQueue,
  asaFromMeasured,
  asaFromIntervals,
  asaSentence,
  adherenceSentence,
  REFERENCE_PATCH,
  ADHERENCE_TARGET,
} from "../js/adherence-asa.js";
import { REFERENCE_GROUPS } from "../js/reference.js";

// ------------------------------------------------------------ the worked example

// The standard's own example: 15 minutes scheduled, 5 minutes late, 5 minutes of
// extra break, so 5 of 15 minutes in adherence.
const example = measureAdherence({
  scheduled: [{ agent: "A", startMin: 600, endMin: 615, state: "on-phone" }],
  actual: [
    { agent: "A", startMin: 605, endMin: 610, state: "on-phone" },
    { agent: "A", startMin: 610, endMin: 615, state: "break" },
  ],
});
assert.equal(example.summary.scheduledMinutes, 15, "15 minutes scheduled");
assert.equal(example.summary.adherentMinutes, 5, "5 minutes in adherence");
assert.equal(example.summary.adherencePct, 33.3, "(15 - 5 - 5) / 15");
assert.equal(example.summary.absentMinutes, 5, "the late five minutes are absent");
assert.equal(example.summary.wrongActivityMinutes, 5, "the extra break is the wrong activity");
assert.equal(example.intervals.length, 1, "one half-hour interval covers the span");

// ------------------------------------------------------- per interval, not per day

// One agent present exactly as scheduled, one working a full interval off roster.
const offRoster = measureAdherence({
  scheduled: [{ agent: "A", startMin: 600, endMin: 630, state: "on-phone" }],
  actual: [
    { agent: "A", startMin: 600, endMin: 630, state: "on-phone" },
    { agent: "B", startMin: 540, endMin: 570, state: "on-phone" },
  ],
});
assert.equal(offRoster.summary.adherencePct, 100, "work off roster never inflates adherence");
assert.equal(offRoster.summary.extraMinutes, 30, "the day figure carries the off-roster half hour");
assert.equal(offRoster.intervals.length, 1, "the window follows the schedule when the page does not set one");

// Handed the operating hours instead, the interval table shows the off-roster
// interval too, with no adherence to score in it.
const wholeDay = measureAdherence({
  scheduled: [{ agent: "A", startMin: 600, endMin: 630, state: "on-phone" }],
  actual: [
    { agent: "A", startMin: 600, endMin: 630, state: "on-phone" },
    { agent: "B", startMin: 540, endMin: 570, state: "on-phone" },
  ],
  openMin: 540,
  closeMin: 630,
});
const early = wholeDay.intervals.find((r) => r.time === "09:00");
assert.equal(early.scheduledMinutes, 0, "nothing was scheduled at 09:00");
assert.equal(early.adherencePct, null, "an interval with no schedule has no adherence: not 0%, not 100%");
assert.equal(early.extraMinutes, 30, "the off-roster half hour shows in its own interval");
assert.equal(wholeDay.summary.adherencePct, 100, "and still does not move the adherence figure");

// A longer shift weighs more than a shorter one: the day is minutes in adherence
// over minutes scheduled, not the average of the two agents' percentages.
const weighted = measureAdherence({
  scheduled: [
    { agent: "A", startMin: 540, endMin: 570, state: "on-phone" },
    { agent: "B", startMin: 540, endMin: 630, state: "on-phone" },
  ],
  actual: [
    { agent: "A", startMin: 540, endMin: 570, state: "on-phone" },
    { agent: "B", startMin: 540, endMin: 585, state: "on-phone" },
  ],
});
assert.equal(weighted.agents.find((a) => a.agent === "A").adherencePct, 100);
assert.equal(weighted.agents.find((a) => a.agent === "B").adherencePct, 50);
assert.equal(weighted.summary.adherencePct, 62.5, "75 of 120 minutes, not the 75% mean of the two agents");

// Absent means the minutes are in the denominator and none of them in the numerator.
const absent = measureAdherence({
  scheduled: [{ agent: "A", startMin: 540, endMin: 600, state: "on-phone" }],
  actual: [],
});
assert.equal(absent.summary.adherencePct, 0, "a scheduled agent with no activity is 0% adherent");
assert.equal(absent.summary.absentMinutes, 60);
assert.equal(absent.summary.extraMinutes, 0);

// A break taken inside a scheduled break is adherence; a break inside on-phone time is not.
const breaks = measureAdherence({
  scheduled: [
    { agent: "A", startMin: 540, endMin: 570, state: "on-phone" },
    { agent: "A", startMin: 570, endMin: 600, state: "break" },
  ],
  actual: [
    { agent: "A", startMin: 540, endMin: 570, state: "on-phone" },
    { agent: "A", startMin: 570, endMin: 600, state: "break" },
  ],
});
assert.equal(breaks.summary.adherencePct, 100, "the break was taken when it was scheduled");
assert.equal(breaks.summary.wrongActivityMinutes, 0);

// Below-target counting works off the target the page sets.
const below = measureAdherence({
  scheduled: [{ agent: "A", startMin: 540, endMin: 600, state: "on-phone" }],
  actual: [{ agent: "A", startMin: 540, endMin: 585, state: "on-phone" }],
  target: 85,
});
assert.equal(below.summary.adherencePct, 75);
assert.equal(below.summary.intervalsBelowTarget, 1);
assert.equal(below.summary.agentsBelowTarget, 1);
assert.equal(ADHERENCE_TARGET, 85, "the default target is a setting, and it is 85%");

// Overlapping schedule rows are a data fault: the interval is capped and the fault reported.
const overlapping = measureAdherence({
  scheduled: [
    { agent: "A", startMin: 540, endMin: 600, state: "on-phone" },
    { agent: "A", startMin: 540, endMin: 600, state: "meeting" },
  ],
  actual: [{ agent: "A", startMin: 540, endMin: 600, state: "on-phone" }],
});
assert.equal(overlapping.intervals[0].scheduledMinutes, 30, "an agent cannot be scheduled twice in one interval");
assert.equal(overlapping.exceptions[0].kind, "overlapping-schedule");
assert.equal(overlapping.exceptions[0].agent, "A");

// An empty day answers nothing rather than answering zero.
const nothing = measureAdherence({});
assert.equal(nothing.summary.adherencePct, null);
assert.equal(nothing.summary.intervals, 0);
assert.equal(adherenceSentence(nothing.summary), "Adherence: nothing scheduled in the period.");

// Labels a file is likely to carry are read as the activity they mean.
assert.equal(normalizeState("Available"), "on-phone");
assert.equal(normalizeState("on phone"), "on-phone");
assert.equal(normalizeState("Lunch"), "break");
assert.equal(normalizeState("1:1"), "meeting");
assert.equal(normalizeState("Off-Phone"), "off");
assert.equal(normalizeState("Team huddle"), "team huddle", "an unknown label keeps its own name");

// Rows from a parsed table become spans without reshaping.
const rows = spansFromRows([
  { agent: "A", time: "09:00", state: "Available", minutes: 30 },
  { agent: "A", time: "09:30", state: "Break", minutes: 15 },
  { agent: "", time: "09:00", state: "Available" },
]);
assert.equal(rows.length, 2, "a row with no agent is dropped");
assert.deepEqual(rows[0], { agent: "A", startMin: 540, endMin: 570, state: "on-phone" });
assert.deepEqual(rows[1], { agent: "A", startMin: 570, endMin: 585, state: "break" });
assert.equal(overlapMinutes(540, 570, 555, 600), 15);

// An export with both sides in one row splits into the two lists the measure takes,
// and a row with no recorded activity reads as an absence.
const pairs = spansFromIntervalPairs([
  { agent: "A", time: "09:00", scheduled: "Available", actual: "Available" },
  { agent: "A", time: "09:30", scheduled: "Break", actual: "Available" },
  { agent: "B", time: "09:00", scheduled: "Available", actual: null },
  { agent: "B", time: "09:30", scheduled: "Off", actual: "Available" },
]);
assert.equal(pairs.scheduled.length, 3, "the off row is not scheduled time");
assert.equal(pairs.actual.length, 3, "the row with no record contributes no activity");
const paired = measureAdherence({ ...pairs, target: 85 });
assert.equal(paired.summary.scheduledMinutes, 90);
assert.equal(paired.summary.adherentMinutes, 30, "only A at 09:00 was where the schedule said");
assert.equal(paired.summary.absentMinutes, 30, "B never showed up");
assert.equal(paired.summary.wrongActivityMinutes, 30, "A took a break during on-phone time");

// ------------------------------------------------------------- the sample day

const sample = measureAdherence(sampleAdherenceDay());
assert.equal(sample.intervals.length, 16, "09:00 to 17:00 in half hours");
assert.equal(sample.agents.length, 8);
assert.ok(sample.summary.adherencePct > 90 && sample.summary.adherencePct < 100, `sample day reads ${sample.summary.adherencePct}%`);
assert.ok(sample.summary.absentMinutes > 0, "the sample has a late start and an early leave");
assert.equal(sample.summary.extraMinutes, 30, "one agent finishes half an hour late");
assert.equal(sample.summary.intervalsBelowTarget, 1, "the interval view catches what the day figure hides");
assert.equal(sample.exceptions.length, 0, "the sample is clean data");
assert.match(adherenceSentence(sample.summary), /% at 85% target/);
assert.match(adherenceSentence(sample.summary), /worked outside the schedule/);

// ------------------------------------------------------------------------ ASA

// The example the reference page uses: 7.75 erlangs, 11 agents, 310s AHT.
const queue = asaFromQueue({ load: 7.75, agents: 11, ahtSec: 310 });
assert.equal(queue.asaAllContacts, 19.9, "the wait across all contacts offered");
assert.equal(queue.asaAmongWaiters, 95.4, "the wait among the contacts that wait");
assert.equal(queue.waitProbability, 0.2085);
assert.ok(queue.asaAmongWaiters > queue.asaAllContacts * 4, "the two numbers are not interchangeable");
assert.equal(queue.blocked, false);

const blocked = asaFromQueue({ load: 11, agents: 11, ahtSec: 310 });
assert.equal(blocked.blocked, true, "a queue that never clears has no average wait");
assert.equal(blocked.asaAllContacts, Infinity);

// Measured: every contact offered is in the average, the abandoned ones at the
// wait they left after, and the abandonment is stated beside the number.
const measured = asaFromMeasured({
  offered: 45,
  answered: 43,
  abandoned: 2,
  waitAnsweredSec: 900,
  waitAbandonedSec: 82,
});
assert.equal(measured.asaAllContacts, 21.8, "(900 + 82) / 45");
assert.equal(measured.asaAnswered, 20.9, "900 / 43, the wait among the answered");
assert.equal(measured.abandonmentPct, 4.4);
assert.equal(measured.abandonedWaitIncluded, true);
assert.ok(measured.asaAllContacts > measured.asaAnswered, "including the abandoned wait raises the average");

// Without the abandoned wait the number says so rather than pretending.
const noAbandonWait = asaFromMeasured({ offered: 45, answered: 43, abandoned: 2, waitAnsweredSec: 900 });
assert.equal(noAbandonWait.asaAllContacts, 20);
assert.equal(noAbandonWait.abandonedWaitIncluded, false);
assert.match(asaSentence(noAbandonWait), /not counted in the wait/);
assert.match(asaSentence(measured), /across all 45 contacts offered/);
assert.match(asaSentence(measured), /2 abandoned \(4\.4%\)/);
assert.match(asaSentence(measured), /20\.9s among the 43 answered/);

// Intervals are summed, never averaged: a quiet interval must not weigh as much
// as a busy one.
const summed = asaFromIntervals([
  { offered: 4, answered: 4, waitAnsweredSec: 100 },
  { offered: 80, answered: 80, waitAnsweredSec: 400 },
]);
assert.equal(summed.offered, 84);
assert.equal(summed.asaAllContacts, 6, "500 seconds over 84 contacts");
assert.notEqual(summed.asaAllContacts, 15, "the mean of 25s and 5s would be wrong");
assert.equal(summed.intervals, 2);

// -------------------------------------------------------------- reference patch

const groups = new Map(REFERENCE_GROUPS.map((g) => [g.id, g]));
for (const entry of REFERENCE_PATCH.replace) {
  const group = groups.get(entry.group);
  assert.ok(group, `no reference group ${entry.group}`);
  const found = group.items.find((i) => i.term === entry.term);
  assert.ok(found, `nothing to replace for ${entry.term} in ${entry.group}`);
}
for (const entry of REFERENCE_PATCH.add) {
  assert.ok(groups.get(entry.group), `no reference group ${entry.group}`);
  const items = [...groups.get(entry.group).items, ...REFERENCE_PATCH.add.map((a) => a.item)];
  assert.ok(items.some((i) => i.term === entry.after), `no item named ${entry.after} to read after`);
}
const patched = [...REFERENCE_PATCH.replace.map((r) => r.item), ...REFERENCE_PATCH.add.map((a) => a.item)];
for (const item of patched) {
  assert.ok(item.term && item.plain.length > 40, `thin definition: ${item.term}`);
  assert.ok(Array.isArray(item.steps) && item.steps.length >= 2, `needs steps: ${item.term}`);
  assert.ok(item.where, `needs a where: ${item.term}`);
}
const asaItem = patched.find((i) => i.term === "ASA (average speed of answer)");
assert.match(asaItem.plain, /every contact offered/, "ASA is the wait across all contacts, not only the ones that wait");
assert.ok(asaItem.steps.some((s) => s.includes("19.9s")), "the worked example keeps the all-contacts number");
assert.ok(asaItem.steps.some((s) => s.includes("95.4s")), "and names the wait among the waiters separately");
const adherenceItem = patched.find((i) => i.term === "Adherence at interval level");
assert.ok(adherenceItem.steps.some((s) => s.includes("33%")), "the standard's worked example is stated");
assert.match(adherenceItem.steps.join(" "), /worked outside the schedule/i);
const copcAsa = patched.find((i) => i.term === "ASA (COPC)");
assert.match(copcAsa.plain, /abandoned/, "the abandoned contacts are part of the definition");

// Nothing from an employer's vocabulary and no vendor names: the module is
// written in the tool's own words.
const source = readFileSync(new URL("../js/adherence-asa.js", import.meta.url), "utf8").toLowerCase();
for (const banned of [
  "genesys",
  "avaya",
  "verint",
  "incontact",
  "five9",
  "talkdesk",
  "amazon",
  "concentrix",
  "teleperformance",
  "sitel",
  "ibex",
  "xceed",
  "vodafone",
  "etisalat",
  "salesforce",
  "zendesk",
  "freshdesk",
]) {
  assert.equal(source.includes(banned), false, `vendor or employer name in the module: ${banned}`);
}

console.log("adherence-asa.test.mjs ok");
