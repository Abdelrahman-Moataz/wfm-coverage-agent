// The second reviewer: the one that tries to break the answer.
//
// The first check confirms - every claim traced, every sum worked again. This one
// does the opposite: it reads the answer looking for the four ways an answer that
// passes the first check can still mislead.
//
//   1. the exception it ignores: it states a rule as if it always holds, and a
//      passage says when it does not;
//   2. the figure that looks computed but is not: a number in no worked sum and in
//      none of his inputs, which reads as arithmetic and is really a guess;
//   3. the assumption it leans on without naming: a shift length, a shrinkage rate
//      or an interval that came from a default, not from his plan;
//   4. the conclusion that outruns the evidence: the passages explain the
//      mechanism, and the answer claims a size.
//
// What it finds is fixed before the answer is shown, not annotated after: the
// exception gets a clause, the uncosted figure goes, the assumption is named, the
// overreach is qualified. Then the verdict says what changed, in one short line.
//
// None of it needs a model key. When a key is present the same four questions can
// be put to the model as well; when it is not, these rules are the whole pass.

import { tokenize } from "./kb.js";

const ABSOLUTE = /\b(always|never|every|all|must|guaranteed?|cannot|no exception)\b/i;
const EXCEPTION = /\b(except|unless|however|but not|does not hold|depends on|only if|provided that|not always|can fail|breaks down)\b/i;
const EFFECT = /\b(doubles?|halves?|triples?|guarantees?|always (?:improves|reduces|works|saves)|will (?:save|cut|reduce|improve|eliminate)|saves? (?:you )?\d|cuts? (?:it )?by \d)/i;

const contentOf = (text) => new Set(tokenize(text).filter((t) => !/^\d+$/.test(t)));
const overlap = (a, b) => {
  if (!a.size || !b.size) return 0;
  let hit = 0;
  for (const t of a) if (b.has(t)) hit += 1;
  return hit / Math.min(a.size, b.size);
};
const sentences = (text) => String(text || "").split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 25);
const numbersIn = (text) => (String(text || "").match(/\d+(?:\.\d+)?/g) || []).filter((n) => {
  const v = Number(n);
  if (v >= 1900 && v <= 2100 && Number.isInteger(v)) return false; // a year is not a figure
  return true;
});

const supportText = (hits) =>
  (hits || [])
    .map((h) => {
      const c = h && h.chunk ? h.chunk : h;
      return c ? `${c.section || ""} ${c.text || ""}` : "";
    })
    .join(" ");

// ---------------------------------------------------------------- the four questions

// 1. The exception the answer ignores.
export function findIgnoredException(lines, hits) {
  const found = [];
  for (const line of lines) {
    if (!ABSOLUTE.test(line)) continue;
    const lineTokens = contentOf(line);
    // The exception has to come from the source that is supporting the claim, so
    // first find the passage the line is about, then look inside it for a "unless"
    // or a "does not hold". An exception from an unrelated document is not one.
    for (const h of hits || []) {
      const c = h && h.chunk ? h.chunk : h;
      if (!c) continue;
      const text = `${c.section || ""} ${c.text || ""}`;
      if (overlap(lineTokens, contentOf(text)) < 0.2) continue;
      const sentence = sentences(text).find((s) => EXCEPTION.test(s));
      if (sentence) {
        found.push({ line, sentence: sentence.slice(0, 220) });
        break;
      }
    }
  }
  return found;
}

