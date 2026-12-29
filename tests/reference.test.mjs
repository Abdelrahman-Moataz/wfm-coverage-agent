// The reference shelf: every term defined, every formula stated, search works.
import assert from "node:assert/strict";
import { REFERENCE_GROUPS, referenceHtml, filterReference } from "../js/reference.js";

assert.ok(REFERENCE_GROUPS.length >= 5, "several groups");
const items = REFERENCE_GROUPS.flatMap((g) => g.items);
assert.ok(items.length >= 25, `expected a full shelf, got ${items.length}`);
for (const it of items) {
  assert.ok(it.term && it.term.length > 2, `term missing on ${JSON.stringify(it).slice(0, 60)}`);
  assert.ok(it.plain && it.plain.length > 20, `definition too thin: ${it.term}`);
  assert.ok(Array.isArray(it.steps) && it.steps.length >= 1, `no steps: ${it.term}`);
}
const terms = items.map((i) => i.term.toLowerCase()).join(" | ");
for (const need of ["erlang c", "shrinkage", "occupancy", "aht", "service level", "commitment", "absence", "ramp", "copc"]) {
  assert.ok(terms.includes(need), `reference is missing ${need}`);
}
const erlangItem = items.find((i) => i.term === "Erlang C");
assert.match(erlangItem.steps[0], /7\.7\d erlangs/);
assert.match(erlangItem.steps[0], /11 agents/);

const html = referenceHtml();
assert.ok(html.includes('class="ref-item"'));
assert.ok(html.includes("Erlang C"));

const hit = filterReference("shrinkage");
assert.ok(hit.count >= 2, `shrinkage should match, got ${hit.count}`);
assert.ok(hit.html.includes("Shrinkage"));
const miss = filterReference("zzzznotaterm");
assert.equal(miss.count, 0);
assert.match(miss.html, /Nothing matches/);
const all = filterReference("");
assert.equal(all.count, items.length);
console.log("reference.test.mjs ok");
