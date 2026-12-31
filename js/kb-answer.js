// The written answer, with no model in it.
//
// The shelf can find the passages, but handing a passage over is not an answer:
// it reads like a standard document, not like somebody telling you the thing.
// So this module builds the answer a planner would give - one line that answers
// the question, the detail under it, an example with real numbers where numbers
// apply, and the source named at the bottom - out of the passages that were
// retrieved and a small bilingual glossary that is itself sourced.
//
// Every sentence it prints comes from somewhere: the glossary (each entry names
// its document and section) or a sentence lifted from a retrieved passage. It
// never writes a fact of its own, and when the question asks for something the
// shelf does not carry, it says that instead of filling it in.

const AR = /[\u0600-\u06FF]/;

const LABEL = {
  en: { detail: "The detail", example: "Example", notCovered: "Not covered here", source: "Source", also: "Also" },
  ar: { detail: "التفاصيل", example: "مثال", notCovered: "مش مغطى", source: "المصدر", also: "كمان" },
};

const norm = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/\s+/g, " ")
    .trim();

const sentences = (text) =>
  String(text || "")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 20);

function termHits(question, terms) {
  const q = norm(question);
  const hits = [];
  for (const t of terms) {
    for (const key of t.keys) {
      const k = norm(key);
      if (!k) continue;
      const re = new RegExp(`(^|[^a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`);
      if (re.test(q)) {
        hits.push(t);
        break;
      }
    }
  }
  return hits;
}

const isDifferenceQuestion = (question) =>
  /differen|difference|versus|\bvs\b|compared|compare|الفرق|فرق|ولا|مقابل|بيفرق/.test(norm(question));

// A sentence from a passage, chosen for how much of the question it covers.
function pickSentences(hits, question, { limit = 3, skip = [] } = {}) {
  const qTokens = new Set(
    norm(question)
      .split(/[^a-z0-9%.]+/)
      .filter((w) => w.length > 2),
  );
  const seen = new Set(skip.map((s) => norm(s).slice(0, 60)));
  const scored = [];
  for (const h of hits) {
    sentences(h.chunk.text).forEach((s, i) => {
      const key = norm(s).slice(0, 60);
      if (seen.has(key)) return;
      const tokens = norm(s).split(/[^a-z0-9%.]+/);
      let score = 0;
      for (const t of tokens) if (qTokens.has(t)) score += 1;
      score += Math.max(0, 1.2 - i * 0.35);
      if (/\d/.test(s)) score += 0.4;
      scored.push({ s, score, chunk: h.chunk });
    });
  }
  scored.sort((a, b) => b.score - a.score);
  const out = [];
  for (const item of scored) {
    if (out.length >= limit) break;
    if (out.some((o) => norm(o.s).slice(0, 60) === norm(item.s).slice(0, 60))) continue;
    out.push(item);
  }
  return out;
}

const sourceOf = (docTitle, section) => ({ title: docTitle, section });

// Two lines saying the same thing twice is what makes an answer feel machine
// made: compare them on their words, not on their exact characters.
function similar(a, b) {
  const ta = new Set(norm(a).split(/[^a-z0-9%.\u0600-\u06FF]+/).filter((w) => w.length > 2));
  const tb = new Set(norm(b).split(/[^a-z0-9%.\u0600-\u06FF]+/).filter((w) => w.length > 2));
  if (!ta.size || !tb.size) return false;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared += 1;
  return shared / Math.min(ta.size, tb.size) > 0.55;
}

function pushLine(lines, line, against = []) {
  if (!line) return;
  if (lines.some((l) => similar(l, line))) return;
  // A line that restates the opening is the same point twice, even though it is
  // not in the detail yet: check it against what the answer already said.
  if (against.some((l) => similar(l, line))) return;
  lines.push(line);
}

// The example owns the numbers. A detail line that repeats two of the example's
// figures, or works its own sum ("11 / (0.70 x 0.95) = 16.5"), is the same point
// made a second time - and with different numbers it reads like a second answer.
const numbersIn = (s) => new Set((String(s || "").match(/\d+(?:\.\d+)?/g) || []));
function repeatsExample(line, example) {
  if (/\d[^=]{0,24}=\s*\d/.test(line)) return true;
  const ex = numbersIn(example);
  return [...numbersIn(line)].filter((n) => ex.has(n)).length >= 2;
}