// 2. A figure that is not part of any worked sum and not one of his inputs.
export function findUncostedFigures(lines, { facts = [], question = "", hits = [], assumptions = [], allowed: extra = [] } = {}) {
  const allowed = new Set(extra || []);
  // A value the answer is about to be told to name is not a stray figure: it is
  // the assumption, and naming it is the fix, not deleting the sentence.
  for (const a of assumptions || []) for (const n of numbersIn(String((a && a.value) ?? ""))) allowed.add(n);
  for (const f of facts || []) if (Number.isFinite(f)) allowed.add(String(f));
  for (const n of numbersIn(question)) allowed.add(n);
  for (const n of numbersIn(supportText(hits))) allowed.add(n);
  // Numbers that appear inside a worked sum are computed, so they are costed.
  for (const line of lines) {
    const sums = String(line).match(/\d[\d.]*(?:\s*[×xX*/+\-]\s*\(?\s*-?\d[\d.]*\s*\)?)+\s*=\s*-?\d[\d.]*/g) || [];
    for (const sum of sums) for (const n of numbersIn(sum)) allowed.add(n);
  }
  // A figure that is the rounded, ceiled or floored version of a computed one is
  // that computation said out loud ("11 / 0.70 = 15.7, so 16 positions"), not a
  // stray number - so the rounded forms count as costed too.
  for (const n of [...allowed]) {
    const v = Number(n);
    if (!Number.isFinite(v)) continue;
    for (const form of [Math.round(v), Math.ceil(v), Math.floor(v)]) allowed.add(String(form));
    allowed.add(v.toFixed(1));
    allowed.add(String(Number(v.toFixed(1))));
  }
  const out = [];
  for (const line of lines) {
    // A question is not an assertion: the figures in "11 / 0.70 = ?" are the
    // inputs he is being asked to work with, not a claim that has to be costed.
    if (/\?\s*$/.test(line) || /=\s*\?/.test(line)) continue;
    const stray = numbersIn(line).filter((n) => !allowed.has(n));
    if (stray.length) out.push({ line, figures: [...new Set(stray)] });
  }
  return out;
}

