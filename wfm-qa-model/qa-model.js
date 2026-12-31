// The trained workforce/operations model, run in the browser or in node.
//
// It is a router and a quote: the question is scored against every passage in
// the shelf, the winning passage is returned with its document and section, and
// the passage's own sentences are the answer. Nothing is generated, so nothing
// can be invented; when no passage scores high enough the model says the shelf
// does not cover it.
//
// Usage in the browser:
//   import { loadModel } from "./qa-model.js";
//   const model = await loadModel("./qa-model.json");
//   model.answer("How do I work out paid headcount from shrinkage?");
//
// Usage in node:
//   import { loadModel } from "./qa-model.js";
//   const model = await loadModel("./qa-model.json", { fs: true });
//   console.log(model.answer("ازاي احسب paid headcount؟"));

const TOKEN_RE = /[a-z0-9%]+|[\u0600-\u06FF]+/g;
const AR_RE = /[\u0600-\u06FF]/;

const STOP = new Set(`a an and are as at be been being but by can could did do does for from had has have
how i if in into is it its me my no not of on or other our out over same she should so some such
than that the their them then there these they this those to too under up very was we were what
when where which while who why will with would you your about after all also any because before
between both each few more most much must may might shall no nor only own per via
في من على عن اللي اللي هو هي ان أن إن او أو مع كان كانت يكون ده دي دا كده يعني ازاي إزاي ايه إيه
هو ايه ليه لماذا لما عشان علشان لكن بس ولا ثم قد كل بعض غير بين عند عندنا منه فيها فيه`.split(/\s+/));

export function tokens(text) {
  const out = [];
  const low = String(text || "").toLowerCase();
  let m;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(low))) {
    let t = m[0];
    if (STOP.has(t) || t.length < 2) continue;
    if (AR_RE.test(t) || t.length < 3 || /^\d+$/.test(t)) {
      out.push(t);
      continue;
    }
    for (const suf of ["ies", "es", "s", "ing", "ed"]) {
      if (t.length > suf.length + 3 && t.endsWith(suf)) {
        t = t.slice(0, -suf.length);
        break;
      }
    }
    out.push(t);
  }
  return out;
}

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9\u0600-\u06FF ]+/g, " ").trim();
const QUOTED = /'([^']{3,120})'/g;

function counter(list) {
  const c = new Map();
  for (const t of list) c.set(t, (c.get(t) || 0) + 1);
  return c;
}

class BM25 {
  constructor(docs, k1 = 1.2, b = 0.75) {
    this.docs = docs;
    this.k1 = k1;
    this.b = b;
    this.N = docs.length;
    let total = 0;
    for (const d of docs) for (const v of d.values()) total += v;
    this.avg = total / Math.max(1, this.N) || 1;
    const df = new Map();
    for (const d of docs) for (const t of d.keys()) df.set(t, (df.get(t) || 0) + 1);
    this.idf = new Map();
    for (const [t, n] of df) this.idf.set(t, Math.log(1 + (this.N - n + 0.5) / (n + 0.5)));
    this.defaultIdf = Math.log(1 + (this.N + 0.5) / 0.5);
  }
  top(qTokens, k) {
    const out = [];
    for (let i = 0; i < this.N; i++) out.push([this.score(qTokens, i), i]);
    out.sort((a, b) => b[0] - a[0]);
    return out.slice(0, k);
  }

  score(qTokens, i) {
    const d = this.docs[i];
    let dl = 0;
    for (const v of d.values()) dl += v;
    if (!dl) dl = 1;
    let s = 0;
    for (const t of qTokens) {
      const f = d.get(t) || 0;
      if (!f) continue;
      const idf = this.idf.get(t) ?? this.defaultIdf;
      s += (idf * f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * dl) / this.avg));
    }
    return s;
  }
}

function longestCommonPhrase(q, p) {
  const qw = q.split(/\s+/).filter(Boolean);
  const pw = p.split(/\s+/).filter(Boolean);
  if (!qw.length || !pw.length) return 0;
  const grams = new Set();
  for (let n = 1; n <= Math.min(6, qw.length); n++) {
    for (let i = 0; i + n <= qw.length; i++) grams.add(qw.slice(i, i + n).join(" "));
  }
  for (let n = 6; n > 0; n--) {
    for (let i = 0; i + n <= pw.length; i++) {
      if (grams.has(pw.slice(i, i + n).join(" "))) return n;
    }
  }
  return 0;
}