// An example earns its place or it does not appear. A sentence that repeats a
// bullet, or works the same figures a bullet already gave, is the same point made
// twice - the thing that makes an answer feel machine made. It has to add a
// worked number, a contrast or a cost the detail did not already say.
function addsSomething(example, lines) {
  if (!example) return false;
  if (lines.some((l) => similar(l, example))) return false;
  const exNums = numbersIn(example);
  for (const l of lines) {
    const ln = numbersIn(l);
    const shared = [...exNums].filter((n) => ln.has(n)).length;
    if (exNums.size && shared >= 2 && shared === exNums.size) return false;
  }
  return true;
}

// The document title for a glossary entry, from the index it points into.
function titleFor(index, docId) {
  const doc = index.documents.find((d) => d.id === docId);
  return doc ? doc.title : docId;
}
function urlFor(index, docId) {
  const doc = index.documents.find((d) => d.id === docId);
  return doc ? doc.url : "";
}

function uniqueSources(list) {
  const out = [];
  for (const s of list) {
    if (!s || !s.title || !s.section) continue;
    if (out.some((o) => o.title === s.title && o.section === s.section)) continue;
    out.push(s);
  }
  return out;
}

// ---------------------------------------------------------------- compose

export function composeAnswer(index, glossary, question, hits) {
  const lang = AR.test(String(question || "")) ? "ar" : "en";
  const L = LABEL[lang];
  const terms = glossary?.terms || [];
  const contrasts = glossary?.contrasts || [];
  const matched = termHits(question, terms);
  const passages = hits || [];
  const sections = [];
  const sources = [];
  let lead = "";
  let example = "";
  const gaps = [];

  const termById = (id) => terms.find((t) => t.id === id);
  const line = (t) => (lang === "ar" ? t.ar : t.en) || t.en;
  const practice = (t) => (lang === "ar" ? t.practiceAr : t.practiceEn) || t.practiceEn || "";
  const exampleOf = (t) => (lang === "ar" ? t.exampleAr : t.exampleEn) || t.exampleEn || "";

  // 1. Two things being compared: answer the comparison itself.
  const contrast = isDifferenceQuestion(question)
    ? contrasts.find((c) => {
        const a = termById(c.a);
        const b = termById(c.b);
        return a && b && matched.includes(a) && matched.includes(b);
      })
    : null;

  if (contrast) {
    const a = termById(contrast.a);
    const b = termById(contrast.b);
    const text = lang === "ar" ? contrast.ar : contrast.en;
    const parts = sentences(text);
    lead = parts[0] || text;
    const detail = [];
    pushLine(detail, `**${a.label}:** ${line(a)}`);
    pushLine(detail, `**${b.label}:** ${line(b)}`);
    for (const p of parts.slice(1)) pushLine(detail, p);
    pushLine(detail, practice(a));
    pushLine(detail, practice(b));
    sections.push({ heading: L.detail, lines: detail });
    example = (lang === "ar" ? contrast.exampleAr : contrast.exampleEn) || exampleOf(a) || exampleOf(b);
    sources.push(sourceOf(titleFor(index, contrast.doc), contrast.section));
    if (contrast.exampleDoc) sources.push(sourceOf(titleFor(index, contrast.exampleDoc), contrast.exampleSection));
    // Only add a term's own section when it is a different document: three
    // sections of the same standard under one answer is a bibliography, not a source.
    for (const t of [a, b]) {
      if (t.doc !== contrast.doc && t.doc !== contrast.exampleDoc) sources.push(sourceOf(titleFor(index, t.doc), t.section));
    }
    if (!exampleOf(a) && !exampleOf(b) && !example) gaps.push(lang === "ar" ? "مفيش مثال بأرقام في المصادر للسؤال ده." : "the shelf has no worked example with numbers for this one.");
  } else if (matched.length === 1 || (matched.length > 1 && !isDifferenceQuestion(question))) {
    // 2. One term: say what it is, then what it means in practice.
    const t = matched[0];
    lead = line(t);
    const detail = [];
    const pr = practice(t);
    pushLine(detail, pr, [lead]);
    const extra = pickSentences(passages, question, { limit: 3, skip: [lead, pr] });
    for (const e of extra) pushLine(detail, e.s, [lead]);
    example = exampleOf(t);
    if (!example) {
      const withNumbers = pickSentences(passages, question, { limit: 1 }).find((e) => /\d/.test(e.s));
      if (withNumbers) example = withNumbers.s;
    }
    const kept = example ? detail.filter((l) => !repeatsExample(l, example)) : detail;
    if (kept.length) sections.push({ heading: L.detail, lines: kept });
    sources.push(sourceOf(titleFor(index, t.doc), t.section));
    for (const e of extra) sources.push(sourceOf(e.chunk.docTitle, e.chunk.section));
    if (matched.length > 1) {
      const others = matched.slice(1).map((m) => m.keys[0]);
      gaps.push(lang === "ar" ? `السؤال بيسأل كمان عن ${others.join(" و")}، وده مش في نفس الإجابة؛ اسأل عنه لوحده.` : `the question also mentions ${others.join(" and ")} - ask about that separately and I will answer it on its own.`);
    }
  } else if (matched.length > 1) {
    // 3. Several terms named without a comparison: define each.
    lead = lang === "ar" ? `السؤال فيه أكتر من مصطلح، وده كل واحد فيهم:` : `That is more than one term, so here is each of them:`;
    const detail = matched.slice(0, 3).map((t) => `**${t.label}:** ${line(t)}`);
    sections.push({ heading: L.detail, lines: detail });
    example = exampleOf(matched[0]);
    for (const t of matched.slice(0, 3)) sources.push(sourceOf(titleFor(index, t.doc), t.section));
  } else {
    // 4. Nothing in the glossary: answer from the best passages, in their words.
    const picked = pickSentences(passages, question, { limit: 3 });
    if (!picked.length) return null;
    lead = picked[0].s;
    const detail = picked.slice(1).map((p) => p.s);
    if (detail.length) sections.push({ heading: L.detail, lines: detail });
    const withNumbers = picked.find((p) => /\d/.test(p.s));
    if (withNumbers) example = withNumbers.s;
    for (const p of picked) sources.push(sourceOf(p.chunk.docTitle, p.chunk.section));
  }

  // One document, up to three sections, is enough to trace the answer: a long
  // bibliography under a short answer is noise.
  const unique = uniqueSources(sources);
  const kept = [];
  const byDoc = new Map();
  for (const s of unique) {
    const n = byDoc.get(s.title) || 0;
    if (n >= 2) continue;
    if (byDoc.size >= 2 && !byDoc.has(s.title)) continue;
    byDoc.set(s.title, n + 1);
    kept.push(s);
    if (kept.length >= 3) break;
  }
  // The example is checked against everything the answer already says, not only
  // against the lead: a passage that repeats a bullet is not an example.
  const said = [lead, ...sections.flatMap((s) => s.lines || [])];
  if (example && (!addsSomething(example, said) || norm(example) === norm(lead))) {
    const alternative = pickSentences(passages, question, { limit: 6 }).find((e) => /\d/.test(e.s) && addsSomething(e.s, said));
    example = alternative ? alternative.s : "";
  }

  return {
    lang,
    lead,
    sections,
    example,
    sources: kept,
    gaps,
    labels: L,
  };
}

// The answer as the chat prints it: the line that answers, the detail, an
// example, and one short source line at the bottom.
export function renderAnswer(result) {
  if (!result) return "";
  const { lang, lead, sections, example, sources, gaps, labels } = result;
  const out = [lead];
  for (const s of sections) {
    if (!s.lines.length) continue;
    out.push("");
    out.push(`**${s.heading}**`);
    for (const l of s.lines) out.push(`- ${l}`);
  }
  if (example) {
    out.push("");
    out.push(`**${labels.example}:** ${example}`);
  }
  for (const g of gaps) {
    out.push("");
    out.push(`**${labels.notCovered}:** ${g}`);
  }
  if (sources.length) {
    const byTitle = new Map();
    for (const s of sources) {
      if (!byTitle.has(s.title)) byTitle.set(s.title, []);
      byTitle.get(s.title).push(s.section);
    }
    const parts = [...byTitle.entries()].map(([title, secs]) => `${title} - ${secs.join("; ")}`);
    out.push("");
    out.push(`${labels.source}: ${parts.join(" | ")}`);
  }
  return out.join("\n");
}

export function glossaryFrom(data) {
  return data && data.glossary ? data.glossary : { terms: [], contrasts: [] };
}