// 3. An assumption the answer leans on without naming it.
export function findUnnamedAssumptions(lines, assumptions = []) {
  const out = [];
  for (const a of assumptions || []) {
    if (!a || !a.name || a.value == null) continue;
    const value = String(a.value);
    const named = new RegExp(a.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    if (lines.some((l) => named.test(l))) continue;
    const line = lines.find((l) => new RegExp(`(^|[^\\d.])${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\d.]|$)`).test(l));
    if (line) out.push({ line, assumption: a });
  }
  return out;
}

// 4. A conclusion that outruns its evidence: a size claimed where the passages
// give a mechanism and no size.
export function findOverreach(lines, hits) {
  const support = supportText(hits);
  const out = [];
  for (const line of lines) {
    const m = EFFECT.exec(line);
    if (!m) continue;
    const phrase = m[0].toLowerCase();
    const sized = /\d/.test(phrase);
    const backed = support.toLowerCase().includes(phrase) || (sized && numbersIn(support).some((n) => phrase.includes(n)));
    if (!backed) out.push({ line, phrase: m[0] });
  }
  return out;
}

// ---------------------------------------------------------------- the pass

const W = {
  en: {
    head: "Second pass",
    exception: (n) => `named ${n} exception${n === 1 ? "" : "s"}`,
    figures: (n) => `dropped ${n} figure${n === 1 ? "" : "s"} that no sum backed`,
    assumptions: (n) => `named ${n} assumption${n === 1 ? "" : "s"}`,
    overreach: (n) => `qualified ${n} conclusion${n === 1 ? "" : "s"} the shelf does not size`,
    clean: "found nothing to change",
  },
  ar: {
    head: "المراجعة التانية",
    exception: (n) => `${n} استثناء اتضاف`,
    figures: (n) => `${n} رقم اتشال لأنه مش محسوب`,
    assumptions: (n) => `${n} افتراض اتسمى`,
    overreach: (n) => `${n} استنتاج اتخفف`,
    clean: "ملقيتش حاجة تتغير",
  },
};

// Text in, revised text and a record of what changed out. The revision happens
// here, before the answer is shown: nothing is annotated after the fact.
export function challengeText(text, { hits = [], question = "", facts = [], assumptions = [], allowed = [], lang = "en" } = {}) {
  const L = lang === "ar" ? "ar" : "en";
  const words = W[L];
  const original = String(text || "");
  let lines = original.split("\n");
  const changes = [];

  const isBody = (l) =>
    l.trim() && !/^\|/.test(l.trim()) && !/^Source:/i.test(l.trim()) && !/^\*\*[^*]+\*\*:?$/.test(l.trim());
  const bodyLines = lines.filter(isBody);

  // 4. Overreach first: it is about what the sentence claims, and it is easier to
  // qualify the sentence than to unpick it after another rule has edited it.
  const overreach = findOverreach(bodyLines, hits);
  for (const o of overreach) {
    lines = lines.map((l) => (l === o.line ? `${l.replace(/\s+$/, "")} - the shelf gives the direction, not the size` : l));
    changes.push({ kind: "overreach", detail: o.phrase });
  }

  // 3. Assumptions get named where they are used - before the figure rule runs, so
  // a default value is named rather than the sentence carrying it being deleted.
  const unnamed = findUnnamedAssumptions(bodyLines, assumptions);
  for (const u of unnamed) {
    lines = lines.map((l) => (l === u.line ? `${l.replace(/\s+$/, "")} (assuming ${u.assumption.name} ${u.assumption.value})` : l));
    changes.push({ kind: "assumption", detail: `${u.assumption.name} ${u.assumption.value}` });
  }

  // 2. Uncosted figures: the sentence goes rather than the figure alone, because a
  // figure removed from a sentence leaves a sentence about nothing.
  const uncosted = findUncostedFigures(bodyLines, { facts, question, hits, assumptions, allowed });
  for (const u of uncosted) {
    if (u.line === lines.find((l) => l.trim())) {
      // The first line is the answer itself: keep it, and mark the figure instead.
      lines = lines.map((l) => (l === u.line ? `${l.replace(/\s+$/, "")} (figure not recomputed: ${u.figures.join(", ")})` : l));
      changes.push({ kind: "figures", detail: u.figures.join(", "), marked: true });
      continue;
    }
    lines = lines.filter((l) => l !== u.line);
    changes.push({ kind: "figures", detail: u.figures.join(", ") });
  }

  // 1. The ignored exception gets one clause, from the passage that states it.
  const exceptions = findIgnoredException(bodyLines, hits);
  for (const e of exceptions) {
    const clause = ` (except where the source says: ${e.sentence.replace(/\.$/, "")})`;
    lines = lines.map((l) => (l === e.line ? `${l}${clause}` : l));
    changes.push({ kind: "exception", detail: e.sentence.slice(0, 120) });
  }

  const revised = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const parts = [];
  const count = (kind) => changes.filter((c) => c.kind === kind).length;
  if (count("exception")) parts.push(words.exception(count("exception")));
  if (count("figures")) parts.push(words.figures(count("figures")));
  if (count("assumption")) parts.push(words.assumptions(count("assumption")));
  if (count("overreach")) parts.push(words.overreach(count("overreach")));
  const line = parts.length ? `${words.head}: ${parts.join(", ")}` : `${words.head}: ${words.clean}`;

  return { text: revised, changes, line, ok: changes.length === 0, lang: L };
}

// The assumptions a plan actually rests on, taken from the parameters rather than
// guessed at: anything still at its default is one he has not chosen.
export function assumptionsFrom(state) {
  if (!state) return [];
  const p = state.params || {};
  const out = [];
  if (Number.isFinite(p.shiftLengths?.[0])) out.push({ name: "shift length", value: `${p.shiftLengths[0]}h` });
  if (Number.isFinite(p.intervalMinutes)) out.push({ name: "interval length", value: `${p.intervalMinutes} minutes` });
  if (Number.isFinite(p.shrinkage)) out.push({ name: "shrinkage", value: `${Math.round(p.shrinkage * 100)}%` });
  if (Number.isFinite(p.targetSL)) out.push({ name: "service level target", value: `${Math.round(p.targetSL * 100)}%` });
  if (Number.isFinite(p.occupancyCap)) out.push({ name: "occupancy cap", value: `${Math.round(p.occupancyCap * 100)}%` });
  return out;
}
