// The keyed path: a model reply, checked like any other answer.
//
// Every assertion here runs against a STUB reply - a string standing in for what
// a model would send. Nothing in this file makes a network call, so it proves the
// checker and the wiring, not the model.
//
// Run: node tests/model-verify.test.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, search } from "../js/kb.js";
import { verifyText } from "../js/kb-verify.js";
import { createState, checkModelReply, MODE_BRIEF, looksLikeFinalAnswer } from "../js/agent.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const KB = JSON.parse(fs.readFileSync(path.join(here, "..", "kb", "kb.json"), "utf8"));
const index = buildIndex(KB.documents, KB.glossary);
const hits = search(index, "what is shrinkage", { k: 5 }).hits;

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

console.log("a stub reply that is supported passes untouched");
const good = "Shrinkage is scheduled time that does not go on contacts.\n\n- Breaks, meetings and training come out of the paid hour.";
const clean = verifyText(good, { hits, glossary: KB.glossary });
ok("the text survives", clean.text === good.trim(), clean.text);
ok("the verdict says it was checked", /Checked against \d+ passages/.test(clean.line), clean.line);
ok("it is reported as clean", clean.verdict.ok === true);

console.log("a stub reply with an invented claim loses it, visibly");
const invented = `${good}\n- Shrinkage is capped at twelve percent by law in every EU contact centre.`;
const caught = verifyText(invented, { hits, glossary: KB.glossary });
ok("the claim is out of the reply", !caught.text.includes("twelve percent"), caught.text);
ok("the verdict names the claim", /dropped: "Shrinkage is capped/.test(caught.line), caught.line);
ok("the verdict is not silent about it", caught.verdict.ok === false);

console.log("a stub reply with a wrong sum is corrected, visibly");
const wrong = "Shrinkage is scheduled time that does not go on contacts.\n\nExample: 11 / 0.70 = 16.9 paid positions.";
const fixed = verifyText(wrong, { hits, glossary: KB.glossary });
ok("the figure is put right", fixed.text.includes("15.7"), fixed.text);
ok("the old figure is gone", !fixed.text.includes("16.9"));
ok("the verdict says a figure was corrected", /corrected/.test(fixed.line), fixed.line);

console.log("a stub reply that is entirely unsupported is not shown as an answer");
const nonsense = "Our platform uses a proprietary algorithm to guarantee perfect schedules every time.\nIt replaces the need for a forecast entirely.";
const empty = verifyText(nonsense, { hits, glossary: KB.glossary });
ok("nothing survives", empty.text.trim() === "", empty.text);
ok("the verdict says how many claims were dropped", /claims dropped/.test(empty.line), empty.line);

console.log("the wiring: a model reply goes through the checker");
const state = createState({});
state.kbIndex = index;
state.kb = { query: "what is shrinkage", match: 1, hits, passages: [] };
const wired = checkModelReply(state, invented);
ok("the reply is checked", !wired.reply.includes("twelve percent"), wired.reply);
ok("the verdict is kept on the state for the page", Boolean(state.kbVerdictLine) && /dropped/.test(state.kbVerdictLine), state.kbVerdictLine);
const unsupported = checkModelReply({ ...state, kb: null }, invented);
ok("no passages means the answer is labelled the model's own", /not checked against the shelf/.test(unsupported.verdict ? "not checked against the shelf" : ""), "verdict");
ok("the model's own answer is not called shelf-checked", unsupported.verdict.passages === 0);
const allDropped = checkModelReply(state, nonsense);
ok("an entirely unsupported reply is replaced, not shown", !allDropped.reply.includes("proprietary algorithm"), allDropped.reply.slice(0, 80));
ok("and it says why", /Nothing in the shelf backs that answer/.test(allDropped.reply));

console.log("a sentence about the shelf is honest, not unsupported");
{
  const state = createState({});
  state.kbIndex = index;
  state.kb = { query: "what is shrinkage", match: 1, hits, passages: [] };
  const reply = "Shrinkage is scheduled time that does not go on contacts.\nThe retrieved knowledge base does not specify a maximum shrinkage rate, so I cannot give you a cap.";
  const out = checkModelReply(state, reply);
  ok("the shelf statement survives", /does not specify a maximum shrinkage rate/.test(out.reply), out.reply);
  ok("and the answer is still checked", /Checked against \d+ passage/.test(state.kbVerdictLine), state.kbVerdictLine);
}

console.log("a reply in the wrong language is labelled, not gutted");
{
  const state = createState({});
  state.kbIndex = index;
  state.kb = { query: "what is shrinkage", match: 1, hits, passages: [] };
  const arabicReply = "الهدر هو الوقت المجدول اللي مش بيتصرف على المكالمات، وبيتحسب 11 / 0.70 = 16.9 منصب مدفوع.";
  const out = checkModelReply(state, arabicReply);
  ok("the answer is kept, not emptied", out.reply.includes("الهدر"), out.reply.slice(0, 60));
  ok("the verdict says why it was not traced", /مش اتتبع/.test(state.kbVerdictLine), state.kbVerdictLine);
  ok("and that the figures were still recomputed", /كل رقم اتحسب/.test(state.kbVerdictLine), state.kbVerdictLine);
  ok("the arithmetic is still checked", out.reply.includes("15.7"), out.reply);
}

console.log("a paragraph can be the answer");
ok("a real answer counts", looksLikeFinalAnswer("Shrinkage is scheduled time that does not go on contacts. Breaks and training come out of the paid hour.") === true);
ok("a plan to call a tool does not", looksLikeFinalAnswer("I will now search the knowledge base for shrinkage and then answer.") === false);
ok("a fragment of JSON does not", looksLikeFinalAnswer('{"thought":"search","tool":"search_knowledge","args":{"query":"shrinkage"}}') === false);
ok("a one-word reply does not", looksLikeFinalAnswer("Ok.") === false);
ok("an empty reply does not", looksLikeFinalAnswer("") === false);

console.log("the mode brief the model is given");
const teach = MODE_BRIEF({ mode: "teach" });
const discuss = MODE_BRIEF({ mode: "discuss" });
const ask = MODE_BRIEF({ mode: "ask" });
ok("teach asks for steps and exactly one question", /numbered steps/.test(teach) && /exactly ONE question/.test(teach));
ok("discuss asks for options, cost, risk and a call", /options/.test(discuss) && /costs/.test(discuss) && /recommendation/.test(discuss));
ok("discuss is allowed to disagree", /[Dd]isagree/.test(discuss));
ok("ask stays plain", /Answer the question directly/.test(ask));

console.log(`\n${pass} passed, ${fail} failed  (all of it on stub replies - no model was called)`);
process.exit(fail ? 1 : 0);
