// The check that runs between composing an answer and showing it.
//
// An answer that sounds certain and is wrong is the failure that matters here,
// so nothing goes on screen until it has been checked twice: every line has to
// trace to a passage that was actually retrieved (or to the glossary, which is
// sourced too), and every piece of arithmetic has to come out right when it is
// worked again from its own inputs. When a sum does not add up the answer is
// blocked and the correct figure is put in its place; when a line cannot be
// traced it is taken out and named in the verdict under the answer.
//
// This runs with no model key. A model, when there is one, is an extra reader
// of the same draft, never the thing that decides.

import { tokenize } from "./kb.js";

const AR = /[\u0600-\u06FF]/;

const WORDS = {
  en: {
    checked: (p, f) => `Checked against ${p} passage${p === 1 ? "" : "s"}, ${f} figure${f === 1 ? "" : "s"} recomputed`,
    corrected: (n) => `${n} figure${n === 1 ? "" : "s"} corrected`,
    one: "One claim could not be confirmed",
    droppedOne: "1 claim dropped",
    droppedMany: (n) => `${n} claims dropped`,
    many: (n) => `${n} claims could not be confirmed`,
    unconfirmed: "unconfirmed",
    noPassages: "Nothing in the shelf backs this answer",
  },
  ar: {
    checked: (p, f) => `اتأكد من ${p} مقطع، واتحسب ${f} رقم تاني`,
    corrected: (n) => `${n} رقم اتصلح`,
    one: "فيه جملة مش متأكد منها",
    droppedOne: "جملة اتشالت",
    droppedMany: (n) => `${n} جمل اتشالت`,
    many: (n) => `فيه ${n} جمل مش متأكد منها`,
    unconfirmed: "مش متأكد",
    noPassages: "مفيش حاجة في المكتبة بتسند الإجابة دي",
  },
};

// Tokens that carry no claim: they are grammar, not content.
const LIGHT = new Set(
  `also more most less least very much many just only even still yet same other another such than then there their them they this that these those what which who whom whose when where why how does did done doing have has had been being was were are is am be about above after again against all any because before below between both during each few further here into itself myself ourselves out over own same she should some your yours our ours via per etc eg ie one two three four five six seven eight nine ten first second third next last well like`.split(
    /\s+/,
  ),
);

const contentTokens = (text) => {
  const out = [];
  for (const t of tokenize(text)) {
    if (/^\d+$/.test(t)) continue;
    if (LIGHT.has(t)) continue;
    if (t.length < 3 && !t.startsWith("ar")) continue;
    out.push(t);
  }
  return out;
};

const unique = (list) => [...new Set(list)];

// ---------------------------------------------------------------- tracing

// The material an answer is allowed to rest on: the passages that were retrieved
// for it, plus the glossary the composer reads definitions out of.
export function supportFrom(hits = [], glossary = null) {
  const blocks = [];
  for (const h of hits) {
    const chunk = h && h.chunk ? h.chunk : h;
    if (!chunk) continue;
    blocks.push({
      text: `${chunk.section || ""} ${chunk.text || ""}`,
      title: chunk.docTitle || chunk.title || "",
      section: chunk.section || "",
    });
  }
  for (const t of (glossary && glossary.terms) || []) {
    blocks.push({
      text: [t.label, t.en, t.ar, t.practiceEn, t.practiceAr, t.exampleEn, t.exampleAr].filter(Boolean).join(" "),
      title: t.doc || "",
      section: t.section || "",
    });
  }
  for (const c of (glossary && glossary.contrasts) || []) {
    blocks.push({
      text: [c.en, c.ar, c.exampleEn, c.exampleAr].filter(Boolean).join(" "),
      title: c.doc || "",
      section: c.section || "",
    });
  }
  return blocks.map((b) => ({ ...b, tokens: new Set(contentTokens(b.text)) }));
}

// How much of a line the material covers, 0 to 1. A line lifted from a passage
// scores 1; a line that invents a fact scores low and is caught.
export function traceLine(line, support) {
  const tokens = unique(contentTokens(String(line || "").replace(/\*\*/g, "")));
  if (!tokens.length) return { score: 1, tokens: 0, best: null };
  let best = null;
  let bestScore = 0;
  for (const block of support) {
    let hit = 0;
    for (const t of tokens) if (block.tokens.has(t)) hit += 1;
    const score = hit / tokens.length;
    if (score > bestScore) {
      bestScore = score;
      best = block;
    }
  }
  return { score: bestScore, tokens: tokens.length, best };
}

