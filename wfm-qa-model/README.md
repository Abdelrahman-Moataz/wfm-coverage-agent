# Workforce and operations model

One file, no server, no library. Ask it a question in English or Egyptian Arabic; it returns the shelf passage that answers it, with the document and section it came from, or says the shelf does not cover it.

## What is in here

- `qa-model.json` (the trained model) - the trained model: router weights, the passage index, the shelf's terms and hand-written contrasts, and its own score card.
- `qa-model.js` (19 KB) - the runtime: tokenising, BM25, the router, comparison handling, formula blocks. Browser or node, no dependencies.
- `index.html` (8 KB) - the page.
- `dataset.jsonl` (1.3 MB) - the 1,095 question/answer pairs it was trained on.
- `demo.mjs` - five questions through the model.

## Use it

```js
import { loadModel } from "./qa-model.js";
const model = await loadModel("./qa-model.json");                 // browser
// const model = await loadModel("./qa-model.json", { fs: true });  // node
console.log(model.answer("How do I work out paid headcount from shrinkage?"));
```

## What it does

1. Scores every passage with BM25, then re-ranks with weights trained to put the right passage above the ones a keyword search would offer.
2. Returns that passage's own sentences. It never writes new prose, so it cannot invent a fact.
3. A comparison question ("difference between X and Y", "X ولا Y") is answered on both sides: from the shelf's own hand-written contrast where one exists, otherwise two passages with a citation each.
4. A formula inside an Arabic answer is lifted onto its own left-to-right line, so the arithmetic is not reordered by the right-to-left layout.
5. An Arabic question that lands on one of the 72 translated passages is answered in Arabic; if it lands on an English-only passage it says so in one line instead of handing back English silently.
6. Below a match of 50% it refuses rather than answering.

## The shelf it was built on

73 documents, 461 passages, ten shards, fetched 31 Dec 2026. 72 passages carry an Egyptian-Arabic translation; the rest are English only, so an Arabic question about them is answered in English and labelled as such.

The model file reports four numbers, and they are four different things:

| field | value | what it counts |
| --- | --- | --- |
| documents | 73 | shelf documents |
| passages | 461 | shelf passages |
| glossary_entries | 31 | the shelf's 25 hand-written terms and 6 hand-written contrasts, which are answerable in their own right |
| indexed | 492 | 461 + 31: everything the model searches |

Nothing is counted twice. An earlier version of this README said 461 while the model file said 492; both were right about different things and the model file was labelling the index as the shelf. The four fields above replace that.

## Score card, and what the score does not prove

Measured on documents held out entirely from training - never seen, not one passage:

| slice | questions | right passage first | in the first three |
| --- | --- | --- | --- |
| held-out documents | 132 | 72.0% | 90.9% |
| English only | 66 | 83.3% | |
| Arabic only | 66 | 60.6% | |

The questions were generated from the same shelf the model answers from, so this measures "can it find the passage a question came from", not "can it answer a question a person actually asks". The reworded questions are the harder test: the same model scores 77.3% on half-templated wording and 72.0% on fully reworded wording, because a colleague's phrasing does not reuse the shelf's vocabulary. It is not a score on real questions and must not be quoted as one.

The Arabic number is the routing score, and it understates the experience: 72 passages carry an Arabic translation, and a question in Arabic that lands on one of them is answered in Arabic. What the 60.6% measures is whether an Arabic question finds its passage at all, and that is where the Arabic side is weakest, because the Arabic wording of a question and the Arabic wording of the passage were written by different hands.

## The refusal line

Refusal is a trained decision, not a threshold on the router score. A small classifier reads the question against the best passage it found - how much of the question's vocabulary the shelf actually contains, whether any domain term is present, how much of it is unmatched - and answers only when it thinks the shelf covers the question. The percentage on every answer is that probability, mapped so that 50% sits exactly on the line.

| setting shipped | rate |
| --- | --- |
| real questions answered (88 held-out questions) | 87.5% |
| off-topic questions refused (125 hand-written) | 80.0% |

The two move together: answering more means refusing less. At an earlier setting 98.9% of real questions were answered and only 15.5% of off-topic questions were refused, and a request to bake sourdough bread came back with a cited passage on Erlang B. That is the trade the current setting buys back.

The off-topic questions were written by hand, not generated from the shelf, so the refusal rate is the more trustworthy of the two numbers; the 87.5% is measured on generated questions and is optimistic in the same way the routing score is.

**Known limit.** The refusal classifier works on the question as a whole. A question that is off-topic but shares one strong domain word ("shrinkage" in a question about a shop's window display) can still be answered with a cited passage. Nothing in the shelf's vocabulary can settle that case; it needs real user questions as negatives, which is the next thing to collect.

**Known limit, Arabic formulas.** When the shelf's own Arabic sentence mixes arithmetic and prose in one clause (a formula with Arabic words inside it), the formula cannot be lifted onto its own line without breaking the sentence, so it stays inline and the right-to-left layout can move a symbol to the other end of the line. Every other formula is lifted. The page's example chips were chosen to avoid the case rather than to hide it; it is visible if you ask "إزاي أطلع الـ paid hours من الـ FTE؟".
