// The meaning layer: two questions about the same thing are the same question,
// whichever words they use, and in either language.
//
// Run: node tests/kb-semantic.test.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, search } from "../js/kb.js";
import { analyzeText, foldAr, foldEn, OBJECTS, INTENTS } from "../js/kb-semantic.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const KB = JSON.parse(fs.readFileSync(path.join(here, "..", "kb", "kb.json"), "utf8"));
const index = buildIndex(KB.documents, KB.glossary);
const COVERED = 0.34;

let pass = 0;
let fail = 0;
function ok(name, cond, extra = "") {
  if (cond) {
    pass++;
    console.log(`  ok  ${name}`);
  } else {
    fail++;
    // A failing assertion sets the exit code at the moment it fails, not at the
    // end of the file: an assertion that runs after the file's own `process.exit`
    // check - in an async block, or in a section added below it - used to print
    // FAIL and still exit 0, which is how a broken harness reports a green run.
    process.exitCode = 1;
    console.log(`FAIL  ${name} ${extra}`);
  }
}

console.log("a question and its paraphrase are the same question");
{
  const a = analyzeText("what brings shrinkage down");
  const b = analyzeText("how do I lower shrinkage");
  const c = analyzeText("إزاي أقلل الـ shrinkage");
  ok("the English question names shrinkage", a.objects.has("shrinkage"), [...a.objects].join(","));
  ok("it is read as a request to reduce something", a.intents.has("reduce"), [...a.intents].join(","));
  ok("its paraphrase is read the same way", b.intents.has("reduce") && b.objects.has("shrinkage"), `${[...b.objects]} / ${[...b.intents]}`);
  ok("and so is the Arabic one, with the term in Latin script", c.intents.has("reduce") && c.objects.has("shrinkage"), `${[...c.objects]} / ${[...c.intents]}`);
}

console.log("an Arabic sentence reaches the English concept");
{
  const ar = analyzeText("إزاي أقلل الغياب");
  ok("absence is recognised in Arabic", ar.objects.has("absence"), [...ar.objects].join(","));
  ok("reduce is recognised in Arabic", ar.objects.size && ar.intents.has("reduce"), [...ar.intents].join(","));
  const en = analyzeText("how do I reduce absence");
  ok("the English version of the same question names the same concepts", [...en.objects].every((o) => ar.objects.has(o)) && [...en.intents].every((i) => ar.intents.has(i)), `${[...en.objects]} vs ${[...ar.objects]}`);
}

console.log("folding");
ok("the article does not make two words of one", foldAr("الغياب") === foldAr("غياب"));
ok("a plural folds onto its singular", foldAr("الموظفين") === foldAr("موظف"));
ok("an inflection folds onto its stem", foldEn("reducing") === foldEn("reduce") && foldEn("reduces") === foldEn("reduce"));

console.log("a question that is not about this shelf carries no concept");
for (const q of ["who is the president of France", "how do I bake sourdough bread", "what is the capital of Japan", "how do I learn to play the guitar"]) {
  ok(`no concept in: ${q}`, analyzeText(q).objects.size === 0, [...analyzeText(q).objects].join(","));
}

console.log("the lexicon itself");
ok("it covers the shelf's subjects", OBJECTS.length >= 40, String(OBJECTS.length));
ok("every concept has English surface forms", OBJECTS.every((o) => o.en && o.en.length));
ok("every concept has a strength", OBJECTS.every((o) => o.strength > 0 && o.strength <= 1));
ok("no concept is defined twice", new Set(OBJECTS.map((o) => o.id)).size === OBJECTS.length);
ok("every intent has English surface forms", INTENTS.every((i) => i.en && i.en.length));

