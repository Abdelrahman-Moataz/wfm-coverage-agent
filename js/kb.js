// The knowledge base: real workforce-management material shipped with the page,
// chunked, indexed in the browser, and retrieved per question.
//
// No server and no build step: kb/kb.json is fetched once, lazily, the first time
// something asks a question. Retrieval has two layers. BM25 over the chunk text,
// with a title/section boost and a phrase bonus, matches the words. js/kb-semantic.js
// matches what the question is about: it folds the question and the passages to the
// same bilingual concept groups, so "what brings shrinkage down" and "إزاي أقلل
// الـ shrinkage" are the same question to it, and so is a passage that says
// "lowering shrinkage". The two scores are added, and a concept the best passage
// shares with the question counts toward coverage - so a question the shelf does
// answer is not refused just because it used different words. A question that
// matches no specific concept is still refused, on the words alone.
//
// Every chunk carries its document's title and URL, so an answer can always be
// traced back to the passage it came from. Nothing here invents text: retrieval
// only ever returns passages that are in the file.

import { analyzeText, passageProfile, conceptIdf, strengthOf, ABOUT } from "./kb-semantic.js";

const STOP = new Set(
  `a an and are as at be been being but by can could did do does doing done for from had has have having he her here hers him his how i if in into is it its itself just me more most my no nor not of off on once only or other our out over own same she should so some such than that the their them then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your about above after again against all am any because before below between both during each few further myself ourselves yourself yourselves ours theirs you're it's don't doesn't isn't aren't we're they're i'm there's what's how's can't won't shouldn't wouldn't couldn't let's also may might must shall using use used get got give given make makes made say says said see seen tell told want need needs know knows think like way well much many even still yet ever never always often sometimes usually per each via vs etc eg ie`
    .split(/\s+/)
    .filter(Boolean),
);

