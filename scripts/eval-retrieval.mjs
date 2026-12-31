// What retrieval does, before and after the meaning layer.
//
// Twenty questions that miss or land badly on the words alone, fifteen that
// already work, and nine that are not about this shelf at all and must stay
// refused. Each question names the passages that would be a correct answer, so
// "did it land" is a fact and not an opinion.
//
// Run: node scripts/eval-retrieval.mjs            the table
//      node scripts/eval-retrieval.mjs --json     the same, as numbers

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, search } from "../js/kb.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const KB = JSON.parse(fs.readFileSync(path.join(here, "..", "kb", "kb.json"), "utf8"));
const index = buildIndex(KB.documents, KB.glossary);
const COVERED = 0.34;

// The "before" side is the retrieval as it was before this change, so the
// comparison is against the code that is on main and not against a flag that
// still carries half of the new behaviour. Point KB_BEFORE at the old module:
//   git show <rev>:js/kb.js > /tmp/kb-before.mjs
//   KB_BEFORE=/tmp/kb-before.mjs node scripts/eval-retrieval.mjs
const beforeModule = process.env.KB_BEFORE ? await import(process.env.KB_BEFORE) : null;
const beforeIndex = beforeModule ? beforeModule.buildIndex(KB.documents, KB.glossary) : null;

// gold: substrings of the section heading (or "docId/section") that answer it.
const TARGETS = [
  { q: "what brings shrinkage down", gold: ["What belongs in the shrinkage figure", "Why one flat percentage has limits", "Forecast shrinkage from the roster", "Shrinkage and absence are not the same input"] },
  { q: "how do I lower shrinkage", gold: ["What belongs in the shrinkage figure", "Why one flat percentage has limits", "Forecast shrinkage from the roster"] },
  { q: "إزاي أقلل الـ shrinkage", gold: ["What belongs in the shrinkage figure", "Why one flat percentage has limits", "Forecast shrinkage from the roster"] },
  { q: "how do I reduce absence", gold: ["Absence has a shape", "Planning with absence, interval by interval", "Return to work and the honest denominator", "Unplanned and planned are different inputs"] },
  { q: "الغياب بيزيد في الشتا أعمل ايه", gold: ["Absence has a shape", "Planning with absence, interval by interval", "A holiday is a variable, not an assumption"] },
  { q: "when do people quit most", gold: ["New hires leave more than the average", "Cohort survival instead of a single rate", "Levers that move attrition"] },
  { q: "how do I keep people from leaving", gold: ["Levers that move attrition", "The link to attrition", "The cost of replacing someone"] },
  { q: "how many people should I hire next quarter", gold: ["From FTE to requisitions", "Lag time decides the requisition date", "Lag time and the hiring plan", "Attrition in the capacity plan", "When hiring early is cheaper than hiring late"] },
  { q: "إمتى أحتاج أعين ناس جديدة", gold: ["Lag time decides the requisition date", "Lag time and the hiring plan", "From FTE to requisitions"] },
  { q: "what's a good number for cost per contact", gold: ["Cost per contact", "Cost per paid hour and cost per productive hour"] },
  { q: "أقلل تكلفة الشغل إزاي", gold: ["Cost per contact", "The cost curve has a knee", "What the cost includes", "Cost per paid hour and cost per productive hour"] },
  { q: "how do I handle Ramadan hours", gold: ["A holiday is a variable, not an assumption", "Moving holidays break fixed rules", "Long seasons and the staffing consequence", "Public holidays and the calendar"] },
  { q: "what happens if AHT goes up 10 percent", gold: ["The handle time is inside every term", "The marginal agent, stated plainly", "Sizing an interval from volume and handle time", "Average handle time (AHT) and talk time"] },
  { q: "people are burning out on nights", gold: ["Sleep debt is cumulative", "The planning trade, stated honestly", "Forward rotation and quick returns", "Recovery after a run of nights", "Night work under the directive"] },
  { q: "عايز أعرف أحسب محتاج كام موظف في الساعة", gold: ["Demand requirement: unloaded and loaded", "Sizing an interval from volume and handle time", "From workload hours to FTE", "Interval", "Worked example: the headcount a service level needs"] },
  { q: "إزاي أعرف إن الفوركاست بتاعي غلط", gold: ["Bias", "Where the accuracy is measured matters", "The tracking signal", "Forecast value added, not forecast error"] },
  { q: "what is the effect of a bad forecast on cost", gold: ["Overstaffing and understaffing are not symmetric", "Variance explained in three parts", "Staffing is the budget", "Contingency, not padding"] },
  { q: "how many days off do people need", gold: ["The European working time directive", "The UK regulations", "Egyptian labour law", "Paid hours in a year", "Putting the law into the roster"] },
  { q: "how do I report performance to the client", gold: ["A report that can place the miss", "Accuracy, defined so the weekly report can be argued about", "One dashboard, four questions", "Twenty minutes, one page"] },
  { q: "why does my service level swing every day", gold: ["Normal variation is not a cause", "Variability is a term in the wait", "Decompose before you investigate"] },
  { q: "how do I forecast a new product launch", gold: ["One-off events get their own column", "Special days belong in the calendar, not the average", "Special days and events", "Contingency, not padding"] },
  { q: "how do I plan capacity for a month", gold: ["Seasonality in the annual plan", "The grain of the plan", "Average FTE and peak FTE"] },
  { q: "what's a fair way to split weekends and nights", gold: ["Fairness is measurable", "Seniority, rotation and the bidding round", "Notice, swapping and predictability"] },
];

