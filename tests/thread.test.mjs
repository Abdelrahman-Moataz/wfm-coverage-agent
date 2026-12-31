// The thread, the lesson and the decision: what makes it a conversation.
//
// Run: node tests/thread.test.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, search } from "../js/kb.js";
import {
  MODE,
  detectMode,
  createThread,
  pushTurn,
  saveThread,
  loadThread,
  isFollowUp,
  resolveFollowUp,
  buildLesson,
  lessonReply,
  gradeCheck,
  feedbackReply,
  buildDecision,
  decisionReply,
  knowledgeTurn,
  stripModeWords,
} from "../js/thread.js";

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

console.log("which mode a question is in");
ok("teach me Erlang C is a lesson", detectMode("teach me Erlang C") === MODE.teach);
ok("walk me through shrinkage is a lesson", detectMode("walk me through shrinkage") === MODE.teach);
ok("an Arabic lesson ask is a lesson", detectMode("اشرحلي Erlang C") === MODE.teach);
ok("what is ASA is just a question", detectMode("what is ASA") === MODE.ask);
ok("what is shrinkage is just a question", detectMode("what is shrinkage") === MODE.ask);
ok("should we add agents is a decision", detectMode("should we add five agents next week?") === MODE.discuss);
ok("what would you do is a decision", detectMode("what would you do about the shortfall?") === MODE.discuss);
ok("just answer it turns the lesson off", detectMode("just answer it") === MODE.ask);

console.log("the words that say how, not what");
ok("teach me is taken out of the query", stripModeWords("teach me shrinkage") === "shrinkage", stripModeWords("teach me shrinkage"));
ok("should we is taken out", stripModeWords("should we add five agents?") === "add five agents?", stripModeWords("should we add five agents?"));
ok("a plain question is left alone", stripModeWords("what is shrinkage") === "what is shrinkage");

console.log("follow-ups borrow the subject, and nothing else");
const thread = createThread();
pushTurn(thread, { role: "user", text: "what is shrinkage", subject: { label: "shrinkage", terms: ["shrinkage"] } });
ok("and the shifts is a follow-up", isFollowUp("and the shifts?", thread) === true);
const resolved = resolveFollowUp("and the shifts?", thread);
ok("it carries shrinkage into the query", /shrinkage/.test(resolved.query) && /shifts/.test(resolved.query), resolved.query);
ok("it says what it borrowed", resolved.borrowed && resolved.borrowed.label === "shrinkage");
ok("a fresh question is not a follow-up", isFollowUp("what is ASA", thread) === false);
ok("a fresh question is left alone", resolveFollowUp("what is ASA", thread).query === "what is ASA");
const empty = createThread();
ok("no subject, no borrowing", resolveFollowUp("and the shifts?", empty).borrowed === null);

console.log("the thread survives a reload and can be cleared");
const store = {
  data: {},
  getItem(k) { return this.data[k] ?? null; },
  setItem(k, v) { this.data[k] = String(v); },
};
saveThread(thread, store);
const back = loadThread(store);
ok("it comes back", back.turns.length === 1 && back.subject.label === "shrinkage");
ok("a broken store does not throw", loadThread({ getItem() { throw new Error("nope"); } }).turns.length === 0);

console.log("a lesson: steps, then exactly one question");
const hits = search(index, "what is shrinkage", { k: 6 }).hits;
const turn = knowledgeTurn({ question: "teach me shrinkage", index, hits, glossary, thread });
ok("it is a lesson turn", turn.mode === MODE.teach);
ok("it has steps", turn.lesson.steps.length >= 2, String(turn.lesson.steps.length));
ok("it has one check", Boolean(turn.lesson.check));
ok("the check is arithmetic from the shelf example", turn.lesson.check.kind === "number", turn.lesson.check.kind);
ok("the check hides the answer", turn.lesson.check.prompt.includes("= ?"), turn.lesson.check.prompt);
ok("the expected answer is the shelf's own figure", Math.abs(turn.lesson.check.expected - 15.7) < 0.11, String(turn.lesson.check.expected));
ok("the reply reads as a lesson", /Step by step/.test(turn.reply) && /Your turn/.test(turn.reply));
ok("the lesson is verified too", /Checked against/.test(turn.verdictLine), turn.verdictLine);

console.log("grading his answer to the check");
ok("the right figure is right", gradeCheck(turn.lesson.check, "15.7").verdict === "right");
ok("a rounding slip is close, not wrong", gradeCheck(turn.lesson.check, "15.9").verdict === "close");
ok("a wrong figure is wrong", gradeCheck(turn.lesson.check, "20").verdict === "wrong");
ok("no figure at all is unclear", gradeCheck(turn.lesson.check, "i think it goes up").verdict === "unclear");
ok("right has a short confirmation", /right/i.test(feedbackReply(turn.lesson, { verdict: "right" })));
ok("wrong says what it should have been", feedbackReply(turn.lesson, { verdict: "wrong" }).includes("15.7"));

console.log("words instead of numbers");
const wordCheck = { kind: "words", expected: ["scheduled", "time", "contacts"] };
ok("the idea in his words passes", gradeCheck(wordCheck, "time that is scheduled but not on contacts").verdict === "right");
ok("a blank answer does not", gradeCheck(wordCheck, "no idea").verdict === "wrong");

console.log("a decision: options, cost, risk, a call");
const facts = { coverage: 100, peakFte: 33, paidHours: 476, shortHours: 0, overHours: 157 };
const decision = buildDecision({ question: "should we add five agents?", hits, facts });
ok("there are options", decision.options.length === 2);
ok("each option carries a cost", decision.options.every((o) => o.cost.length > 3));
ok("the risk names the paid hours", decision.risks.some((r) => /157/.test(r)), JSON.stringify(decision.risks));
ok("it makes a call", Boolean(decision.call));
ok("the call is against adding", /do not add/i.test(decision.call), decision.call);
const rendered = decisionReply(decision);
ok("the reply has the heads", /The options/.test(rendered) && /The risk/.test(rendered) && /My call/.test(rendered));

console.log("a decision with no numbers says so");
const blind = buildDecision({ question: "should we add five agents?", hits: [], facts: null });
ok("it asks for the numbers", /plan's numbers/.test(blind.options[0].label) && /load the file/.test(blind.options[0].cost), blind.options[0].label);
ok("it says the shelf does not settle it", blind.open.length === 1);

console.log("the three modes all pass the check");
const ask = knowledgeTurn({ question: "what is shrinkage", index, hits, glossary, thread });
ok("ask mode answers plainly", ask.mode === MODE.ask && !/Step by step/.test(ask.reply));
ok("ask mode is verified", /Checked against/.test(ask.verdictLine), ask.verdictLine);
const disc = knowledgeTurn({ question: "should we add five agents?", index, hits, glossary, thread, facts });
ok("discuss mode lays out the decision", /My call/.test(disc.reply));
ok("discuss mode is verified", /Checked against/.test(disc.verdictLine), disc.verdictLine);
ok("discuss mode counts the plan's figures", /from your plan/.test(disc.verdictLine), disc.verdictLine);
ok("discuss mode does not lay a shelf answer on top", !/^Shrinkage is/.test(disc.reply), disc.reply.slice(0, 60));
const arabic = knowledgeTurn({ question: "اشرحلي shrinkage", index, hits, glossary, thread });
ok("an Arabic lesson is in Arabic", /خطوة بخطوة/.test(arabic.reply), arabic.reply.slice(0, 80));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
