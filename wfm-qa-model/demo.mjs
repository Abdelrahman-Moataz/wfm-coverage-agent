// Five questions through the model, from the folder it ships in.
//   node demo.mjs
import { loadModel } from "./qa-model.js";

const model = await loadModel("./qa-model.json", { fs: true });

const questions = [
  "How do I work out paid headcount from shrinkage?",
  "ازاي أحسب paid headcount من الـ shrinkage؟",
  "إيه الفرق بين Erlang C و Erlang B؟",
  "What does a 79% service level day tell me?",
  "مين كسب الماتش امبارح؟",
];

for (const q of questions) {
  const a = model.answer(q);
  console.log(`\nQ: ${q}`);
  if (!a.covered) {
    console.log("   refused: nothing in the shelf is close enough");
    continue;
  }
  // A comparison answers with cards (one per side, or one for a hand-written
  // contrast) and has no top-level source; a single answer has both.
  const cards = a.cards || [{ answer: a.answer, source: a.source, match: a.match, foreign: a.foreign }];
  if (a.compare) console.log(`   comparison, ${cards.length} card${cards.length > 1 ? "s" : ""}`);
  for (const c of cards) {
    console.log(`   ${c.source.document} - ${c.source.section}${c.match != null ? `  (match ${c.match}%)` : ""}`);
    console.log(`   ${c.answer.replace(/\s+/g, " ").slice(0, 200)}`);
  }
}