function features(q, qTokens, passage, bm25Body, bm25Head, i, idf) {
  const body = bm25Body.score(qTokens, i);
  const head = bm25Head.score(qTokens, i);
  const qset = new Set(qTokens);
  const pset = new Set(passage.tokens);
  let inter = 0;
  for (const t of qset) if (pset.has(t)) inter++;
  const overlap = inter / (qset.size || 1);
  const phrase = longestCommonPhrase(q.toLowerCase(), passage.text.toLowerCase());
  let quoted = 0;
  QUOTED.lastIndex = 0;
  let m;
  while ((m = QUOTED.exec(q))) {
    if (norm(m[1]) && norm(passage.section).includes(norm(m[1]))) {
      quoted = 1;
      break;
    }
  }
  let totalIdf = 0;
  for (const t of qset) totalIdf += idf.get(t) ?? 1;
  if (!totalIdf) totalIdf = 1;
  let covered = 0;
  let rarest = 0;
  for (const t of qset) {
    if (!pset.has(t)) continue;
    const w = idf.get(t) ?? 1;
    covered += w;
    if (w > rarest) rarest = w;
  }
  covered /= totalIdf;
  const secTokens = new Set(tokens(passage.section));
  const titleTokens = new Set(tokens(passage.doc_title));
  let secHits = 0;
  let titleHits = 0;
  for (const t of qset) {
    if (secTokens.has(t)) secHits++;
    if (titleTokens.has(t)) titleHits++;
  }
  const first = new Set(tokens(passage.sentences[0] || ""));
  let firstRare = 0;
  for (const t of qset) if (first.has(t)) firstRare += idf.get(t) ?? 1;
  firstRare /= totalIdf;
  return [
    1,
    Math.log1p(body),
    Math.log1p(head),
    overlap,
    Math.min(phrase, 6) / 6,
    quoted,
    covered,
    Math.min(rarest / 6, 1),
    secHits / (qset.size || 1),
    titleHits / (qset.size || 1),
    firstRare,
  ];
}

// ------------------------------------------------------- comparison questions
//
// "What is the difference between X and Y" is how a planner frames most of what
// they ask, in both languages. Answering one side and leaving the other in
// "also close" is a wrong answer to the question that was asked, so a
// comparison is detected and both sides are answered.

const CMP_RES = [
  /الفرق بين (.+?) (?:و|ولا|و بين) (.+?)[\s؟?]*$/,
  /(.+?)\s+ولا\s+(.+?)[\s؟?]*$/,
  /(?:أحسن|أفضل|افضل|أهم) (.+?) (?:ولا|و|عن) (.+?)[\s؟?]*$/,
  /difference between (.+?) and (.+?)[\s?]*$/i,
  /(.+?)\s+(?:vs\.?|versus)\s+(.+?)[\s?]*$/i,
  /compare (.+?) (?:and|with|to) (.+?)[\s?]*$/i,
  /which is (?:better|right|correct)[,:]?\s*(.+?) or (.+?)[\s?]*$/i,
  /(.+?)\s+or\s+(.+?)\s*[-–:]\s*(?:which|what)/i,
];

const CMP_HINT = /difference between|versus|\bvs\.?\b|compare|which is better|which is right|الفرق بين|\bولا\b|أحسن|أفضل|افضل/i;

const LEAD = /^(?:الـ|ال|the|a|an)\s+/i;