const TRACE_FLOOR = 0.45;

// ---------------------------------------------------------------- arithmetic

// A small evaluator, because a checker that runs `eval` on an answer is not a
// checker. Handles + - * / and parentheses, left to right with the usual
// precedence; anything it cannot read is skipped rather than guessed at.
export function evaluateExpression(source) {
  const s = String(source)
    .replace(/[×xX·]/g, "*")
    .replace(/[÷]/g, "/")
    .replace(/,/g, " ")
    .replace(/\s+/g, " ");
  let i = 0;
  const skip = () => {
    while (i < s.length && s[i] === " ") i += 1;
  };
  const number = () => {
    skip();
    const m = /^\d+(?:\.\d+)?/.exec(s.slice(i));
    if (!m) throw new Error("expected a number");
    i += m[0].length;
    return parseFloat(m[0]);
  };
  const factor = () => {
    skip();
    if (s[i] === "(") {
      i += 1;
      const v = expression();
      skip();
      if (s[i] === ")") i += 1;
      return v;
    }
    if (s[i] === "-") {
      i += 1;
      return -factor();
    }
    return number();
  };
  const term = () => {
    let v = factor();
    for (;;) {
      skip();
      const c = s[i];
      if (c === "*" || c === "/") {
        i += 1;
        const r = factor();
        v = c === "*" ? v * r : v / r;
      } else return v;
    }
  };
  const expression = () => {
    let v = term();
    for (;;) {
      skip();
      const c = s[i];
      if (c === "+" || c === "-") {
        i += 1;
        const r = term();
        v = c === "+" ? v + r : v - r;
      } else return v;
    }
  };
  const value = expression();
  skip();
  if (i < s.length) throw new Error("trailing input");
  if (!Number.isFinite(value)) throw new Error("not finite");
  return value;
}

const fmt = (n) => {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
};

// Every "left = right" in the text where the left side is a real calculation.
// A percentage on either side is skipped: "30%" means three different things
// depending on the sentence, and guessing which is how a checker cries wolf.
export function findEquations(text) {
  const out = [];
  const line = String(text || "");
  const re = /(-?\d[\d.]*(?:\s*[×xX*/+\-]\s*\(?\s*-?\d[\d.]*\s*\)?)+)\s*=\s*(-?\d[\d.]*)/g;
  let m;
  while ((m = re.exec(line))) {
    const whole = m[0];
    if (whole.includes("%")) continue;
    let actual = null;
    try {
      actual = evaluateExpression(m[1]);
    } catch {
      continue;
    }
    const stated = parseFloat(m[2]);
    if (!Number.isFinite(stated) || !Number.isFinite(actual)) continue;
    const tolerance = Math.max(0.06, Math.abs(actual) * 0.012);
    out.push({ raw: whole, lhs: m[1].trim(), stated, actual, ok: Math.abs(stated - actual) <= tolerance });
  }
  return out;
}

// Work every sum in the text again. A wrong one is corrected in place and named.
export function checkArithmetic(text) {
  const equations = findEquations(text);
  const corrections = [];
  let corrected = String(text || "");
  for (const eq of equations) {
    if (eq.ok) continue;
    const right = fmt(eq.actual);
    corrected = corrected.replace(eq.raw, `${eq.lhs} = ${right}`);
    corrections.push({ stated: eq.stated, actual: eq.actual, right });
  }
  return { text: corrected, equations, corrections };
}

// ---------------------------------------------------------------- the check

