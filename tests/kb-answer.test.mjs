// The written answer, with no model in it: the three questions a planner asks,
// in English and in Arabic, each one structured, complete, and sourced.
//
// Run: node tests/kb-answer.test.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, search } from "../js/kb.js";
import { composeAnswer, renderAnswer } from "../js/kb-answer.js";
import { createState, knowledgeAnswer } from "../js/agent.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const KB = JSON.parse(fs.readFileSync(path.join(here, "..", "kb", "kb.json"), "utf8"));
const index = buildIndex(KB.documents, KB.glossary);

let pass = 0;
let fail = 0;
function ok(name, cond, extra = "") {
  if (cond) {
    pass++;
    console.log(`  ok  ${name}`);
  } else {
    fail++;
    console.log(`FAIL  ${name} ${extra}`);
  }
}

const state = createState({});
state.kbIndex = index;

const ask = (q) => knowledgeAnswer(state, q);

// The shape every written answer has to hold, in either language.
function checkShape(label, reply, { lang = "en" } = {}) {
  const lines = reply.split("\n").filter((l) => l.trim());
  ok(`${label}: has an answer line first`, lines.length > 0 && !/^[-*#]/.test(lines[0]), lines[0]);
  ok(`${label}: the answer line is one sentence`, (lines[0].match(/[.!?](\s|$)/g) || []).length === 1, lines[0]);
  ok(`${label}: has detail bullets`, (reply.match(/^- /gm) || []).length >= 2, `${(reply.match(/^- /gm) || []).length} bullets`);
  ok(`${label}: has an example with numbers`, /example|مثال/i.test(reply) && /\d/.test(reply.split(/example|مثال/i)[1] || ""), reply.slice(-260));
  ok(`${label}: has one source line at the end`, (reply.match(/^Source:|^المصدر:/gm) || []).length === 1, reply.slice(-160));
  ok(`${label}: the source line is short`, (reply.split("\n").pop() || "").length < 320, `${(reply.split("\n").pop() || "").length} chars`);
  ok(`${label}: names a document and a section`, / - .+/.test(reply.split("\n").pop() || ""));
  ok(`${label}: does not hand over a raw passage`, reply.length < 2200, `${reply.length} chars`);
  ok(`${label}: no placeholders or apologies`, !/lorem|TODO|as an AI|I cannot/i.test(reply));
  if (lang === "ar") ok(`${label}: is written in Arabic`, /[\u0600-\u06FF]/.test(reply.split("\n")[0]), reply.split("\n")[0]);
  else ok(`${label}: is written in English`, !/[\u0600-\u06FF]/.test(reply), reply.split("\n")[0]);
}

console.log("ASA against service level, in English");
{
  const out = ask("How is ASA different from service level?");
  checkShape("asa/sl", out.reply);
  ok("asa/sl: the answer line names both", /ASA/.test(out.reply.split("\n")[0]) && /service level/i.test(out.reply.split("\n")[0]));
  ok("asa/sl: it says what ASA is", /\*\*ASA:\*\*/.test(out.reply));
  ok("asa/sl: it says what service level is", /\*\*Service level:\*\*/.test(out.reply));
  ok("asa/sl: the example has both numbers", /19\.9/.test(out.reply) && /83\.1/.test(out.reply));
  ok("asa/sl: cites the standard", /COPC/.test(out.reply));
  ok("asa/sl: carries the passages for the page", out.passages.length > 0);
  console.log(out.reply);
}

console.log("\nshrinkage against absence, in Arabic");
{
  const out = ask("الفرق بين shrinkage وabsence");
  checkShape("shrinkage/absence", out.reply, { lang: "ar" });
  ok("shrinkage/absence: explains both terms", /\*\*Shrinkage:\*\*/.test(out.reply) && /\*\*Absence:\*\*/.test(out.reply));
  ok("shrinkage/absence: gives the uplift arithmetic", /0\.95|0\.70/.test(out.reply));
  ok("shrinkage/absence: the example ends at 17 paid positions", /17/.test(out.reply));
  console.log(out.reply);
}

console.log("\noccupancy against utilization, in Arabic");
{
  const out = ask("إيه الفرق بين occupancy وutilization؟");
  checkShape("occupancy/utilization", out.reply, { lang: "ar" });
  ok("occupancy/utilization: explains both terms", /\*\*Occupancy:\*\*/.test(out.reply) && /\*\*Utilization:\*\*/.test(out.reply));
  ok("occupancy/utilization: does not claim either is always higher", !/دايماً أعلى|always the (higher|larger)/i.test(out.reply));
  ok("occupancy/utilization: gives a case where occupancy is higher", /91%/.test(out.reply) && /occupancy أعلى|occupancy is higher/i.test(out.reply));
  ok("occupancy/utilization: gives a case where utilization is higher", /86%/.test(out.reply) && /utilization أعلى|utilization is higher/i.test(out.reply));
  ok("occupancy/utilization: both figures appear in the example", /75%/.test(out.reply) && /72%/.test(out.reply));
  console.log(out.reply);
}

console.log("\noccupancy on its own, in English");
{
  const out = ask("what is occupancy?");
  checkShape("occupancy", out.reply);
  ok("occupancy: the answer line defines it", /handle time/i.test(out.reply.split("\n")[0]));
  ok("occupancy: it is not just one passage", out.reply.split("\n").filter((l) => l.startsWith("- ")).length >= 2);
}

console.log("\nforecast accuracy, in English");
{
  const out = ask("how do I measure forecast accuracy?");
  checkShape("accuracy", out.reply);
  ok("accuracy: mentions WAPE", /WAPE/.test(out.reply));
}

console.log("\nwhat it must still refuse");
for (const q of ["what is the weather in Cairo tomorrow", "who won the world cup in 2018", "how do I write a python function"]) {
  const out = ask(q);
  ok(`refuses: ${q}`, out.covered === false && /not in the knowledge base/i.test(out.reply));
  ok(`refusal has no sources: ${q}`, out.passages.length === 0);
}

console.log("\nthe pieces");
{
  const composed = composeAnswer(index, index.glossary, "How is ASA different from service level?", []);
  ok("composes with no passages at all when the glossary covers it", !!composed && composed.lead.length > 30);
  ok("marks the language", composed.lang === "en");
  const rendered = renderAnswer(composed);
  ok("renders markdown the page can show", /\*\*/.test(rendered) && /^Source:/m.test(rendered));
  const none = composeAnswer(index, index.glossary, "zzz qqq", []);
  ok("returns nothing rather than inventing", none === null);
}

console.log("the example never repeats a bullet");
{
  const norm = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9%. ]+/g, " ").replace(/\s+/g, " ").trim();
  const overlap = (a, b) => {
    const ta = new Set(norm(a).split(" ").filter((w) => w.length > 2));
    const tb = new Set(norm(b).split(" ").filter((w) => w.length > 2));
    if (!ta.size || !tb.size) return 0;
    let shared = 0;
    for (const t of ta) if (tb.has(t)) shared += 1;
    return shared / Math.min(ta.size, tb.size);
  };
  // The one that shipped twice: the split shift explained as a bullet and again
  // under Example. Every composed answer is held to the same rule now.
  const questions = ["what are shift patterns?", "and the shifts?", "what is shrinkage", "what is adherence", "what is occupancy", "what is ASA", "how is ASA different from service level?"];
  for (const q of questions) {
    const hits = search(index, q, { k: 6 }).hits;
    const answer = composeAnswer(index, index.glossary, q, hits);
    if (!answer) continue;
    const lines = [answer.lead, ...answer.sections.flatMap((x) => x.lines)];
    const repeated = answer.example && lines.some((l) => overlap(l, answer.example) > 0.55);
    ok(`the example adds something: ${q}`, !repeated, answer.example.slice(0, 80));
  }

  // A document whose only numeric sentence is the same as its bullet: there is no
  // example to give, so the block must not appear at all.
  const thin = {
    id: "thin",
    title: "A thin document",
    publisher: "test",
    url: "https://example.org/thin",
    chunks: [
      {
        section: "Shrinkage example",
        text: "Shrinkage is scheduled time that does not go on contacts. A team of 11 productive agents at 30% shrinkage needs 11 / 0.70 = 15.7 paid positions, and that is the whole of it.",
      },
    ],
  };
  const thinIndex = buildIndex([thin], { terms: [], contrasts: [] });
  const thinHits = search(thinIndex, "shrinkage", { k: 3 }).hits;
  const thinAnswer = composeAnswer(thinIndex, { terms: [], contrasts: [] }, "shrinkage", thinHits);
  ok("with nothing new to say there is no example", !thinAnswer || thinAnswer.example === "", thinAnswer && thinAnswer.example);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