const CONTROLS = [
  { q: "what is shrinkage?", gold: ["What shrinkage is"] },
  { q: "how is ASA different from service level?", gold: ["Service level and ASA: the same queue", "One queue, two questions"] },
  { q: "what is WAPE", gold: ["WAPE (weighted absolute percentage error)"] },
  { q: "Erlang C assumptions", gold: ["The assumptions behind Erlang C"] },
  { q: "what shift patterns can I use?", gold: ["The three-shift day"] },
  { q: "how do I calculate the shrinkage uplift", gold: ["The uplift in one line", "The arithmetic of the uplift"] },
  { q: "why is attrition measured in heads", gold: ["Attrition is counted in heads"] },
  { q: "what is the Kingman approximation", gold: ["Variability is a term in the wait"] },
  { q: "how do I reconcile a daily and an interval forecast", gold: ["Reconciliation: making the daily forecast and the interval forecast add up"] },
  { q: "what is the difference between adherence and conformance", gold: ["The three questions", "Adherence, conformance and attainment"] },
  { q: "how do I staff a multi skill centre", gold: ["The planner's shortcut", "Why skill-by-skill staffing fails"] },
  { q: "what is the square root staffing rule", gold: ["The rule"] },
  { q: "how do I find the root cause when the day misses plan", gold: ["Decompose before you investigate"] },
  { q: "how many chats can one agent handle at once", gold: ["One agent, several conversations"] },
  { q: "how do I clear a backlog of emails", gold: ["Little's law on the backlog", "Email is a backlog, not a queue you can see"] },
  { q: "what is the busiest hour and how do I staff it", gold: ["Staffing uses the upper side", "The interval is the unit of planning"] },
];

const OFF_TOPIC = [
  "who is the president of France",
  "how do I write a python function",
  "what is the weather in Cairo tomorrow",
  "book me a flight to Rome",
  "how do I bake sourdough bread",
  "what is the capital of Japan",
  "how do I learn to play the guitar",
  "how much does a laptop cost",
  "who won the match yesterday",
];

const inGold = (hit, gold) => Boolean(hit) && gold.some((g) => `${hit.chunk.docId}/${hit.chunk.section}`.includes(g));
// The document a gold section lives in, so "landed on the right document" can be
// counted separately from "landed on the exact section".
const docOf = (gold) => new Set(index.chunks.filter((c) => gold.some((g) => c.section.includes(g))).map((c) => c.docId));
const inDoc = (hit, gold) => Boolean(hit) && docOf(gold).has(hit.chunk.docId);
const label = (hit) => (hit ? `${hit.chunk.docId}/${hit.chunk.section}` : "nothing");

function run(item, semantic) {
  const r = beforeModule && !semantic ? beforeModule.search(beforeIndex, item.q, { k: 3 }) : search(index, item.q, { k: 3, semantic });
  return {
    match: r.match,
    answered: r.match >= COVERED,
    top1: r.hits[0],
    top3: r.hits.slice(0, 3),
    hit1: inGold(r.hits[0], item.gold),
    hit3: r.hits.slice(0, 3).some((h) => inGold(h, item.gold)),
    doc1: inDoc(r.hits[0], item.gold),
    doc3: r.hits.slice(0, 3).some((h) => inDoc(h, item.gold)),
  };
}

const rows = [];
for (const set of [{ name: "target", items: TARGETS }, { name: "control", items: CONTROLS }]) {
  for (const item of set.items) {
    const before = run(item, false);
    const after = run(item, true);
    rows.push({
      set: set.name,
      q: item.q,
      before: label(before.top1),
      beforeMatch: before.match,
      beforeOk: before.hit1 && before.answered,
      after: label(after.top1),
      afterMatch: after.match,
      afterOk: after.hit1 && after.answered,
      beforeTop3: before.hit3,
      afterTop3: after.hit3,
      beforeDoc1: before.doc1,
      afterDoc1: after.doc1,
      beforeDoc3: before.doc3,
      afterDoc3: after.doc3,
      same: before.top1 && after.top1 ? before.top1.chunk.n === after.top1.chunk.n : false,
    });
  }
}

const refusals = OFF_TOPIC.map((q) => {
  const before = beforeModule ? beforeModule.search(beforeIndex, q, { k: 3 }) : search(index, q, { k: 3, semantic: false });
  const after = search(index, q, { k: 3 });
  return { q, before: before.match, after: after.match, refusedBefore: before.match < COVERED, refusedAfter: after.match < COVERED };
});