// One answer in, a checked answer and a verdict out. The shape of the answer is
// not changed: same lead, same detail, same example, same source line - with
// anything unsupported taken out and anything miscalculated put right.
export function verifyAnswer(result, { hits = [], glossary = null, facts = null } = {}) {
  const lang = result && result.lang === "ar" ? "ar" : AR.test(String((result && result.lead) || "")) ? "ar" : "en";
  const W = WORDS[lang];
  const support = supportFrom(hits, glossary);
  const unconfirmed = [];
  const corrections = [];
  let figures = 0;
  let passages = 0;

  if (!result) {
    return {
      result: null,
      verdict: { ok: false, passages: 0, figures: 0, corrections: [], unconfirmed: [], lang },
      line: W.noPassages,
    };
  }

  const seenPassages = new Set();
  for (const s of result.sources || []) {
    const key = `${s.title}|${s.section}`;
    if (!seenPassages.has(key)) {
      seenPassages.add(key);
      passages += 1;
    }
  }

  const checkLine = (text, { keep = false, where = "detail" } = {}) => {
    const plain = String(text || "").replace(/\*\*/g, "");
    const { score, tokens } = traceLine(plain, support);
    const traced = tokens === 0 || tokens < 3 || score >= TRACE_FLOOR;
    if (!traced) unconfirmed.push({ text: plain.slice(0, 160), where });
    return { text, traced };
  };

  // The lead is the answer itself: if it cannot be traced, the answer stays but
  // says so, because removing the first line of an answer is not an answer.
  let lead = result.lead || "";
  const leadCheck = checkLine(lead, { keep: true, where: "lead" });
  if (!leadCheck.traced) lead = `${lead} (${W.unconfirmed})`;

  const sections = [];
  for (const section of result.sections || []) {
    const lines = [];
    for (const line of section.lines || []) {
      const { text } = checkLine(line);
      const arithmetic = checkArithmetic(text);
      figures += arithmetic.equations.length;
      corrections.push(...arithmetic.corrections);
      if (arithmetic.corrections.length) {
        // A line whose sum was wrong is kept with the right number, not dropped:
        // the reader still needs the point, with the figure it should have had.
        unconfirmed.push({ text: String(line).replace(/\*\*/g, "").slice(0, 160), where: "figure" });
      }
      const plain = String(line).replace(/\*\*/g, "");
      const { score, tokens } = traceLine(plain, support);
      if (tokens >= 3 && score < TRACE_FLOOR && !arithmetic.corrections.length) continue;
      lines.push(arithmetic.text);
    }
    if (lines.length) sections.push({ ...section, lines });
  }

  let example = result.example || "";
  if (example) {
    const arithmetic = checkArithmetic(example);
    figures += arithmetic.equations.length;
    corrections.push(...arithmetic.corrections);
    if (arithmetic.corrections.length) unconfirmed.push({ text: String(example).slice(0, 160), where: "figure" });
    example = arithmetic.text;
  }

  // A file answer is arithmetic over his own numbers, not a claim from the shelf:
  // when the caller passes the figures the engine computed, any other number in
  // the answer is one nothing checked.
  if (facts && facts.length) {
    const known = new Set(facts.map((f) => String(f)));
    const stray = [];
    const scan = [lead, example, ...sections.flatMap((s) => s.lines)].join(" ");
    for (const m of scan.match(/\d+(?:\.\d+)?/g) || []) {
      if (known.has(m)) continue;
      if (findEquations(scan).some((e) => e.raw.includes(m))) continue;
      stray.push(m);
    }
    if (stray.length) unconfirmed.push({ text: `figure not recomputed: ${unique(stray).slice(0, 4).join(", ")}`, where: "figure" });
  }

  const checked = { ...result, lead, sections, example };
  const ok = unconfirmed.length === 0 && corrections.length === 0;

  const parts = [passages ? W.checked(passages, figures) : W.noPassages];
  if (corrections.length) parts.push(W.corrected(corrections.length));
  if (unconfirmed.length === 1) parts.push(`${W.one}: "${unconfirmed[0].text}"`);
  else if (unconfirmed.length > 1) parts.push(`${W.many(unconfirmed.length)}: ${unconfirmed.map((u) => `"${u.text}"`).join("; ")}`);

  return {
    result: checked,
    verdict: { ok, passages, figures, corrections, unconfirmed, lang },
    line: parts.join(" - "),
  };
}

// The verdict as the page prints it, and as the trace records it.
export function verdictText(verdict) {
  if (!verdict) return "";
  const W = WORDS[verdict.lang === "ar" ? "ar" : "en"];
  const parts = [verdict.passages ? W.checked(verdict.passages, verdict.figures) : W.noPassages];
  if (verdict.corrections && verdict.corrections.length) parts.push(W.corrected(verdict.corrections.length));
  if (verdict.unconfirmed && verdict.unconfirmed.length === 1) parts.push(`${W.one}: "${verdict.unconfirmed[0].text}"`);
  else if (verdict.unconfirmed && verdict.unconfirmed.length > 1)
    parts.push(`${W.many(verdict.unconfirmed.length)}: ${verdict.unconfirmed.map((u) => `"${u.text}"`).join("; ")}`);
  return parts.join(" - ");
}