// Twenty questions that the words alone miss or land badly. Each names the
// documents that answer it; landing anywhere in one of them is a correct
// retrieval, and the exact section is checked separately by the eval script.
const TARGETS = [
  ["what brings shrinkage down", ["shrinkage", "shrinkage-arith"]],
  ["how do I lower shrinkage", ["shrinkage", "shrinkage-arith"]],
  ["إزاي أقلل الـ shrinkage", ["shrinkage", "shrinkage-arith"]],
  ["how do I reduce absence", ["absence", "shrinkage"]],
  ["الغياب بيزيد في الشتا أعمل ايه", ["absence", "ops-seasonality"]],
  ["when do people quit most", ["attrition"]],
  ["how do I keep people from leaving", ["attrition", "fairness"]],
  ["إمتى أحتاج أعين ناس جديدة", ["hiring", "capacity"]],
  ["what's a good number for cost per contact", ["metrics-cost"]],
  ["أقلل تكلفة الشغل إزاي", ["metrics-cost", "sl-cost", "budget"]],
  ["how do I handle Ramadan hours", ["ops-seasonality", "headcount"]],
  ["what happens if AHT goes up 10 percent", ["erlang-detail", "sl-cost", "erlang", "copc-wfm"]],
  ["people are burning out on nights", ["wellbeing", "working-time-law"]],
  ["how many days off do people need", ["working-time-law", "headcount"]],
  ["what is the effect of a bad forecast on cost", ["sl-cost", "budget"]],
  ["how do I report performance to the client", ["ops-reporting", "metrics-delivery", "daily-call"]],
  // Fixed on 31 Dec: a question about how many people are needed leads with the
  // requirement passage rather than with a passage about the interval.
  ["عايز أعرف أحسب محتاج كام موظف في الساعة", ["copc-wfm", "capacity", "erlang", "headcount"]],
];
for (const [q, docs] of TARGETS) {
  const r = search(index, q, { k: 3 });
  const landed = r.hits.slice(0, 3).some((h) => docs.includes(h.chunk.docId));
  ok(`lands in the right document: ${q}`, landed, r.hits.map((h) => h.chunk.docId).join(" | "));
  ok(`and is answered rather than refused: ${q}`, r.match >= COVERED, String(r.match.toFixed(2)));
}

// Known gaps, kept here so they are measured rather than forgotten: the concept
// is recognised, the question is answered, but the passage that leads is in a
// neighbouring document. Each needs its own lexicon work, not a bigger weight.
const KNOWN_GAPS = [
  ["how many people should I hire next quarter", "the hiring plan and the ramp document compete"],
  ["what's a fair way to split weekends and nights", "a strong lexical match on 'split' beats the fairness concept"],
  ["إزاي أعرف إن الفوركاست بتاعي غلط", "Arabic coverage is still partial: a translated passage about governance now outranks the untranslated accuracy ones"],
  ["why does my service level swing every day", "same cause in English: the translated budget and occupancy passages now carry more concept weight than the untranslated variance ones, and the right passage is fourth"],
];
for (const [q, why] of KNOWN_GAPS) {
  const r = search(index, q, { k: 3 });
  ok(`known gap, still answered: ${q}`, r.match >= COVERED, `${r.match.toFixed(2)} - ${why}`);
}

console.log("the questions that worked on the words alone still work");
const CONTROLS = [
  ["what is shrinkage?", "shrinkage"],
  ["how is ASA different from service level?", "copc-wfm"],
  ["what is WAPE", "accuracy"],
  ["Erlang C assumptions", "erlang"],
  ["what shift patterns can I use?", "rostering"],
  ["why is attrition measured in heads", "attrition"],
  ["what is the Kingman approximation", "queueing"],
  ["what is the square root staffing rule", "staffing-models"],
  ["how many chats can one agent handle at once", "chat-concurrency"],
  ["how do I clear a backlog of emails", "email-backlog"],
];
for (const [q, doc] of CONTROLS) {
  const r = search(index, q, { k: 3 });
  ok(`still first: ${q}`, r.hits[0] && r.hits[0].chunk.docId === doc, r.hits[0] && r.hits[0].chunk.docId);
}

console.log("off-topic questions are still refused, in both languages");
for (const q of [
  "who is the president of France",
  "how do I write a python function",
  "what is the weather in Cairo tomorrow",
  "book me a flight to Rome",
  "how do I bake sourdough bread",
  "what is the capital of Japan",
  "how do I learn to play the guitar",
  "how much does a laptop cost",
  "who won the match yesterday",
  "إزاي أطبخ كشري",
]) {
  const r = search(index, q, { k: 3 });
  ok(`refused: ${q}`, r.match < COVERED, `${r.match.toFixed(2)} via ${r.hits[0]?.chunk.section}`);
}

console.log("the meaning layer can be turned off, and the words alone are what is left");
{
  const withMeaning = search(index, "what brings shrinkage down", { k: 3 });
  const withoutMeaning = search(index, "what brings shrinkage down", { k: 3, semantic: false });
  ok("off, the question is refused", withoutMeaning.match < COVERED, String(withoutMeaning.match.toFixed(2)));
  ok("on, it is answered", withMeaning.match >= COVERED, String(withMeaning.match.toFixed(2)));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