// A light stemmer, not a linguist: enough that "agents" finds "agent",
// "forecasting" finds "forecast", and "scheduled" finds "schedule".
export function stem(word) {
  let w = String(word || "").toLowerCase();
  if (w.length > 5 && w.endsWith("ation")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 4 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("es")) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

// Arabic: the shelf is searched in Egyptian Arabic as well as English, and the
// passages themselves are English. So Arabic is indexed from the short keyword
// field each passage can carry, and the query side is normalised the same way:
// diacritics and tatweel dropped, alef and ya and ta-marbuta folded, the
// definite article stripped, and a small list of question words ignored.
const AR = /[\u0600-\u06FF]/;
const AR_STOP = new Set(
  `من في على عن الى مع هو هي ده دي دا اللي ايه كام ازاي ليه لماذا امتى فين يعني عشان علشان بس مش ال و ب ل
   لا ما كل اي او و يا انا انت احنا هما كان كانت يكون بتكون بتاع بتاعه حاجه شويه بعد قبل لما لو ولا
   بين عند عندي عندنا ممكن عايز عايزه عاوز ازاى كده كدا تاني برضه اكتر اقل نفس حوالين خلال ليه
   اعمل بعمل بيعمل نعمل اتعمل فيه ينفع بقى تبقى يبقى بردو خالص كمان اساسا يعني لل ل`
   // ^ the filler of how he actually writes: "إزاي أعمل forecast للـ volume" carried two
   // words that matched a translated passage by accident and dragged the question onto
   // the wrong document. A filler word is not a term, in either language.
    .split(/\s+/)
    .filter(Boolean),
);

export function normalizeArabic(word) {
  let w = String(word || "")
    .replace(/[\u064B-\u0652\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\u0621-\u064A]/g, "");
  // "للإجازات" is ل plus الإجازات: the doubled lam hides the article, and the
  // word then matches nothing at all. Strip it before the article strip, and do
  // the same for a single-letter prefix sitting in front of the article.
  if (w.length > 4 && w.startsWith("لل")) w = w.slice(2);
  else if (w.length > 5 && /^[وفبك]ال/.test(w)) w = w.slice(1);
  if (w.length > 4 && /^[وف]/.test(w)) w = w.slice(1);
  if (w.length > 2 && w.startsWith("ال")) w = w.slice(2);
  // a light suffix fold, the Arabic equivalent of the English stemmer: the
  // plural and the verb ending should not be the difference between a hit and
  // a miss ("بيسيبوا" and "بيسيب", "الموظفين" and "موظف").
  for (const suf of ["وات", "ات", "ون", "ين", "وا", "ها", "هم", "نا", "يه"]) {
    if (w.length > 4 && w.endsWith(suf)) {
      w = w.slice(0, -suf.length);
      break;
    }
  }
  return w;
}

// He types English terms inside an Arabic sentence, and which spelling of the
// English word he types is not something to be strict about: "center" and
// "centre" have to be the same token, or a question about where to put a new
// center misses the document about where to put a new centre. American forms
// are folded onto the British ones the shelf is written in.
const SPELLING = new Map([
  ["center", "centre"], ["centers", "centres"], ["centered", "centred"],
  ["organization", "organisation"], ["organizations", "organisations"],
  ["organizational", "organisational"], ["optimize", "optimise"],
  ["optimizing", "optimising"], ["optimization", "optimisation"],
  ["analyze", "analyse"], ["analyzing", "analysing"], ["behavior", "behaviour"],
  ["behaviors", "behaviours"], ["labor", "labour"], ["program", "programme"],
  ["programs", "programmes"], ["modeling", "modelling"], ["modeled", "modelled"],
  ["canceled", "cancelled"], ["fulfillment", "fulfilment"], ["favor", "favour"],
  ["prioritize", "prioritise"], ["prioritization", "prioritisation"],
  ["utilization", "utilisation"], ["utilize", "utilise"],
]);

export function tokenize(text) {
  const out = [];
  // Split on script as well as on punctuation. He writes "الـshrinkage" and
  // "shrinkageبتاعنا" - an Arabic letter glued to a Latin term - and splitting only
  // on non-alphanumerics made that one Arabic word, which normalised to nothing and
  // took the term with it. Runs of Latin and runs of Arabic are separate tokens.
  const raw = String(text || "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .match(/[a-z0-9%.]+|[\u0600-\u06FF]+/g) || [];
  for (const piece of raw) {
    if (AR.test(piece)) {
      const a = normalizeArabic(piece);
      if (a.length < 2 || AR_STOP.has(a)) continue;
      out.push(`ar${a}`);
      continue;
    }
    const t = piece.replace(/^[.%,]+|[.%,]+$/g, "");
    if (!t || t.length < 2) continue;
    if (STOP.has(t)) continue;
    if (/^\d+$/.test(t)) {
      out.push(t);
      continue;
    }
    out.push(stem(SPELLING.get(t) || t));
  }
  return out;
}

// Bigrams of the token stream: "service level" as a phrase, not two words.
function bigrams(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length - 1; i++) out.push(`${tokens[i]} ${tokens[i + 1]}`);
  return out;
}

// ---------------------------------------------------------------- index

// documents: [{id, title, publisher, url, note?, chunks:[{section, text}]}]
export function buildIndex(documents, glossary = null) {
  const chunks = [];
  const docs = [];
  for (const doc of documents || []) {
    if (!doc || !Array.isArray(doc.chunks)) continue;
    const meta = { id: doc.id, title: doc.title, publisher: doc.publisher || "", url: doc.url || "", note: doc.note || "" };
    docs.push({ ...meta, sections: doc.chunks.map((c) => c.section).filter(Boolean) });
    doc.chunks.forEach((chunk, i) => {
      const text = String(chunk.text || "").trim();
      if (!text) return;
      // The Arabic keyword field is indexed twice: it is a handful of words, and
      // an Arabic question should reach the passage that names the thing in Arabic
      // even though the passage itself is written in English.
      const ar = String(chunk.ar || "").trim();
      // The full Arabic translation, when a passage has one, is indexed as its own
      // text: an Arabic question should reach the passage in Arabic, not only
      // through the handful of keywords on the English one.
      const arText = String(chunk.arText || "").trim();
      // The English and the Arabic are two streams of the same passage, and they
      // are counted separately: an Arabic version must not dilute the length that
      // the English terms are normalised against, or adding a translation would
      // quietly change what an English question retrieves.
      const bodyEn = tokenize(text);
      const bodyAr = tokenize([ar, ar, arText].filter(Boolean).join(" "));
      const body = [...bodyEn, ...bodyAr];
      const head = tokenize(`${doc.title || ""} ${chunk.section || ""}`);
      const sectionTokens = tokenize(chunk.section || "");
      const sig = passageProfile([text, ar, arText].filter(Boolean).join(" "), doc.title || "", chunk.section || "");
      chunks.push({
        n: chunks.length,
        docId: meta.id,
        docTitle: meta.title,
        publisher: meta.publisher,
        url: meta.url,
        section: chunk.section || "",
        text,
        arText,
        tokens: body,
        head,
        headSet: new Set(head),
        sectionTokens,
        grams: new Set(bigrams(body)),
        len: bodyEn.length || 1,
        arLen: bodyAr.length || 1,
        objects: sig.objects,
        intents: sig.intents,
      });
    });
  }
  const df = new Map();
  for (const c of chunks) {
    for (const term of new Set([...c.tokens, ...c.head])) df.set(term, (df.get(term) || 0) + 1);
  }
  const avgLen = chunks.reduce((s, c) => s + c.len, 0) / (chunks.length || 1);
  const avgArLen = chunks.reduce((s, c) => s + c.arLen, 0) / (chunks.length || 1) || 1;
  const conceptWeights = conceptIdf(chunks);
  return {
    documents: docs,
    chunks,
    df,
    avgLen,
    avgArLen,
    size: chunks.length,
    conceptIdf: conceptWeights,
    glossary: glossary || { terms: [], contrasts: [] },
  };
}

const idf = (index, term) => {
  const n = index.df.get(term) || 0;
  return Math.log(1 + (index.size - n + 0.5) / (n + 0.5));
};

// ---------------------------------------------------------------- search

const K1 = 1.35;
const B = 0.72;
const HEAD_BOOST = 2.2;
// A short section heading whose every word is in the question is the passage that
// defines the thing asked about ("Occupancy", "Service level", "What shrinkage is").
const DEFINITION_BOOST = 2;
const PHRASE_BOOST = 1.25;
const AR_BOOST = 1.4;
// What a shared concept is worth at most, in the same units as the lexical
// score. Squashed, so the difference between "about it" and "mentions it" cannot
// grow without limit; banded, so a passage about the right concept can outrank a
// passage that merely shares a word.
const SEMANTIC_BAND = 10;
// When a question names both a specific concept and a general one, the general one
// frames the question rather than being its subject.
const GENERIC_WHEN_SPECIFIC = 0.35;
// What it takes for a passage to count as touching a concept the question names, when
// the question is deciding which of its concepts leads.
const TOUCHES = 0.5;
// A passage that does the right thing to the right concept (lower it, measure
// it) edges ahead of the passages that only name it.
const INTENT_BONUS = 0.45;
// A question answered in different words is still answered: the best passage
// sharing every specific concept the question names counts as covered.
const SEMANTIC_COVERED = 0.85;

export function search(index, query, { k = 5, minMatch = 0.34, semantic = true } = {}) {
  if (!index || !index.chunks.length) return { hits: [], match: 0, terms: [] };
  const tokens = tokenize(query);
  // What the question is about, in the shelf's own concepts. Off, the search is
  // the plain lexical one, which is what the before-and-after measurement runs.
  const qSig = semantic ? analyzeText(query) : { objects: new Set(), intents: new Set() };
  const conceptWeights = index.conceptIdf || new Map();
  const terms = [...new Set(tokens)];
  if (!terms.length) return { hits: [], match: 0, terms: [] };
  const grams = bigrams(tokens);

  // Numbers in a question are inputs (60 contacts, 400 seconds), not concepts:
  // they carry no meaning the shelf can match, so they do not count against
  // coverage. Otherwise "60 calls an hour at 400 seconds" would look unanswered.
  const concepts = terms.filter((t) => !/^\d+$/.test(t));
  const weigh = concepts.length ? concepts : terms;
  const total = weigh.reduce((s, t) => s + idf(index, t), 0) || 1;
  const scored = [];
  for (const c of index.chunks) {
    let lexical = 0;
    const tf = new Map();
    for (const t of c.tokens) tf.set(t, (tf.get(t) || 0) + 1);
    for (const term of terms) {
      // Arabic terms come from a short keyword field, so they carry a heavier
      // weight than an English word buried in a paragraph.
      const arabic = term.startsWith("ar");
      const w = arabic ? AR_BOOST : 1;
      const len = arabic ? c.arLen : c.len;
      const avg = arabic ? index.avgArLen : index.avgLen;
      const f = tf.get(term) || 0;
      if (f) {
        const norm = f * (K1 + 1);
        lexical += w * idf(index, term) * (norm / (f + K1 * (1 - B + (B * len) / avg)));
      }
      if (c.headSet.has(term)) lexical += w * idf(index, term) * HEAD_BOOST;
    }
    for (const g of grams) if (c.grams.has(g)) lexical += PHRASE_BOOST;
    if (c.sectionTokens.length && c.sectionTokens.length <= 3 && c.sectionTokens.every((t) => terms.includes(t))) lexical += DEFINITION_BOOST;

    // The meaning layer: a passage about the same concept is a candidate even
    // when it shares no word with the question, and a passage that also does the
    // same thing to that concept (lower it, measure it, explain it) edges ahead
    // of the passages that only name it.
    let concept = 0;
    if (qSig.objects.size && c.objects && c.objects.size) {
      // A question can name a specific concept and a general one - "how many staff
      // do I need per hour" names the requirement and the interval. The specific one
      // is what the question is about; the general one is the frame it is asked in.
      // Counting them equally lets a passage that is all interval and only mentions
      // the requirement outscore the passage that states the requirement, so a
      // generic concept is discounted when the question carries a specific one.
      const asksSpecific = [...qSig.objects].some((id) => strengthOf(id) >= 0.8);
      let weight = 0;
      for (const id of qSig.objects) {
        const about = c.objects.get(id);
        if (!about) continue;
        const generic = asksSpecific && strengthOf(id) < 0.8 ? GENERIC_WHEN_SPECIFIC : 1;
        weight += (0.5 + strengthOf(id)) * (conceptWeights.get(id) || 1) * about * generic;
      }
      if (weight) {
        let intentHit = false;
        for (const id of qSig.intents) {
          if (c.intents.has(id)) {
            intentHit = true;
            break;
          }
        }
        concept = weight * (intentHit ? 1 + INTENT_BONUS : 1);
      }
    }
    if (lexical > 0 || concept > 0) scored.push({ chunk: c, lexical, concept });
  }

  // The two scores are added, but the concept side is squashed into a fixed
  // band before it is: a concept shared by forty passages must not flatten the
  // lexical differences that decide which of the forty answers the question, and
  // it must still be worth more than a weak lexical hit on an unrelated passage.
  // The concept side is measured against the strongest concept match in this
  // question, not against an absolute scale: a passage that is four times as much
  // about the question as another should lead it, and a concept shared by forty
  // passages must not flatten the lexical differences inside those forty.
  const strongest = scored.reduce((m, s) => (s.concept > m ? s.concept : m), 0) || 1;
  // A question whose only concept is a generic one ("forecast", "cost") gets a
  // smaller band: a topic word that could be about anything must not outrank a
  // passage the words already point at.
  const specific = [...qSig.objects].reduce((m, id) => Math.max(m, strengthOf(id)), 0);
  const band = SEMANTIC_BAND * (specific >= 0.8 ? 1 : 0.35);
  const ranked = scored
    // Squared, so being entirely about the question's concept leads being partly
    // about it by more than proportion: a passage that defines the thing asked
    // about ("What shrinkage is") beats a passage that mentions it inside another
    // subject ("A break is shrinkage at a point in time"), which is the difference
    // between answering the question and answering its neighbour.
    .map((s) => ({ ...s, score: s.lexical + band * (s.concept / strongest) ** 2 }))
    .sort((a, b) => b.score - a.score || b.lexical - a.lexical || a.chunk.n - b.chunk.n);
  const hits = ranked.slice(0, Math.max(1, k));

  // How much of the question the best passages actually cover: the share of the
  // query's information weight that the returned chunks contain. A question the
  // shelf does not answer scores low, and the caller says so instead of guessing.
  // Coverage is measured on the best passage, not on the union of the returned
  // ones: with a shelf this size, five passages together contain almost every
  // common word, and an off-topic question would look answered.
  const covered = new Set();
  const best = hits[0] && hits[0].chunk;
  // The heading is part of the passage: it is printed as the citation. A question
  // whose terms are in the section heading is covered by that passage even when
  // the body phrases it differently, which is what "Volume forecasting" does for
  // "إزاي أعمل forecast للـ volume".
  if (best) for (const t of best.tokens) if (weigh.includes(t)) covered.add(t);
  if (best) for (const t of best.headSet) if (weigh.includes(t)) covered.add(t);
  const match = [...covered].reduce((s, t) => s + idf(index, t), 0) / total;

  // He writes Arabic sentences with the technical term in English: "shrinkageبتاعنا
  // بيتحسب إزاي؟". The Arabic filler is not in an English passage, so coverage of the
  // whole question stays low even when the passage contains the only word that
  // matters. If every Latin term in the question is in the best passage, that is a
  // covered question.
  let finalMatch = match;
  const latin = terms.filter((t) => !t.startsWith("ar") && !/^\d+$/.test(t));
  if (latin.length) {
    const carrying = hits.findIndex((h) => latin.every((t) => h.chunk.tokens.includes(t) || h.chunk.headSet.has(t)));
    if (carrying === 0) {
      finalMatch = Math.max(match, 0.45);
    } else if (carrying > 0) {
      // The passage that carries the term the question is about leads, even when an
      // Arabic keyword elsewhere scored higher on the filler words.
      const [pick] = hits.splice(carrying, 1);
      hits.unshift(pick);
      finalMatch = Math.max(match, 0.45);
    }
  }

  // One shared rare word is not coverage. "What is the capital of Japan" shares
  // "capital" with a passage about a site decision, and that single word carried
  // half the question's weight. When the question has several content words, one
  // of them is not enough to answer it.
  if (concepts.length >= 2 && covered.size <= 1) finalMatch = Math.min(finalMatch, 0.3);

  // Coverage from meaning. A question can name the right concept and use none of
  // the passage's words - "what brings shrinkage down" against a passage about
  // lowering it. Only specific concepts lift the answer over the refusal line, so
  // an off-topic question that happens to share a generic word stays refused.
  // The passage that is about the question's concepts leads, even when a passage
  // that merely mentions them scored higher on the words: the same rule the
  // Latin-term case above uses, and the reason an answer stops opening with the
  // wrong passage.
  if (semantic && qSig.objects.size && hits.length) {
    let total = 0;
    let specificTotal = 0;
    for (const id of qSig.objects) {
      const w = strengthOf(id) * (conceptWeights.get(id) || 1);
      total += w;
      if (strengthOf(id) >= 0.8) specificTotal += w;
    }
    const shareOf = (chunk) => {
      let covered = 0;
      let specificCovered = 0;
      for (const id of qSig.objects) {
        if (!chunk.objects || (chunk.objects.get(id) || 0) < ABOUT) continue;
        const w = strengthOf(id) * (conceptWeights.get(id) || 1);
        covered += w;
        if (strengthOf(id) >= 0.8) specificCovered += w;
      }
      return { share: total ? covered / total : 0, specificShare: specificTotal ? specificCovered / specificTotal : 0 };
    };
    let pick = 0;
    let pickShare = shareOf(hits[0].chunk);
    for (let i = 1; i < hits.length; i++) {
      const share = shareOf(hits[i].chunk);
      if (share.specificShare > pickShare.specificShare + 1e-9) {
        pick = i;
        pickShare = share;
      }
    }
    if (pick > 0) {
      const [moved] = hits.splice(pick, 1);
      hits.unshift(moved);
    }

    // The concept the question is really about, when it names a specific one. A
    // passage that is substantially more about it than the leader - twice as much
    // or more - is the passage that answers the question; the leader mentions the
    // concept inside a different subject. "How many staff do I need per hour" is
    // about the requirement, and a passage about where shrinkage lands in the
    // interval mentions the requirement without ever stating it.
    const primary = [...qSig.objects]
      .filter((id) => strengthOf(id) >= 0.8)
      .sort((a, b) => (conceptWeights.get(b) || 1) - (conceptWeights.get(a) || 1))[0];
    // Only when the question names more than one concept and the candidate covers
    // all of them: a question that asks how many staff it needs per hour is
    // answered by the passage that states the requirement for an interval, not by
    // one that is about the requirement and silent on the interval, and not by one
    // that mentions the requirement while answering something else.
    const coversAll = (chunk) => [...qSig.objects].every((id) => (chunk.objects && (chunk.objects.get(id) || 0)) >= TOUCHES);
    if (primary && qSig.objects.size > 1 && hits.length > 1) {
      const aboutOf = (chunk) => (chunk.objects && chunk.objects.get(primary)) || 0;
      const lead = aboutOf(hits[0].chunk);
      let best = 0;
      let bestAbout = lead;
      for (let i = 1; i < hits.length; i++) {
        const a = aboutOf(hits[i].chunk);
        if (a >= ABOUT && a > bestAbout * 2 && coversAll(hits[i].chunk)) {
          best = i;
          bestAbout = a;
        }
      }
      if (best > 0) {
        const [moved] = hits.splice(best, 1);
        hits.unshift(moved);
        pickShare = shareOf(moved.chunk);
      }
    }
    if (specificTotal && pickShare.specificShare >= 0.75) finalMatch = Math.max(finalMatch, SEMANTIC_COVERED);
    else if (specificTotal && pickShare.specificShare >= 0.5) finalMatch = Math.max(finalMatch, 0.6);
  }

  return { hits: hits.map((h) => ({ ...h, match: finalMatch })), match: finalMatch, terms };
}

// The passages as the model sees them: numbered, with their document and section
// named, so a citation can name the same thing the reader will see.
export function passagesForPrompt(hits) {
  if (!hits.length) return "";
  return hits
    .map((h, i) => `[K${i + 1}] ${h.chunk.docTitle} - ${h.chunk.section}\n${h.chunk.text}`)
    .join("\n\n");
}

// What the page shows under an answer: the document, the section, the link, and
// the passage itself so the person can read the source.
export function passagesForPage(hits) {
  return hits.map((h) => ({
    key: h.chunk.docTitle,
    section: h.chunk.section,
    title: h.chunk.docTitle,
    publisher: h.chunk.publisher,
    url: h.chunk.url,
    text: h.chunk.text,
  }));
}

export function shelfSummary(index) {
  if (!index) return { documents: 0, passages: 0 };
  return { documents: index.documents.length, passages: index.size };
}

// ---------------------------------------------------------------- loading

let cache = null;
let pending = null;

// Fetched once, from the page's own folder. A page opened from the file system has
// no fetch for a relative path in some browsers, so a failure is not fatal: the
// assistant says the shelf did not load and everything else keeps working.
export async function loadKnowledgeBase(url = "kb/manifest.json", fetchImpl = typeof fetch === "function" ? fetch : null) {
  if (cache) return cache;
  if (pending) return pending;
  if (!fetchImpl) throw new Error("no fetch available to load the knowledge base");
  const dir = url.slice(0, url.lastIndexOf("/") + 1) || "";

  pending = (async () => {
    // The shelf is a manifest plus one file per domain. The manifest says what is
    // there and carries the glossary, so the page can load the parts it needs.
    let manifest = null;
    try {
      const res = await fetchImpl(url, { cache: "force-cache" });
      if (res.ok) manifest = await res.json();
    } catch {
      manifest = null;
    }

    if (manifest && Array.isArray(manifest.shards) && manifest.shards.length) {
      const parts = await Promise.all(
        manifest.shards.map(async (shard) => {
          const res = await fetchImpl(`${dir}${shard.file}`, { cache: "force-cache" });
          if (!res.ok) throw new Error(`the shelf part ${shard.id} did not load (${res.status})`);
          return res.json();
        }),
      );
      const documents = parts.flatMap((part) => part.documents || []);
      const index = buildIndex(documents, manifest.glossary || null);
      index.builtAt = manifest.built || "";
      index.shards = manifest.shards.map((s) => ({ id: s.id, title: s.title, documents: s.documents, passages: s.passages }));
      cache = index;
      pending = null;
      return index;
    }

    // A page without the manifest - an older copy of the folder, or a test that
    // points at the single file - still loads: the shelf used to be one file, and
    // a missing manifest must not leave the assistant with no sources.
    const single = url.endsWith(".json") && !url.endsWith("manifest.json") ? url : `${dir}kb.json`;
    const res = await fetchImpl(single, { cache: "force-cache" });
    if (!res.ok) throw new Error(`the knowledge base did not load (${res.status})`);
    const data = await res.json();
    const index = buildIndex(data.documents || data, data.glossary || null);
    index.builtAt = data.built || "";
    cache = index;
    pending = null;
    return index;
  })();
  try {
    return await pending;
  } catch (err) {
    pending = null;
    throw err;
  }
}

export function setKnowledgeBase(index) {
  cache = index;
  pending = null;
  return cache;
}

export function hasKnowledgeBase() {
  return !!cache;
}