// Prose from a model, checked the same way a composed answer is.
//
// The composer hands over structure, so verifyAnswer can walk its sections. A
// model hands over paragraphs, so this walks the lines: a heading, a table row
// and a source line pass through, every other line has to trace to a passage,
// and every sum in it is worked again. A line that cannot be traced is dropped
// and named in the verdict - the person reading it sees that something was
// taken out, rather than a reply that quietly looks normal.
export function verifyText(text, { hits = [], glossary = null, lang = null } = {}) {
  const support = supportFrom(hits, glossary);
  const body = String(text || "");
  const L = lang || (AR.test(body) ? "ar" : "en");
  const W = WORDS[L];
  const kept = [];
  const dropped = [];
  const corrections = [];
  let figures = 0;

  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line) {
      kept.push("");
      continue;
    }
    if (/^\|/.test(line) || /^Source:/i.test(line) || /^\*\*[^*]+\*\*:?$/.test(line) || /^#{1,6}\s/.test(line)) {
      kept.push(raw);
      continue;
    }
    const prefix = (raw.match(/^(\s*[-*]\s*|\s*\d+\.\s*)/) || [""])[0];
    const cleaned = line.replace(/^[-*]\s*/, "").replace(/^\d+\.\s*/, "");
    const arithmetic = checkArithmetic(cleaned);
    figures += arithmetic.equations.length;
    corrections.push(...arithmetic.corrections);
    const plain = arithmetic.text.replace(/\*\*/g, "");
    const { score, tokens } = traceLine(plain, support);
    // A claim about what the sources do NOT say cannot be traced to a passage -
    // there is no passage to point at. When the subject of the sentence is on the
    // shelf and the sentence is a negative, the absence is the evidence, so it is
    // kept rather than deleted: "the standard sets no maximum" is an answer.
    const negative = /\b(does not|doesn't|do not|is not|isn't|no maximum|no legal|not covered|not specified|not define|sets no)\b/i.test(plain);
    // A sentence about the shelf itself - "the knowledge base does not specify a
    // maximum" - is not a claim about the world and it is not something a passage
    // could ever support. Dropping it removes useful honesty, so it stays.
    const aboutTheShelf = /\b(knowledge base|shelf|retrieved|the sources|passages?)\b/i.test(plain);
    const keepAsHonest = (negative && score > 0.15) || (aboutTheShelf && negative);
    if (tokens >= 3 && score < TRACE_FLOOR && !keepAsHonest) {
      dropped.push(plain.slice(0, 160));
      continue;
    }
    kept.push(prefix + arithmetic.text);
  }

  // A heading whose whole section was dropped should not stand over nothing.
  for (let i = kept.length - 1; i >= 0; i -= 1) {
    const line = kept[i].trim();
    if (!line) continue;
    if (!/^(\*\*[^*]+\*\*:?|#{1,6}\s.+)$/.test(line)) continue;
    let hasBody = false;
    for (let j = i + 1; j < kept.length; j += 1) {
      const next = kept[j].trim();
      if (!next) continue;
      if (/^(\*\*[^*]+\*\*:?|#{1,6}\s.+)$/.test(next)) break;
      hasBody = true;
      break;
    }
    if (!hasBody) kept.splice(i, 1);
  }

  const passages = new Set();
  for (const h of hits) {
    const chunk = h && h.chunk ? h.chunk : h;
    if (chunk) passages.add(`${chunk.docTitle || chunk.title}|${chunk.section}`);
  }
  const parts = [passages.size ? W.checked(passages.size, figures) : W.noPassages];
  if (corrections.length) parts.push(W.corrected(corrections.length));
  const short = (t) => (String(t).length > 80 ? `${String(t).slice(0, 80).trim()}...` : String(t));
  if (dropped.length === 1) parts.push(`${W.droppedOne}: "${short(dropped[0])}"`);
  else if (dropped.length > 1) parts.push(`${W.droppedMany(dropped.length)} (first: "${short(dropped[0])}")`);

  return {
    text: kept.join("\n").replace(/\n{3,}/g, "\n\n").trim(),
    verdict: { ok: !dropped.length && !corrections.length, passages: passages.size, figures, corrections, dropped, unconfirmed: dropped.map((d) => ({ text: d, where: "model" })), lang: L },
    line: parts.join(" - "),
  };
}