function cleanSide(s) {
  return String(s || "")
    .replace(/["'“”]/g, "")
    .replace(/[?؟.]+$/g, "")
    .replace(LEAD, "")
    .trim();
}

function sidesOf(question) {
  const q = String(question || "").trim();
  if (!CMP_HINT.test(q)) return null;
  for (const re of CMP_RES) {
    const m = q.match(re);
    if (m) {
      const a = cleanSide(m[1]);
      const b = cleanSide(m[2]);
      if (a && b && a.length > 1 && b.length > 1 && a.toLowerCase() !== b.toLowerCase()) return [a, b];
    }
  }
  return null;
}

function termForSide(side, terms) {
  const s = norm(side);
  if (!s) return null;
  let best = null;
  for (const t of terms) {
    for (const k of [t.label, ...(t.keys || [])]) {
      const kk = norm(k);
      if (!kk || kk.length < 2) continue;
      if (s === kk || s.includes(kk)) {
        const score = kk.length;
        if (!best || score > best.score) best = { score, term: t };
      }
    }
  }
  return best ? best.term : null;
}

// ------------------------------------------------------------- formula blocks
//
// A formula inside an Arabic line is reordered by the browser's right-to-left
// handling, and a formula that displays as its own negation is a wrong answer,
// not a cosmetic one. So a formula is cut out of the text flow and returned as
// its own block, which the page sets left to right on its own line.

const STOPW = new Set(`a an and are as at be but by for from has have in into is it its of on or
that the their them then there these they this to was were what when which will with would you your
so if not no than that's it's we our us do does did can could should must may might also just
more most such only own same very each few both any all some because before after between under over
paid positions productive requirement hours hour day week month agents agent people person per`.split(/\s+/));

const TOK = /\n+|\s+|[\u0600-\u06FF]+|[A-Za-z][A-Za-z'’\-]*|\d[\d.,]*|[=÷×+\-−/*()\[\]]|%/g;

function formulaSpans(text) {
  const toks = [];
  let m;
  TOK.lastIndex = 0;
  while ((m = TOK.exec(text))) {
    if (/^\n/.test(m[0])) { toks.push({ t: "\n", start: m.index, end: m.index + 1 }); continue; }
    if (/^\s+$/.test(m[0])) continue;
    toks.push({ t: m[0], start: m.index, end: m.index + m[0].length });
  }
  const isNum = (t) => /^\d[\d.,]*$/.test(t);
  const isOp = (t) => /^[=÷×+\-−/*]$/.test(t) || t === "x";
  const isBr = (t) => /^[()\[\]]$/.test(t);
  const isIdent = (t) => /^[A-Za-z]/.test(t) && !STOPW.has(t.toLowerCase()) && t !== "x";
  // Arabic words break a span: a formula never crosses the prose around it.
  const ok = (t) => t !== "\n" && !AR_RE.test(t)
    && (isNum(t) || isOp(t) || isBr(t) || isIdent(t) || t === "%");
  const strong = (t) => /^[=÷×−]$/.test(t) || t === "+" || t === "-" || t === "/" || t === "x";

  const spans = [];
  let i = 0;
  while (i < toks.length) {
    if (!ok(toks[i].t)) { i++; continue; }
    let j = i;
    while (j + 1 < toks.length && ok(toks[j + 1].t)) j++;
    const seg = toks.slice(i, j + 1);
    const nums = seg.filter((x) => isNum(x.t)).length;
    // a spaced operator with a number on both sides, or an explicit = ÷ × −
    const hasOp = seg.some((x, k) => {
      if (!strong(x.t)) return false;
      if (/^[=÷×−]$/.test(x.t)) return true;      // explicit arithmetic
      // "/" and "x" only count when they are set off by spaces: "80/20" is a
      // term, "11 / (0.70 x 0.95)" is a calculation.
      const spaced = text[x.start - 1] === " " && text[x.end] === " ";
      if (!spaced) return false;
      const prev = seg[k - 1], next = seg[k + 1];
      return Boolean((prev && isNum(prev.t)) || (next && isNum(next.t)));
    });
    const raw = text.slice(toks[i].start, toks[j].end);
    const balanced = (raw.match(/\(/g) || []).length === (raw.match(/\)/g) || []).length;
    if (nums >= 2 && hasOp && seg.length >= 3 && balanced && !/[:;]/.test(raw)) {
      // A span that opens with an operator is the tail of an expression whose
      // head is in Arabic words ("... = المطلوب الفعلي ÷ (...)"): leave the
      // operator with the prose and lift only the bracketed arithmetic, so what
      // goes on the formula line is a complete expression, not a fragment.
      let k = i;
      while (k <= j && isOp(toks[k].t)) k++;
      if (k <= j) spans.push({ start: toks[k].start, end: toks[j].end });
    }
    i = j + 1;
  }
  return spans;
}

export function blocksOf(text) {
  // English prose is already left to right: a formula line adds nothing and
  // breaks the paragraph. This is for Arabic, where a formula inside the line
  // is reordered and can read as a different expression.
  if (!AR_RE.test(String(text || ""))) return [{ type: "text", text: String(text || "") }];
  const spans = formulaSpans(String(text || ""));
  if (!spans.length) return [{ type: "text", text: String(text || "") }];
  const out = [];
  let pos = 0;
  for (const s of spans) {
    const before = text.slice(pos, s.start).trim();
    if (before) out.push({ type: "text", text: before });
    const f = text.slice(s.start, s.end).trim().replace(/[.,;:]+$/, "");
    if (f) out.push({ type: "formula", text: f });
    pos = s.end;
  }
  const rest = text.slice(pos).trim();
  if (rest) out.push({ type: "text", text: rest });
  // Punctuation that follows a formula belongs to the end of the formula line,
  // not to a line of its own.
  for (let i = 1; i < out.length; i++) {
    if (out[i].type !== "text" || out[i - 1].type !== "formula") continue;
    const m = out[i].text.match(/^([.,;:]+)\s*/);
    if (!m) continue;
    out[i - 1].text = out[i - 1].text.replace(/[.,;:]+$/, "") + m[1];
    out[i].text = out[i].text.slice(m[0].length);
  }
  // A line that opens with punctuation after a formula block reads as a stray
  // mark at the edge of the card: drop the mark, keep the words.
  for (let i = 1; i < out.length; i++) {
    if (out[i].type === "text" && out[i - 1].type === "formula") {
      out[i].text = out[i].text.replace(/^[.,;:،؛\s]+/, "");
    }
  }
  // a block of nothing but punctuation is noise between two real blocks
  return out.filter((b) => b.type === "formula" || !/^[.,;:،؛\s]+$/.test(b.text));
}

export async function loadModel(url, opts = {}) {
  let data;
  if (opts.fs) {
    const { readFile } = await import("node:fs/promises");
    data = JSON.parse(await readFile(url, "utf8"));
  } else {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`the model did not load (${res.status})`);
    data = await res.json();
  }
  if (data.format !== "wfm-qa-model/1") throw new Error(`unknown model format: ${data.format}`);

  const passages = data.passages.map((p) => ({
    ...p,
    text: p.sentences.join(" "),
    tokens: tokens(p.sentences.join(" ") + " " + (p.sentences_ar || "") + " " + p.section + " " + p.doc_title),
  }));
  const bm25Body = new BM25(passages.map((p) => counter(p.tokens)));
  const bm25Head = new BM25(passages.map((p) => counter(tokens(p.section + " " + p.doc_title))));
  const w = data.router.weights;
  const vocab = new Set();
  for (const p of passages) for (const t of p.tokens) vocab.add(t);
  const idf = bm25Body.idf;

  function scoreAll(question) {
    const qTokens = tokens(question);
    const scored = passages.map((p, i) => ({
      i,
      s: features(question, qTokens, p, bm25Body, bm25Head, i, idf).reduce((a, x, j) => a + x * w[j], 0),
    }));
    scored.sort((a, b) => b.s - a.s);
    return scored;
  }

  // Below this the shelf has nothing close enough, and the honest answer is
  // that it does not cover the question. Set from the weakest correct match on
  // the development slice, with a floor so a lucky short question cannot pass.
  const abstainOov = opts.abstainOov ?? data.router.abstain_oov ?? 0.45;
  const abstainMargin = opts.abstainMargin ?? data.router.abstain_margin ?? 3;
  const abstainCoverage = opts.abstainCoverage ?? data.router.abstain_coverage ?? 0.5;

  const terms = data.glossary?.terms || [];
  const contrasts = data.glossary?.contrasts || [];

  function contrastFor(a, b) {
    const ta = termForSide(a, terms);
    const tb = termForSide(b, terms);
    if (!ta || !tb || ta.id === tb.id) return null;
    return contrasts.find((c) => (c.a === ta.id && c.b === tb.id) || (c.b === ta.id && c.a === tb.id)) || null;
  }

  // The best passage for one side of a comparison: the question's own score
  // plus that side's terms, restricted to passages that actually contain them.
  function passageForSide(side, question, qTokens) {
    const sTokens = tokens(side);
    if (!sTokens.length) return null;
    let best = null;
    for (let i = 0; i < passages.length; i++) {
      const p = passages[i];
      const pset = new Set(p.tokens);
      let hit = 0;
      for (const t of sTokens) if (pset.has(t)) hit += idf.get(t) ?? 1;
      if (!hit) continue;
      const base = features(question, qTokens, p, bm25Body, bm25Head, i, idf).reduce((a, x, j) => a + x * w[j], 0);
      const own = features(side, sTokens, p, bm25Body, bm25Head, i, idf).reduce((a, x, j) => a + x * w[j], 0);
      const score = base + own;
      if (!best || score > best.score) best = { i, score };
    }
    return best;
  }

  // Two things decide whether the shelf can answer at all.
  //
  // margin: how far the winner stands above the shelf average. Dividing by the
  // spread of the scores was tried and is wrong - an off-topic question whose
  // scores are all near zero has a tiny spread, so its winner looks like a huge
  // outlier and every such question came back "covered".
  //
  // oov: the share of the question's words that the shelf does not contain at
  // all. A question about the capital of France, or about last night's match,
  // is made of words the shelf never uses, and that is the signal that it is
  // outside the shelf rather than badly worded inside it.
  function marginOf(scored) {
    if (!scored.length) return 0;
    const vals = scored.map((x) => x.s);
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    return scored[0].s - mean;
  }

  // How much of the question the winning passage itself accounts for: the share
  // of the question's rare words that actually appear in that passage. One
  // shared word out of five is not a match, and this is the number that says so.
  function coverageOf(question, passage) {
    const qTokens = [...new Set(tokens(question))];
    if (!qTokens.length) return 0;
    const pset = new Set(passage.tokens);
    let total = 0;
    let hit = 0;
    for (const t of qTokens) {
      const w = idf.get(t) ?? 1;
      total += w;
      if (pset.has(t)) hit += w;
    }
    return total ? hit / total : 0;
  }

  // The coverage classifier: trained on the covered questions against the
  // uncovered ones. It is what decides whether the shelf can answer at all.
  const covW = data.coverage?.weights || null;
  const domainTerms = data.coverage?.domain_terms || [];

  function coverageFeatures(question, passage) {
    const qTokens = [...new Set(tokens(question))];
    if (!qTokens.length) return [1, 0, 0, 0, 0, 0, 0, 0];
    const pset = new Set(passage.tokens);
    let total = 0, hit = 0, known = 0, maxMatched = 0, maxUnmatched = 0, rareUnmatched = 0;
    for (const t of qTokens) {
      const w = idf.get(t) ?? 1;
      total += w;
      if (pset.has(t)) {
        hit += w; known++;
        if (w > maxMatched) maxMatched = w;
      } else {
        if (w > maxUnmatched) maxUnmatched = w;
        if (w >= 3) rareUnmatched++;
      }
    }
    const cover = total ? hit / total : 0;
    const oov = 1 - known / qTokens.length;
    const low = " " + question.toLowerCase() + " ";
    const hasDomain = domainTerms.some((t) => new RegExp(`(?<![a-z])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z])`).test(low)) ? 1 : 0;
    return [1, oov, cover, maxMatched / 10, maxUnmatched / 10, hasDomain, known / qTokens.length, rareUnmatched / 3];
  }

  function coverageProbability(question) {
    if (!covW) return 1;
    const qt = tokens(question);
    if (!qt.length) return 0;
    const topI = bm25Body.top(qt, 1)[0]?.[1];
    const x = coverageFeatures(question, passages[topI]);
    const z = x.reduce((a, v, i) => a + v * covW[i], 0);
    return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
  }

  function oovOf(question) {
    const qTokens = tokens(question);
    if (!qTokens.length) return 1;
    let known = 0;
    for (const t of qTokens) if (vocab.has(t)) known++;
    return 1 - known / qTokens.length;
  }

  function answer(question, opts2 = {}) {
    const top = opts2.top ?? 3;
    const rtl = AR_RE.test(question);
    const sides = sidesOf(question);

    if (sides) {
      const c = contrastFor(sides[0], sides[1]);
      if (c) {
        const text = (rtl ? c.ar : c.en) || c.en;
        const example = (rtl ? c.exampleAr : c.exampleEn) || "";
        // The citation names every section the answer actually came from: the
        // contrast, and each side's own section when that is a different one.
        const ta = termForSide(sides[0], terms);
        const tb = termForSide(sides[1], terms);
        const sections = [c.section, ta?.section, tb?.section].filter(Boolean);
        const uniq = [...new Set(sections)];
        return {
          covered: true,
          compare: true,
          contrast: c.id,
          cards: [{
            answer: text + (example ? "\n\n" + example : ""),
            blocks: blocksOf(text + (example ? "\n\n" + example : "")),
            foreign: rtl && !AR_RE.test(text),
            source: { document: c.doc_title, section: uniq.join("; "), url: "" },
            score: null,
            match: null,
            side: null,
          }],
          message: null,
        };
      }
      const qTokens = tokens(question);
      const cards = [];
      const wantsArabic = AR_RE.test(question);
      const seen = new Set();
      for (const side of sides) {
        const best = passageForSide(side, question, qTokens);
        if (!best || seen.has(best.i)) continue;
        seen.add(best.i);
        const p = passages[best.i];
        cards.push({
          answer: p.sentences.join(" "),
          blocks: blocksOf(p.sentences.join(" ")),
          foreign: wantsArabic && !AR_RE.test(p.sentences.join(" ")),
          source: { document: p.doc_title, section: p.section, url: p.url },
          score: Number(best.score.toFixed(3)),
          match: Math.round(100 * (1 - oovOf(sides[0] + " " + sides[1]))),
          side,
        });
      }
      if (cards.length === 0) {
        // neither side found: fall through to the ordinary answer
      } else {
        const note = cards.length === 1
          ? (rtl ? "المصادر بتجاوب على الاتنين من نفس المقطع." : "The shelf answers both sides from the same passage.")
          : (rtl ? "المصادر بتجاوب كل طرف من مقطع مختلف، وكل واحد بمصدره."
                 : "The shelf answers each side from a different passage, cited separately.");
        return { covered: true, compare: true, cards, message: note };
      }
    }

    const scored = scoreAll(question);
    const best = scored[0];
    const margin = marginOf(scored);
    const oov = oovOf(question);
    const cover = best ? coverageOf(question, passages[best.i]) : 0;
    const covProb = coverageProbability(question);
    if (!best || covProb < abstainCoverage) {
      return {
        covered: false,
        answer: null,
        message: AR_RE.test(question)
          ? "المصادر مش مغطية السؤال ده، ومش هخمّن."
          : "The shelf does not cover this, and I will not guess.",
        sources: [],
      };
    }
    const p = passages[best.i];
    const wantsArabic = AR_RE.test(question);
    const answerText = (wantsArabic && p.sentences_ar) ? p.sentences_ar : p.sentences.join(" ");
    const foreign = wantsArabic && !AR_RE.test(answerText);
    // The percentage on the page is the coverage probability, mapped so that
    // 50% sits exactly on the refusal line: below half, the shelf would not
    // have answered at all.
    const match = Math.round(100 / (1 + Math.exp(-(covProb - abstainCoverage) / 0.08)));
    return {
      covered: true,
      foreign,
      match,
      margin: Number(margin.toFixed(2)),
      oov: Number(oov.toFixed(2)),
      coverage: Number(cover.toFixed(2)),
      covered_p: Number(covProb.toFixed(2)),
      score: Number(best.s.toFixed(3)),
      answer: answerText,
      blocks: blocksOf(answerText),
      source: { document: p.doc_title, section: p.section, url: p.url },
      also: scored.slice(1, top).map(({ i, s }) => ({
        document: passages[i].doc_title,
        section: passages[i].section,
        score: Number(s.toFixed(3)),
      })),
    };
  }

  function evaluate(pairs) {
    let top1 = 0;
    for (const p of pairs) {
      const scored = scoreAll(p.question);
      if (scored.length && passages[scored[0].i].id === p.passage_id) top1++;
    }
    return { n: pairs.length, top1: Number(((100 * top1) / (pairs.length || 1)).toFixed(1)) };
  }

  return {
    format: data.format,
    built: data.built,
    shelf: data.shelf,
    metrics: data.metrics,
    passages,
    answer,
    scoreAll,
    evaluate,
    abstainCoverage,
    coverageProbability,
    probe: (q) => {
      const sc = scoreAll(q);
      const b = sc[0];
      return { top: passages[b.i].section, margin: Number(marginOf(sc).toFixed(2)),
               oov: Number(oovOf(q).toFixed(2)), coverage: Number(coverageOf(q, passages[b.i]).toFixed(2)),
               p_covered: Number(coverageProbability(q).toFixed(2)) };
    },
  };
}
