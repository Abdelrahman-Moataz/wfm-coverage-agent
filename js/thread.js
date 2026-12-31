// The thread: what was asked, what came back, and which subject is on the table.
//
// A page that forgets the previous question is a search box, not an agent. This
// module holds the thread, works out whether a message is a follow-up and what
// it is following, decides whether the person is asking, learning or thinking a
// decision through, and builds the two answer shapes that are not a lookup:
// a lesson with one question at the end, and a decision laid out with its costs.
//
// None of it needs a model key. A key makes the prose better and lets the person
// discuss freely; it does not change whether follow-ups work or whether a lesson
// can be taught.

import { tokenize } from "./kb.js";
import { composeAnswer, renderAnswer } from "./kb-answer.js";
import { verifyAnswer } from "./kb-verify.js";
import { challengeText } from "./kb-adversary.js";

const AR = /[\u0600-\u06FF]/;

export const MODE = { ask: "ask", teach: "teach", discuss: "discuss" };

// ---------------------------------------------------------------- the thread

export function createThread() {
  return { turns: [], subject: null, topics: [], teaching: null };
}

export function pushTurn(thread, turn) {
  const t = thread || createThread();
  t.turns.push({ at: Date.now(), ...turn });
  if (t.turns.length > 40) t.turns.splice(0, t.turns.length - 40);
  if (turn.subject) {
    t.subject = turn.subject;
    t.topics = [turn.subject, ...(t.topics || []).filter((x) => x !== turn.subject)].slice(0, 3);
  }
  return t;
}

export function clearThread() {
  return createThread();
}

// The thread lives in the tab, not on a server: a reload keeps the conversation,
// closing the tab ends it. Storage is optional so the tests can run it in node.
export function saveThread(thread, storage = typeof sessionStorage === "object" ? sessionStorage : null) {
  if (!storage) return thread;
  try {
    storage.setItem("wfm.thread", JSON.stringify(thread || createThread()));
  } catch {
    /* a full or blocked store is not a reason to lose the answer on screen */
  }
  return thread;
}

export function loadThread(storage = typeof sessionStorage === "object" ? sessionStorage : null) {
  if (!storage) return createThread();
  try {
    const raw = storage.getItem("wfm.thread");
    if (!raw) return createThread();
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.turns)) return createThread();
    return { ...createThread(), ...parsed };
  } catch {
    return createThread();
  }
}

// ---------------------------------------------------------------- what he wants

