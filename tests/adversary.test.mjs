// The second reviewer: the pass that tries to break the answer.
//
// Run: node tests/adversary.test.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, search } from "../js/kb.js";
import { challengeText, assumptionsFrom } from "../js/kb-adversary.js";
import { createState } from "../js/agent.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const KB = JSON.parse(fs.readFileSync(path.join(here, "..", "kb", "kb.json"), "utf8"));
const index = buildIndex(KB.documents, KB.glossary);
const shrinkageHits = search(index, "what is shrinkage", { k: 5 }).hits;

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

const passage = (text, section = "A section") => [{ chunk: { docTitle: "A document", section, text } }];

console.log("1. the exception the answer ignores");
{
  const hits = passage("Shrinkage is applied as a percentage of paid hours. It does not hold for fixed-cost activities, unless those hours are committed to a meeting or training calendar.");
  const answer = "Shrinkage always comes out of the paid hour, so a flat percentage is enough.";
  const out = challengeText(answer, { hits });
  ok("the exception is added to the answer", /except where the source says/.test(out.text), out.text);
  ok("the change is recorded", out.changes.some((c) => c.kind === "exception"));
  ok("the verdict says so", /named 1 exception/.test(out.line), out.line);
}

console.log("2. a figure that no sum backs");
{
  const hits = passage("Shrinkage is the part of scheduled time not spent handling contacts.");
  const answer = "Shrinkage is scheduled time that is not spent on contacts.\nAdding one agent improves coverage by 12 points.";
  const out = challengeText(answer, { hits, facts: [], question: "what is shrinkage" });
  ok("the uncosted sentence is gone", !out.text.includes("improves coverage by 12"), out.text);
  ok("the supported line stays", out.text.includes("scheduled time that is not spent"), out.text);
  ok("the change is recorded", out.changes.some((c) => c.kind === "figures"));
  ok("the verdict says a figure went", /dropped 1 figure/.test(out.line), out.line);
}

console.log("2b. a figure inside a worked sum is costed, and stays");
{
  const hits = passage("Paid headcount equals productive headcount divided by one minus shrinkage.");
  const answer = "Paid headcount equals productive headcount divided by one minus shrinkage.\nExample: 11 / 0.70 = 15.7 paid positions.";
  const out = challengeText(answer, { hits, facts: [11, 0.7, 15.7], question: "how many paid positions" });
  ok("the worked sum is left alone", out.text.includes("15.7"), out.text);
  ok("nothing was dropped", !out.changes.some((c) => c.kind === "figures"), JSON.stringify(out.changes));
}

console.log("3. an assumption it leans on without naming");
{
  const hits = passage("Shifts are built from a pattern and a start time.");
  const answer = "The plan comes to 56 shifts and 476 paid hours.\nIt uses a 9h shift pattern across the day.";
  const assumptions = [{ name: "shift length", value: "9h" }];
  const out = challengeText(answer, { hits, assumptions, facts: [56, 476] });
  ok("the assumption is named where it is used", /assuming shift length 9h/.test(out.text), out.text);
  ok("the change is recorded", out.changes.some((c) => c.kind === "assumption"));
  ok("the verdict says so", /named 1 assumption/.test(out.line), out.line);
}

console.log("4. a conclusion that outruns the evidence");
{
  const hits = passage("Occupancy above the cap pushes answer times up, because the queue has no slack.");
  const answer = "Adding one agent doubles the service level.";
  const out = challengeText(answer, { hits });
  ok("the claim is qualified, not deleted", /the shelf gives the direction, not the size/.test(out.text), out.text);
  ok("the change is recorded", out.changes.some((c) => c.kind === "overreach"));
  ok("the verdict says so", /qualified 1 conclusion/.test(out.line), out.line);
}

console.log("and the case that matters most: a correct answer is left alone");
{
  const answer = [
    "Shrinkage is scheduled time that does not go on contacts: breaks, meetings, training, coaching, and absence.",
    "",
    "**The detail**",
    "- List its parts separately - absence, breaks, training, meetings - so it can be argued and managed.",
    "- A productive requirement is turned into paid headcount by dividing: paid = productive / ((1 - shrinkage) x (1 - absence)).",
    "",
    "**Example:** 11 productive agents at 30% shrinkage become 11 / 0.70 = 15.7, so 16 paid positions.",
    "",
    "Source: COPC CX Standard 7.0: workforce management and metrics - Shrinkage (lost time)",
  ].join("\n");
  const out = challengeText(answer, { hits: shrinkageHits, question: "what is shrinkage", facts: [11, 30, 0.7, 15.7, 16] });
  ok("nothing was changed", out.text === answer.trim(), out.text.slice(0, 200));
  ok("it says it found nothing", /found nothing to change/.test(out.line), out.line);
  ok("it is reported as clean", out.ok === true);
}

console.log("the assumptions come from the parameters, not from a guess");
{
  const state = createState({});
  const a = assumptionsFrom(state);
  ok("there are assumptions to name", a.length >= 2, JSON.stringify(a));
  ok("each has a name and a value", a.every((x) => x.name && x.value != null));
}

console.log("Arabic gets an Arabic second pass");
{
  const hits = passage("Shrinkage is scheduled time that does not go on contacts.");
  const out = challengeText("Shrinkage always comes out of the paid hour.", { hits, lang: "ar" });
  ok("the verdict is Arabic", /[\u0600-\u06FF]/.test(out.line), out.line);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
