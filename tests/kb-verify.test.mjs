// The check that stands between a composed answer and the screen.
//
// Run: node tests/kb-verify.test.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, search } from "../js/kb.js";
import { composeAnswer } from "../js/kb-answer.js";
import {
  evaluateExpression,
  findEquations,
  checkArithmetic,
  supportFrom,
  traceLine,
  verifyAnswer,
  verdictText,
} from "../js/kb-verify.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const KB = JSON.parse(fs.readFileSync(path.join(here, "..", "kb", "kb.json"), "utf8"));
const index = buildIndex(KB.documents);
const glossary = KB.glossary;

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

console.log("the arithmetic it can read");
ok("works a division", Math.abs(evaluateExpression("11 / 0.70") - 15.714) < 0.01);
ok("works brackets", Math.abs(evaluateExpression("11 / (0.70 * 0.95)") - 16.541) < 0.01);
ok("keeps precedence", evaluateExpression("2 + 3 * 4") === 14);
ok("takes a times sign", evaluateExpression("56 × 9") === 504);
ok("refuses nonsense", (() => { try { evaluateExpression("11 / "); return false; } catch { return true; } })());

console.log("finding the sums in an answer");
const good = findEquations("paid = 11 / 0.70 = 15.7, so 16 positions");
ok("finds one equation", good.length === 1, JSON.stringify(good));
ok("a right sum passes", good[0].ok === true);
const bad = findEquations("paid = 11 / 0.70 = 16.9");
ok("a wrong sum is caught", bad.length === 1 && bad[0].ok === false);
ok("percentages are left alone", findEquations("80% of 100 = 80").length === 0);
ok("a bare figure is not a sum", findEquations("coverage 100% and 56 shifts").length === 0);

console.log("correcting a wrong figure");
const fixed = checkArithmetic("11 / 0.70 = 16.9 and that is the answer");
ok("the text carries the right number", fixed.text.includes("= 15.7"), fixed.text);
ok("the wrong one is gone", !fixed.text.includes("16.9"));
ok("the correction is recorded", fixed.corrections.length === 1 && fixed.corrections[0].right === "15.7");

console.log("tracing a line to a passage");
const hits = search(index, "what is shrinkage", { k: 6 }).hits;
const support = supportFrom(hits, glossary);
const fromPassage = traceLine(hits[0].chunk.text.split(/(?<=[.!?])\s+/)[0], support);
ok("a line from a passage traces", fromPassage.score > 0.8, String(fromPassage.score));
const invented = traceLine("Shrinkage must by law stay under twelve percent in every European contact centre.", support);
ok("an invented line does not trace", invented.score < 0.45, String(invented.score));

console.log("a real answer passes its own check");
const composed = composeAnswer(index, glossary, "what is shrinkage", hits);
const checked = verifyAnswer(composed, { hits, glossary });
ok("the answer is verified", checked.verdict.ok === true, checked.line);
ok("the verdict names the passages", /Checked against \d+ passage/.test(checked.line), checked.line);
ok("the shape is kept", checked.result.lead === composed.lead && Array.isArray(checked.result.sections));
ok("the example survives", Boolean(checked.result.example) === Boolean(composed.example));

console.log("an invented claim is caught and named");
const tampered = {
  ...composed,
  sections: [{ heading: "The detail", lines: [...composed.sections[0].lines, "Shrinkage must by law stay under twelve percent in every European contact centre."] }],
};
const caught = verifyAnswer(tampered, { hits, glossary });
ok("it is not ok", caught.verdict.ok === false);
ok("the claim is named", caught.verdict.unconfirmed.length === 1, JSON.stringify(caught.verdict.unconfirmed));
ok("the verdict says so", /could not be confirmed/.test(caught.line), caught.line);
ok("the claim is out of the answer", !JSON.stringify(caught.result.sections).includes("twelve percent"));

console.log("a wrong figure blocks the answer and is put right");
const wrongSum = { ...composed, example: "11 productive agents at 30% shrinkage become 11 / 0.70 = 16.9, so 17 positions." };
const fixedAnswer = verifyAnswer(wrongSum, { hits, glossary });
ok("the sum is corrected", fixedAnswer.result.example.includes("15.7"), fixedAnswer.result.example);
ok("the verdict says a figure was corrected", /corrected/.test(fixedAnswer.line), fixedAnswer.line);
ok("it is not reported as clean", fixedAnswer.verdict.ok === false);

console.log("the verdict speaks the language of the answer");
const arabic = verifyAnswer({ ...composed, lang: "ar" }, { hits, glossary });
ok("an Arabic answer gets an Arabic verdict", /[\u0600-\u06FF]/.test(arabic.line), arabic.line);
ok("the verdict text function agrees", verdictText(composed && arabic.verdict).length > 5);

console.log("an answer with no passages is not presented as checked");
const bare = verifyAnswer({ lang: "en", lead: "Something about shrinkage.", sections: [], example: "", sources: [] }, { hits: [], glossary });
ok("it says nothing backs it", /Nothing in the shelf|could not be confirmed/.test(bare.line), bare.line);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