const rate = (list) => (list.length ? list.filter(Boolean).length / list.length : 0);
const targets = rows.filter((r) => r.set === "target");
const controls = rows.filter((r) => r.set === "control");
const summary = {
  targets: {
    doc1Before: rate(targets.map((r) => r.beforeDoc1)),
    doc1After: rate(targets.map((r) => r.afterDoc1)),
    doc3Before: rate(targets.map((r) => r.beforeDoc3)),
    doc3After: rate(targets.map((r) => r.afterDoc3)),
    top1Before: rate(targets.map((r) => r.beforeOk)),
    top1After: rate(targets.map((r) => r.afterOk)),
    top3Before: rate(targets.map((r) => r.beforeTop3)),
    top3After: rate(targets.map((r) => r.afterTop3)),
    meanMatchBefore: targets.reduce((s, r) => s + r.beforeMatch, 0) / targets.length,
    meanMatchAfter: targets.reduce((s, r) => s + r.afterMatch, 0) / targets.length,
    answeredBefore: rate(targets.map((r) => r.beforeMatch >= COVERED)),
    answeredAfter: rate(targets.map((r) => r.afterMatch >= COVERED)),
  },
  controls: {
    doc1Before: rate(controls.map((r) => r.beforeDoc1)),
    doc1After: rate(controls.map((r) => r.afterDoc1)),
    doc3Before: rate(controls.map((r) => r.beforeDoc3)),
    doc3After: rate(controls.map((r) => r.afterDoc3)),
    top1Before: rate(controls.map((r) => r.beforeOk)),
    top1After: rate(controls.map((r) => r.afterOk)),
    top3Before: rate(controls.map((r) => r.beforeTop3)),
    top3After: rate(controls.map((r) => r.afterTop3)),
  },
  offTopic: {
    refusedBefore: rate(refusals.map((r) => r.refusedBefore)),
    refusedAfter: rate(refusals.map((r) => r.refusedAfter)),
  },
  regressions: rows.filter((r) => r.beforeOk && !r.afterOk).map((r) => r.q),
  fixed: rows.filter((r) => !r.beforeOk && r.afterOk).map((r) => r.q),
};

if (process.argv.includes("--markdown")) {
  const pct = (n) => `${Math.round(n * 100)}%`;
  const esc = (t) => String(t).replace(/\|/g, "\\|");
  const lines = [];
  lines.push("| # | question | before: passage it landed on | coverage | after: passage it landed on | coverage | right document, before -> after |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  rows.forEach((r, i) => {
    const doc = `${r.beforeDoc1 ? "yes" : "no"} -> ${r.afterDoc1 ? "yes" : "no"}`;
    const mark = !r.beforeDoc1 && r.afterDoc1 ? `**${doc}**` : doc;
    lines.push(`| ${i + 1} | ${esc(r.q)} | ${esc(r.before)} | ${r.beforeMatch.toFixed(2)} | ${esc(r.after)} | ${r.afterMatch.toFixed(2)} | ${mark} |`);
  });
  lines.push("");
  lines.push(`Targets: right document first ${pct(summary.targets.doc1Before)} -> ${pct(summary.targets.doc1After)}, right document in the top three ${pct(summary.targets.doc3Before)} -> ${pct(summary.targets.doc3After)}, exact section first ${pct(summary.targets.top1Before)} -> ${pct(summary.targets.top1After)}, answered instead of refused ${pct(summary.targets.answeredBefore)} -> ${pct(summary.targets.answeredAfter)}.`);
  lines.push(`Controls: right document first ${pct(summary.controls.doc1Before)} -> ${pct(summary.controls.doc1After)}, top three ${pct(summary.controls.doc3Before)} -> ${pct(summary.controls.doc3After)}, exact section first ${pct(summary.controls.top1Before)} -> ${pct(summary.controls.top1After)}.`);
  lines.push(`Off-topic questions refused: ${pct(summary.offTopic.refusedBefore)} -> ${pct(summary.offTopic.refusedAfter)}.`);
  lines.push("");
  lines.push("Off-topic set (must stay refused):");
  for (const r of refusals) lines.push(`- ${esc(r.q)}: ${r.before.toFixed(2)} -> ${r.after.toFixed(2)} ${r.refusedAfter ? "refused" : "ANSWERED - WRONG"}`);
  console.log(lines.join("\n"));
} else if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ summary, rows, refusals }, null, 1));
} else {
  for (const r of rows) {
    const mark = r.beforeOk === r.afterOk ? (r.afterOk ? "  ok  " : " miss ") : r.afterOk ? " FIX  " : " WORSE";
    console.log(`${mark} ${r.set.padEnd(7)} ${r.q}`);
    console.log(`        before ${r.beforeMatch.toFixed(2)}  ${r.before}`);
    console.log(`        after  ${r.afterMatch.toFixed(2)}  ${r.after}${r.same ? "   (same)" : ""}`);
  }
  console.log("\nrefusals (must stay under 0.34)");
  for (const r of refusals) console.log(`  ${r.refusedAfter ? "ok  " : "OPEN"} ${r.before.toFixed(2)} -> ${r.after.toFixed(2)}  ${r.q}`);
  console.log("\nsummary", JSON.stringify(summary, null, 1));
}
