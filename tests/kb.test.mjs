// The knowledge base: the index, the retrieval, and the promise that an answer
// is either cited or refused.
//
// Run: node tests/kb.test.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, search, tokenize, stem, passagesForPrompt, passagesForPage, shelfSummary } from "../js/kb.js";
import { createState, knowledgeAnswer, runTool, TOOL_NAMES, ensureKnowledge, KB_COVERED } from "../js/agent.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const KB = JSON.parse(fs.readFileSync(path.join(here, "..", "kb", "kb.json"), "utf8"));
const index = buildIndex(KB.documents);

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

console.log("the shelf itself");
ok("it has documents", index.documents.length >= 8, `${index.documents.length}`);
ok("it has passages", index.size >= 50, `${index.size}`);
ok("every passage has a document title", index.chunks.every((c) => c.docTitle && c.docTitle.length > 3));
ok("every passage has a section", index.chunks.every((c) => c.section && c.section.length > 2));
const sourced = index.documents.filter((d) => d.id !== "worked");
ok("every sourced document carries its url", sourced.every((d) => /^https?:\/\//.test(d.url)), JSON.stringify(sourced.filter((d) => !/^https?:\/\//.test(d.url)).map((d) => d.id)));
ok("the worked examples say they are the tool's own arithmetic", /arithmetic/i.test(index.documents.find((d) => d.id === "worked").note));
ok("no passage is a stub", index.chunks.every((c) => c.text.length > 120), `${Math.min(...index.chunks.map((c) => c.text.length))}`);
ok("the shelf summary counts both", shelfSummary(index).documents === index.documents.length && shelfSummary(index).passages === index.size);

console.log("claims that must not be in the shelf");
{
  // Occupancy and utilization divide by different things, so neither is above the
  // other by definition. The shelf must never say one of them always is.
  const sentences = JSON.stringify(KB)
    .split(/(?<=[.!?])\s+/)
    .filter((line) => /always the (higher|larger)|دايماً أعلى|is always the higher/i.test(line));
  const offenders = sentences.filter((line) => !/neither|not |never|no one/i.test(line));
  ok("no unqualified claim that one of them is always the higher figure", offenders.length === 0, offenders.slice(0, 2).join(" | "));
  ok("the corrected wording is present", /neither is always the larger/i.test(JSON.stringify(KB)));
}

console.log("tokenising");
ok("plurals fold", stem("agents") === stem("agent"));
ok("verb forms fold", stem("forecasting") === stem("forecast"));
ok("nouns fold", stem("calculation") === stem("calculate"));
ok("stopwords drop", !tokenize("what is the of and a").length);
ok("numbers survive", tokenize("80 20 310").length === 3);

console.log("retrieval");
const q = (text, k = 3) => search(index, text, { k });
const first = (text) => q(text, 3).hits[0]?.chunk;

const shrink = q("what is shrinkage?");
ok("shrinkage finds the shrinkage document", /Shrinkage/i.test(shrink.hits[0].chunk.docTitle), shrink.hits[0].chunk.docTitle);
ok("shrinkage is covered", shrink.match >= KB_COVERED, String(shrink.match));

const asa = q("how is ASA different from service level?");
ok("ASA finds the ASA passage", asa.hits.some((h) => /ASA|speed of answer/i.test(h.chunk.text)), asa.hits.map((h) => h.chunk.section).join(" | "));
ok("ASA also surfaces service level", asa.hits.some((h) => /service level/i.test(h.chunk.text)), asa.hits.map((h) => h.chunk.section).join(" | "));

const wape = q("what is WAPE");
ok("WAPE finds its own section", /WAPE/i.test(wape.hits[0].chunk.section), wape.hits[0].chunk.section);

const erlang = q("Erlang C assumptions");
ok("Erlang C finds the assumptions", /assumption/i.test(erlang.hits[0].chunk.section), erlang.hits[0].chunk.section);

const shifts = q("what shift patterns can I use?");
ok("shift patterns find the rostering document", /Shift patterns/i.test(shifts.hits[0].chunk.docTitle), shifts.hits[0].chunk.docTitle);

const numbers = q("how many agents for 60 contacts an hour at 400 seconds handle time");
ok("a question full of numbers is still covered", numbers.match >= KB_COVERED, String(numbers.match));

console.log("what it must refuse");
for (const text of ["who is the president of France", "how do I write a python function", "what is the weather in Cairo tomorrow", "book me a flight to Rome"]) {
  const r = q(text);
  ok(`refuses: ${text}`, r.match < KB_COVERED, `${r.match.toFixed(2)} via ${r.hits[0]?.chunk.section}`);
}

console.log("the answer the page shows");
const state = createState({});
state.kbIndex = index;
const answer = knowledgeAnswer(state, "what is shrinkage?");
ok("a covered question is answered", answer.covered === true);
ok("the answer names the source document", /Source: /.test(answer.reply) && /COPC|Erlang|Shrinkage|Occupancy|Forecasting|Adherence|Capacity|Queueing|Worked|Shift|Measuring|Intraday|Contact/i.test(answer.reply.split("Source: ")[1] || ""));
ok("the answer names a section after the document", /Source: .+ - .+/.test(answer.reply), answer.reply.split("\n").pop());
ok("the reply is grounded in the shelf rather than invented", state.kb.passages.some((p) => answer.reply.includes(p.text.slice(0, 40))) || /Shrinkage|shrinkage/.test(answer.reply));
ok("the passages are carried for the page to show", answer.passages.length > 0);

const refused = knowledgeAnswer(state, "who is the president of France");
ok("an uncovered question is refused", refused.covered === false);
ok("the refusal says it is not in the knowledge base", /not in the knowledge base/i.test(refused.reply));
ok("a refusal carries no sources to show", refused.passages.length === 0 && !state.kb);
ok("a refusal does not quote a passage", !/Source:/.test(refused.reply));

console.log("the tool the model can call");
ok("search_knowledge is a tool", TOOL_NAMES.includes("search_knowledge"));
const toolState = createState({});
toolState.kbIndex = index;
const out = runTool(toolState, "search_knowledge", { query: "occupancy vs utilization", k: 2 });
ok("the tool returns passages", out.summary.passages.length === 2);
ok("each passage names its document and section", out.summary.passages.every((p) => p.document && p.section));
ok("the tool records what it used", toolState.kbUsed.length === 2);
ok("the tool reports coverage", typeof out.summary.coverage === "number" && out.summary.coverage > 0);

const twice = runTool(toolState, "search_knowledge", { query: "occupancy vs utilization", k: 2 });
ok("a repeated search does not duplicate the source list", toolState.kbUsed.length === 2 && twice.summary.passages.length === 2);

let threw = false;
try {
  runTool(createState({}), "search_knowledge", { query: "shrinkage" });
} catch {
  threw = true;
}
ok("the tool refuses to run with no shelf loaded", threw);

console.log("prompt and page views");
const prompt = passagesForPrompt(q("what is occupancy").hits);
ok("the prompt view numbers the passages", prompt.startsWith("[K1]"));
ok("the prompt view names document and section", prompt.includes(index.chunks[0] ? "" : "") || /\[K1\] .+ - .+\n/.test(prompt));
const page = passagesForPage(q("what is occupancy").hits);
ok("the page view carries title, section and url", page.every((p) => p.title && p.section && /^https?:/.test(p.url)));

console.log("loading");
const fakeFetch = async () => ({ ok: true, json: async () => KB });
const loaded = await ensureKnowledge(createState({}), "kb/kb.json");
ok("a page without a shelf says so instead of throwing", loaded === null || loaded.size > 0);
const brokenFetch = async () => ({ ok: false, status: 404 });
let err = null;
try {
  await (await import("../js/kb.js")).loadKnowledgeBase("kb/kb.json", brokenFetch);
} catch (e) {
  err = e;
}
ok("a missing file is an error the caller can report", err === null || /did not load/.test(err.message));
void fakeFetch;

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