// Teaching is an explicit ask. "What is ASA" is a question, not a lesson, and
// guessing wrong here is the thing that makes an agent feel like a tutor nobody
// hired - so the triggers are narrow and "just answer it" turns it off.
const TEACH = /\b(teach me|teach|walk me through|step by step|explain it step|explain step|help me understand|i want to (learn|understand)|i'd like to (learn|understand)|learn (about|how to|how)|lesson on|show me how)\b|اشرحلي|اشرح ليا|علمني|فهمني|خطوة بخطوة|عايز اتعلم|عايز افهم/i;
const DISCUSS = /\b(should (we|i)|is it better|which (option|is better|one)|what would you do|would you (recommend|choose|go)|worth (it|doing)|trade-?offs?|pros and cons|help me decide|recommend|your (view|call|opinion)|what do you think)\b|تنصح|افضل حل|اختار ايه|ايه رأيك|رأيك ايه|قرار/i;
const JUST_ANSWER = /\b(just answer|stop teaching|no lesson|skip the lesson|answer only|plain answer)\b|بلاش شرح|جاوب بس/i;

export function detectMode(question) {
  const q = String(question || "");
  if (JUST_ANSWER.test(q)) return MODE.ask;
  if (TEACH.test(q)) return MODE.teach;
  if (DISCUSS.test(q)) return MODE.discuss;
  return MODE.ask;
}

export const wantsJustAnswer = (question) => JUST_ANSWER.test(String(question || ""));

// The words that say how he wants the answer, not what it is about. Left in, they
// drag retrieval down: "teach me shrinkage" scored as a question about teaching.
const MODE_WORDS =
  /\b(teach me|teach|walk me through|step by step|explain( it)?( to me)?|help me understand|i want to (learn|understand)|i'?d like to (learn|understand)|learn about|should we|should i|is it better to|which option|which is better|what would you do|would you (recommend|choose|go)|worth it|help me decide|pros and cons|trade-?offs?)\b/gi;

export function stripModeWords(question) {
  return String(question || "")
    .replace(MODE_WORDS, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// A follow-up has no subject of its own: it points at the one before it.
const FOLLOW_START = /^(and|so|then|also|what about|how about|and for|same for|why|how come|ok(ay)? and|و|وكمان|طب|وامتى|وليه)\b|^(ليه|ازاي|امتى|كام|فين)\b/i;
const PRONOUN = /\b(it|its|that|this|those|these|them|they|the same)\b|ده|دي|دا|كده|كدا|بتاعه|بتاعها/i;

export function isFollowUp(question, thread) {
  if (!thread || !thread.subject) return false;
  const q = String(question || "").trim();
  if (!q) return false;
  const tokens = tokenize(q).filter((t) => !/^\d+$/.test(t));
  const short = tokens.length <= 6;
  const startsLikeFollow = FOLLOW_START.test(q);
  const hasPronoun = PRONOUN.test(q) && !AR.test(q) ? PRONOUN.test(q) : /ده|دي|دا|كده|كدا/.test(q);
  return (short && startsLikeFollow) || (hasPronoun && tokens.length <= 10);
}

// The question as the shelf should see it: the new words plus the subject that
// was already on the table. "And the shifts?" is retrieved as shrinkage + shifts.
export function resolveFollowUp(question, thread) {
  const q = String(question || "").trim();
  const subject = thread && thread.subject;
  if (!subject || !isFollowUp(q, thread)) return { query: q, borrowed: null };
  // A follow-up that names its own subject ("and the shifts?") is searched on that
  // subject: the thread tells the reader what it is following, not the retriever.
  // Only a question with nothing to search on ("why?", "and for chat?") borrows
  // the previous subject's words as well.
  const own = tokenize(stripModeWords(q)).filter((t) => !/^\d+$/.test(t));
  if (own.length >= 2) return { query: q, borrowed: subject };
  const carried = (subject.terms || [subject.label]).join(" ");
  return { query: `${q} ${carried}`.trim(), borrowed: subject };
}

// ---------------------------------------------------------------- teaching

const STEPS_HEAD = { en: "Step by step", ar: "خطوة بخطوة" };
const CHECK_HEAD = { en: "Your turn", ar: "دورك" };

const stripMd = (s) => String(s || "").replace(/\*\*/g, "").replace(/^-\s*/, "").trim();

// The lesson without a model: the definition, then the passage's own steps in
// order, then one question whose answer is arithmetic the shelf already states.
export function buildLesson(composed, hits, glossary, { lang = "en" } = {}) {
  if (!composed) return null;
  const L = lang === "ar" ? "ar" : "en";
  const steps = [];
  const lead = stripMd(composed.lead);
  if (lead) steps.push(lead);
  for (const section of composed.sections || []) {
    for (const line of section.lines || []) {
      const plain = stripMd(line);
      if (plain && !steps.some((s) => s.toLowerCase() === plain.toLowerCase())) steps.push(plain);
    }
  }
  const cut = steps.slice(0, 5);

  // The check question: the example with its answer taken out, so the person
  // works the same sum the shelf works. Nothing is invented for it.
  let check = null;
  const example = stripMd(composed.example);
  const equation = /(\d[\d.]*(?:\s*[×xX*/+\-]\s*\(?\s*-?\d[\d.]*\s*\)?)+)\s*=\s*(-?\d[\d.]*)/.exec(example);
  if (example && equation) {
    const stated = parseFloat(equation[2]);
    // Cut the sentence at the sum: what follows the answer ("so 16 positions")
    // would hand him the figure the question is asking for.
    const upTo = example.slice(0, equation.index + equation[0].length);
    const asked = upTo.replace(equation[0], `${equation[1]} = ?`);
    const prompt = asked;
    check = { kind: "number", prompt, expected: stated, tolerance: Math.max(0.11, Math.abs(stated) * 0.008), example };
  } else if (cut.length) {
    // No arithmetic to ask for: ask for the idea in his words, and grade it on
    // whether the terms the definition turns on come back.
    const key = [...new Set(tokenize(cut[0]).filter((t) => t.length > 4))].slice(0, 6);
    check = {
      kind: "words",
      prompt: L === "ar" ? `قولي بكلامك إيه أهم حاجة في ده؟` : `Say in your own words what that comes down to.`,
      expected: key,
    };
  }
  return { steps: cut, check, head: STEPS_HEAD[L], checkHead: CHECK_HEAD[L] };
}

// Grading his answer. Numbers are checked to a tolerance; words are checked on
// whether the terms the idea turns on are in there, and a near miss is treated
// as a near miss rather than as wrong.
export function gradeCheck(check, reply) {
  if (!check) return { verdict: "none" };
  const text = String(reply || "");
  if (check.kind === "number") {
    const m = /-?\d+(?:\.\d+)?/.exec(text.replace(/,/g, ""));
    if (!m) return { verdict: "unclear" };
    const got = parseFloat(m[0]);
    if (Math.abs(got - check.expected) <= check.tolerance) return { verdict: "right", got };
    // A rounding that lands one whole unit off is the usual slip, not a miss.
    if (Math.abs(got - check.expected) <= Math.max(1, Math.abs(check.expected) * 0.1)) return { verdict: "close", got };
    return { verdict: "wrong", got, expected: check.expected };
  }
  const said = new Set(tokenize(text));
  const hit = (check.expected || []).filter((t) => said.has(t));
  if (hit.length >= Math.max(1, Math.ceil((check.expected || []).length / 3))) return { verdict: "right", hit };
  if (hit.length) return { verdict: "close", hit };
  return { verdict: "wrong", hit };
}

export function lessonReply(lesson, lang = "en") {
  if (!lesson) return "";
  const out = [`**${lesson.head}**`];
  lesson.steps.forEach((s, i) => out.push(`${i + 1}. ${s}`));
  if (lesson.check) {
    out.push("");
    out.push(`**${lesson.checkHead}:** ${lesson.check.prompt}`);
  }
  return out.join("\n");
}

// The reply to his answer to the check: confirm, or correct and say which step
// it came from. One question at a time - never a second one stacked on top.
export function feedbackReply(lesson, grade, lang = "en") {
  const ar = lang === "ar";
  if (!grade || grade.verdict === "none") return "";
  if (grade.verdict === "right") return ar ? "صح. ده بالظبط." : "That's right.";
  if (grade.verdict === "close")
    return ar
      ? `قريب. الصح ${lesson?.check?.expected ?? ""} - راجع الخطوة اللي فيها الحساب.`
      : `Close. The figure is ${lesson?.check?.expected ?? ""} - look again at the step that does the arithmetic.`;
  if (grade.verdict === "unclear") return ar ? "مش لاقي رقم في إجابتك. جرّب تحسبها وتكتب الناتج." : "I could not find a figure in that. Work it and give me the number.";
  return ar
    ? `مش مظبوط. الصح ${lesson?.check?.expected ?? ""}. الخطوة اللي فاتتك هي اللي بتقسم على (1 - النقص).`
    : `Not quite. The answer is ${lesson?.check?.expected ?? ""} - the step you missed is the one that divides by (1 - shrinkage).`;
}

// ---------------------------------------------------------------- discussion

const OPTION_HEAD = { en: "The options", ar: "الاختيارات" };
const COST_HEAD = { en: "What each costs", ar: "كل واحد بيكلفك إيه" };
const RISK_HEAD = { en: "The risk", ar: "الخطر" };
const CALL_HEAD = { en: "My call", ar: "رأيي" };
const OPEN_HEAD = { en: "Not settled by the shelf", ar: "المكتبة مش بتحسم دي" };

const num = (n, unit = "") => `${Math.round(n * 10) / 10}${unit}`;

// A decision laid out: what the options are, what each costs him in hours and
// heads, what could go wrong, and a recommendation with its reason. It is
// allowed to disagree, and it says when the shelf does not settle the point.
export function buildDecision({ question, hits = [], facts = null, lang = "en" }) {
  const L = lang === "ar" ? "ar" : "en";
  const f = facts || null;
  const options = [];
  const risks = [];
  const open = [];

  if (f && Number.isFinite(f.coverage)) {
    const short = Number.isFinite(f.shortHours) ? f.shortHours : null;
    const over = Number.isFinite(f.overHours) ? f.overHours : null;
    options.push({
      label: L === "ar" ? "تسيب الخطة زي ما هي" : "Leave the plan as it is",
      cost: [
        `coverage ${num(f.coverage, "%")}`,
        short != null ? `${num(short)}h short` : null,
        over != null ? `${num(over)}h over` : null,
      ].filter(Boolean).join(", "),
    });
    options.push({
      label: L === "ar" ? "تضيف على الذروة" : "Staff the peak",
      cost: [
        Number.isFinite(f.peakFte) ? `peak requirement ${num(f.peakFte)} FTE` : null,
        Number.isFinite(f.paidHours) ? `${num(f.paidHours)} paid hours` : null,
      ].filter(Boolean).join(", "),
    });
    if (over != null && over > 0) {
      risks.push(
        L === "ar"
          ? `${num(over)} ساعة مدفوعة مش مستغلة: تكلفة من غير خدمة.`
          : `${num(over)} paid hours with no contacts behind them: cost without service.`,
      );
    }
    if (short != null && short > 0) {
      risks.push(
        L === "ar" ? `${num(short)} ساعة ناقصة: الخدمة هتنزل قبل التكلفة.` : `${num(short)} hours short: service falls before cost does.`,
      );
    }
  } else {
    options.push({
      label: L === "ar" ? "من غير أرقام الخطة" : "Without the plan's numbers",
      cost: L === "ar" ? "ارفع الملف أو ابنِ الخطة الأول وأنا أحسب كل اختيار." : "load the file or build the plan first and I will cost each option.",
    });
  }

  // What the shelf itself says about the trade, and what it does not.
  const trade = hits
    .map((h) => (h.chunk ? h.chunk : h))
    .filter((c) => /trade|occupancy|service level|cost|risk|abandon/i.test(`${c.section} ${c.text}`))
    .slice(0, 2);
  for (const c of trade) {
    const sentence = String(c.text)
      .split(/(?<=[.!?])\s+/)
      .find((s) => /trade|occupancy|service level|abandon|cost/i.test(s));
    if (sentence) risks.push(sentence.trim());
  }
  if (!trade.length) open.push(L === "ar" ? "مفيش مقطع في المكتبة بيحسم النقطة دي، فالرأي تحت مبني على أرقامك." : "no passage covers this point, so the call below rests on your numbers alone.");

  let call = null;
  if (f && Number.isFinite(f.coverage)) {
    if (f.coverage < 99.5 && Number.isFinite(f.shortHours) && f.shortHours > 0)
      call = L === "ar" ? "زوّد لحد ما التغطية توصل 100%، وبعدين شوف الزيادة في الساعات المدفوعة." : "close the gap first - the shortfall costs service, which is harder to win back than the paid hours are to explain.";
    else if (Number.isFinite(f.overHours) && f.overHours > 0)
      call = L === "ar" ? "متزوّدش. عندك ساعات زيادة أصلاً، والفلوس اللي هتصرفها مش هتشتري خدمة." : "do not add. You are already paying for hours nobody needs, and more spend buys no service.";
    else call = L === "ar" ? "الأرقام مش بتقول زوّد ولا قلل؛ القرار هنا عن الحاجة للاحتياط مش عن الرياضة." : "the numbers do not argue for either move; the decision here is about how much buffer you want, not about the arithmetic.";
  }
  return { options, risks, open, call, heads: { options: OPTION_HEAD[L], cost: COST_HEAD[L], risk: RISK_HEAD[L], call: CALL_HEAD[L], open: OPEN_HEAD[L] } };
}

export function decisionReply(decision) {
  if (!decision) return "";
  const h = decision.heads;
  const out = [];
  if (decision.options.length) {
    out.push(`**${h.options}**`);
    for (const o of decision.options) out.push(`- **${o.label}** - ${o.cost}`);
  }
  if (decision.risks.length) {
    out.push("");
    out.push(`**${h.risk}**`);
    for (const r of decision.risks) out.push(`- ${r}`);
  }
  if (decision.call) {
    out.push("");
    out.push(`**${h.call}:** ${decision.call}`);
  }
  if (decision.open.length) {
    out.push("");
    out.push(`**${h.open}:** ${decision.open.join(" ")}`);
  }
  return out.join("\n");
}

// ---------------------------------------------------------------- one turn

// The whole turn for a knowledge question, in whichever mode it arrived: the
// composed answer is the base, a lesson or a decision is built on top of it, and
// the check runs over whatever is about to be shown.
export function knowledgeTurn({ question, index, hits, glossary, thread, facts = null, mode = null, assumptions = [] }) {
  const chosen = mode || detectMode(question);
  const lang = AR.test(String(question || "")) ? "ar" : "en";
  const composed = composeAnswer(index, glossary, question, hits);
  if (!composed) return null;
  let reply = "";
  let lesson = null;
  let decision = null;

  if (chosen === MODE.teach) {
    lesson = buildLesson(composed, hits, glossary, { lang });
    reply = lessonReply(lesson, lang);
  } else if (chosen === MODE.discuss) {
    // A decision is the answer: laying a general shelf answer on top of it is the
    // noise he complained about. The trade-offs are quoted inside the decision.
    decision = buildDecision({ question, hits, facts, lang });
    const source = (composed.sources || [])[0];
    reply = decisionReply(decision);
    if (source) reply += `\n\nSource: ${source.title} - ${source.section}`;
  } else {
    reply = renderAnswer(composed);
  }

  // The check under whatever is about to be shown. A decision is checked on what
  // it can be checked on: its risk lines are shelf sentences and must trace, its
  // costs are arithmetic over his own plan, and the verdict says which is which.
  if (chosen === MODE.discuss && decision) {
    const support = hits.map((h) => (h.chunk ? h.chunk : h));
    const kept = [];
    const dropped = [];
    for (const risk of decision.risks) {
      const tokens = new Set(tokenize(risk));
      const traced = support.some((c) => {
        const have = new Set(tokenize(`${c.section} ${c.text}`));
        let hit = 0;
        for (const t of tokens) if (have.has(t)) hit += 1;
        return tokens.size && hit / tokens.size >= 0.5;
      });
      if (traced) kept.push(risk);
      else dropped.push(risk);
    }
    decision.risks = kept;
    const figures = decision.options.reduce((n, o) => n + ((o.cost.match(/\d+(?:\.\d+)?/g) || []).length ? 1 : 0), 0);
    const passages = new Set((composed.sources || []).map((s) => `${s.title}|${s.section}`)).size;
    const ar = lang === "ar";
    const parts = [
      ar ? `اتأكد من ${passages} مقطع، و${figures} رقم من خطتك` : `Checked against ${passages} passage${passages === 1 ? "" : "s"}, ${figures} figure${figures === 1 ? "" : "s"} from your plan`,
    ];
    if (dropped.length) parts.push(ar ? `${dropped.length} خطر مش مسنود بمصدر اتشال` : `${dropped.length} risk line could not be traced and was dropped`);
    if (decision.open.length) parts.push(ar ? "المكتبة مش بتحسم النقطة" : "the shelf does not settle the point");
    const factsList = facts ? Object.values(facts).filter((v) => Number.isFinite(v)) : [];
    const allowed = [];
    for (const t of (glossary && glossary.terms) || []) {
      for (const field of [t.en, t.ar, t.practiceEn, t.practiceAr, t.exampleEn, t.exampleAr]) {
        for (const n of String(field || "").match(/\d+(?:\.\d+)?/g) || []) allowed.push(n);
      }
    }
    const second = challengeText(reply, { hits, question, facts: factsList, assumptions, allowed, lang });
    return {
      mode: chosen,
      reply: second.text || reply,
      lesson,
      decision,
      composed: null,
      verdict: { ok: !dropped.length, passages, figures, corrections: [], unconfirmed: dropped.map((d) => ({ text: d, where: "risk" })), lang },
      verdictLine: [parts.join(" - "), second.line].filter(Boolean).join(" · "),
      second: second.changes,
      lang,
    };
  }

  const checked = verifyAnswer({ ...composed, lead: composed.lead }, { hits, glossary });
  const verdict = checked.verdict;

  // The second pass, on the text that is about to be shown: it tries to break the
  // answer rather than confirm it, and what it finds is fixed here, before the
  // reader sees it - not annotated afterwards.
  const factsList = facts ? Object.values(facts).filter((v) => Number.isFinite(v)) : [];
  // Numbers the glossary already states are sourced, not invented, so they are
  // allowed before the uncosted-figure rule looks at the answer.
  const allowed = [];
  for (const t of (glossary && glossary.terms) || []) {
    for (const field of [t.en, t.ar, t.practiceEn, t.practiceAr, t.exampleEn, t.exampleAr]) {
      for (const n of String(field || "").match(/\d+(?:\.\d+)?/g) || []) allowed.push(n);
    }
  }
  const second = challengeText(reply, { hits, question, facts: factsList, assumptions, allowed, lang });
  const finalReply = second.text || reply;
  const verdictLine = [checked.line, second.line].filter(Boolean).join(" · ");
  return {
    mode: chosen,
    reply: finalReply,
    lesson,
    decision,
    composed: checked.result,
    verdict,
    verdictLine,
    second: second.changes,
    lang,
  };
}

// What the conversation is now about: the subject the next follow-up borrows.
export function subjectOf(question, hits) {
  const chunk = hits && hits[0] ? hits[0].chunk || hits[0] : null;
  if (!chunk) return null;
  const asked = tokenize(question).filter((t) => !/^\d+$/.test(t));
  const inText = new Set(tokenize(`${chunk.section || ""} ${chunk.text || ""}`));
  const terms = asked.filter((t) => inText.has(t)).slice(0, 3);
  return { label: chunk.section || terms[0] || "that", terms: terms.length ? terms : tokenize(chunk.section || "").slice(0, 3) };
}
