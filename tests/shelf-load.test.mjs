// Loading the shelf: a manifest and its parts, and what happens when one is missing.
//
// Run: node tests/shelf-load.test.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadKnowledgeBase, search, shelfSummary, setKnowledgeBase } from "../js/kb.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const KB = JSON.parse(fs.readFileSync(path.join(here, "..", "kb", "kb.json"), "utf8"));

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

// A fetch that serves whatever the test puts in front of it, and 404s otherwise.
function fakeFetch(files) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const key = Object.keys(files).find((k) => url.endsWith(k));
    if (!key) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => files[key] };
  };
  fn.calls = calls;
  return fn;
}

const doc = (id, text) => ({ id, title: id, publisher: "test", url: "https://example.org", chunks: [{ section: "A section", text }] });
const manifest = {
  built: "2026-12-31",
  documents: 2,
  passages: 2,
  glossary: { terms: [], contrasts: [] },
  shards: [
    { id: "one", title: "One", file: "parts/one.json", documents: 1, passages: 1 },
    { id: "two", title: "Two", file: "parts/two.json", documents: 1, passages: 1 },
  ],
};

console.log("a manifest and its parts");
setKnowledgeBase(null);
{
  const fetchImpl = fakeFetch({
    "kb/manifest.json": manifest,
    "parts/one.json": { documents: [doc("a", "Shrinkage is scheduled time that does not go on contacts, and it is planned ahead of the day.")] },
    "parts/two.json": { documents: [doc("b", "Adherence is whether the agent was where the roster said, when it said so, to the minute.")] },
  });
  const index = await loadKnowledgeBase("kb/manifest.json", fetchImpl);
  ok("both parts are in the index", shelfSummary(index).documents === 2, String(shelfSummary(index).documents));
  ok("the manifest is fetched first", fetchImpl.calls[0].endsWith("manifest.json"), fetchImpl.calls[0]);
  ok("the parts are fetched relative to it", fetchImpl.calls.some((c) => c.endsWith("parts/one.json")), JSON.stringify(fetchImpl.calls));
  const found = search(index, "what is adherence", { k: 3 });
  ok("a question still finds its passage", found.hits.length > 0 && /roster said/.test(found.hits[0].chunk.text));
  ok("the shard list is kept for the page", Array.isArray(index.shards) && index.shards.length === 2);
}

console.log("a part that is missing is an error, not a silent half-shelf");
setKnowledgeBase(null);
{
  const fetchImpl = fakeFetch({ "kb/manifest.json": manifest, "parts/one.json": { documents: [doc("a", "x")] } });
  let threw = null;
  try {
    await loadKnowledgeBase("kb/manifest.json", fetchImpl);
  } catch (err) {
    threw = err;
  }
  ok("it throws", Boolean(threw), threw && threw.message);
  ok("and says which part", threw && /part two/.test(threw.message), threw && threw.message);
}

console.log("no manifest: the single file still loads");
setKnowledgeBase(null);
{
  const fetchImpl = fakeFetch({ "kb/kb.json": KB });
  const index = await loadKnowledgeBase("kb/manifest.json", fetchImpl);
  ok("the shelf is there", shelfSummary(index).documents === KB.documents.length, String(shelfSummary(index).documents));
  ok("it fell back to kb.json", fetchImpl.calls.some((c) => c.endsWith("kb.json")), JSON.stringify(fetchImpl.calls));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
