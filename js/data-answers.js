// Answers about the file he loaded, computed here rather than guessed.
//
// The model is never asked to do arithmetic on a summary it half-read: every
// figure below comes from the same engine functions the planner uses, and the
// page hands the model the computed result. When the file does not hold what
// the question asks for, this says so and names what the file does hold.

import { computeRequirements, applyShrinkage, intervalView, intervalDetail, shortfallPlan, fmtTime, round } from "./engine.js";
import { tableStats, detectColumns } from "./files.js";

const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

// He types on a phone and by voice: Arabic-Indic digits have to read as numbers.
export function asciiDigits(s) {
  return String(s ?? "")
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)));
}

export function hasArabic(s) {
  return /[\u0600-\u06FF]/.test(String(s ?? ""));
}

const norm = (s) => asciiDigits(s).toLowerCase();

const n1 = (v) => (Number.isFinite(Number(v)) ? String(round(Number(v), 1)) : "-");
const pct = (v) => `${round(Number(v) || 0, 1)}%`;

// ------------------------------------------------------------------- source

// What the loaded numbers came from, as the page should print it.
export function dataSource(state) {
  const src = state.forecastSource;
  const day = state.days?.[state.selectedDay] || state.days?.[0] || null;
  const label = src?.file || state.forecast?.date || "the loaded file";
  return {
    file: label,
    sheet: src?.sheet || null,
    day: day?.label || state.forecast?.date || null,
    sample: Boolean(src?.sample),
  };
}

// --------------------------------------------------------------- the series

// The compact, faithful view of the loaded file: the interval series, the
// totals, the peak, the requirement and the gaps. This is what the model is
// given, so a question about "the sheet" is answered from the sheet.
export function dataBrief(state, { maxRows = 48 } = {}) {
  const f = state.forecast;
  if (!f) return "";
  const s = f.summary;
  const out = [];
  const src = dataSource(state);
  out.push(
    `The file: ${src.file}${src.sheet ? ` / ${src.sheet}` : ""}${state.days.length > 1 ? ` (${state.days.length} days; showing ${src.day})` : ""}.`,
  );
  out.push(
    `Totals: ${s.totalVolume} contacts, ${n1(s.workloadHours)} workload hours, weighted AHT ${s.avgAhtSec}s, ` +
      `${s.intervalCount} intervals of ${s.intervalMin} min, ${s.openClose}. Peak volume ${s.peakVolume} at ${s.peakTime}.`,
  );
  if (state.days.length > 1) {
    const days = state.days.map((d) => ({ label: d.label, volume: d.forecast.summary.totalVolume }));
    const top = days.reduce((a, b) => (b.volume > a.volume ? b : a), days[0]);
    out.push(`Days in the file: ${days.map((d) => `${d.label} ${d.volume}`).join(", ")}. Busiest day: ${top.label} (${top.volume} contacts).`);
  }
  const req = state.requirements || computeRequirements(f, state.params);
  const staff = state.staffing || applyShrinkage(req, state.params.shrinkagePct, state.params.absencePct);
  out.push(
    `Requirement: peak ${n1(req.summary.peakRequired)} productive agents at ${req.summary.peakTime}, ` +
      `${n1(req.summary.requiredHours)} productive hours; after ${state.params.shrinkagePct}% shrinkage and ${state.params.absencePct}% absence ` +
      `the commitment peaks at ${n1(staff.summary.peakGross)} (${n1(staff.summary.grossHours)} agent-hours).`,
  );
  if (state.evaluation) {
    const m = state.evaluation.metrics;
    out.push(
      `The plan: ${m.shiftCount} shifts, ${n1(m.scheduledHours)} paid hours, coverage ${pct(m.coveragePct)} of intervals, modelled service level ${pct(m.estDaySL * 100)}, ` +
        `${n1(m.understaffHours)} agent-hours under and ${n1(m.overstaffHours)} over. Worst interval ${m.worstInterval?.time || "-"} (${n1(m.worstInterval?.gap)} against the commitment).`,
    );
    const under = m.underIntervals.length;
    out.push(
      under
        ? `Short intervals (${under}): ${m.underIntervals.map((i) => `${i.time} ${i.gap}`).join(", ")}.`
        : "Short intervals: none, every interval is covered to its commitment.",
    );
  } else {
    out.push("The plan: not built yet for this day.");
  }
  const rows = state.evaluation ? intervalView(staff, state.evaluation, f).rows : null;
  out.push("", "Interval series (time | volume | AHT s | required productive | commitment after shrinkage+absence | on the roster | variance):");
  if (rows && rows.length <= maxRows) {
    for (const r of rows) out.push(`${r.time} | ${r.volume} | ${r.ahtSec} | ${n1(r.required)} | ${r.commitment} | ${n1(r.heads)} | ${r.variance >= 0 ? "+" : ""}${n1(r.variance)}`);
  } else if (rows) {
    const short = new Set(state.evaluation.metrics.underIntervals.map((i) => i.time));
    const keep = rows.filter((r, i) => short.has(r.time) || i % Math.ceil(rows.length / 32) === 0);
    for (const r of keep) out.push(`${r.time} | ${r.volume} | ${r.ahtSec} | ${n1(r.required)} | ${r.commitment} | ${n1(r.heads)} | ${r.variance >= 0 ? "+" : ""}${n1(r.variance)}`);
    out.push(`(${rows.length - keep.length} further intervals omitted; the full series is on the page.)`);
  } else {
    for (const i of f.intervals) out.push(`${fmtTime(i.startMin)} | ${i.volume} | ${i.ahtSec} | - | - | - | -`);
  }
  return out.join("\n");
}

// ---------------------------------------------------------------- the intents

// What is he asking about, in his words. English and Egyptian Arabic. The order
// matters: a what-if is a what-if before it is a peak, and a missing-shifts
// question is a gap question with a different answer.
export function classifyDataQuestion(state, message) {
  const text = norm(message);
  if (!text.trim()) return null;
  const f = state.forecast;

  // what if AHT / service level / shrinkage changes
  if (/what\s*(if|happens if)|whats? the impact|لو |لو ال|ايه لو|إيه لو|يحصل ايه لو/.test(text) && /aht|sl|service|shrink|غياب|shrinkage|معدل|اداء|أداء/.test(text)) {
    const ahtPct = pickPct(text, /aht|average handle time|معدل المعالجة|ال AHT/);
    const sl = pickServiceLevel(text);
    const shrink = pickPct(text, /shrink|shrinkage|غياب/);
    if (ahtPct != null || sl != null || shrink != null) return { kind: "what_if", ahtPct, sl, shrink };
  }

  // missing shifts: which shifts are missing, what would cover the gap
  if (/(missing|need more|extra)\s+shifts?|shifts? (are )?missing|which shifts|شيفتات ناقصة|شيفت ناقص|محتاج شيفتات|شيفتات زيادة|كام شيفت ناقص/.test(text)) {
    return { kind: "missing_shifts" };
  }

  // the requirement at a time
  const time = pickTime(text, f);
  if (time && /(requirement|required|need|needed|agents?|headcount|staff|how many|مطلوب|محتاج|كام واحد|عدد|فريق|موظف)/.test(text)) {
    return { kind: "requirement_at", time };
  }

  // how much the plan misses by
  if (/(how much|by how much|how many|بكام|بقد ايه|قد ايه|كام).{0,40}(miss|short|gap|behind|ناقص|نقص|فجوة)/.test(text) || /(miss|short|gap|فجوة|نقص).{0,30}(by|كام|بكام)/.test(text)) {
    return { kind: "gap_size" };
  }

  // where the shortfall is
  if (/shortfall|short of|short in|under-?cover|understaff|shortage|not covered|gap|فجوة|الفجوة|ناقص|نقص|مش مغطي|مش كفاية|قصر|مقصر|تحت المطلوب|ضيق/.test(text)) {
    return { kind: "shortfall" };
  }

  // how the plan is doing
  if (
    /how('s| is| was) (the|my) plan|plan (health|status|doing)|my (coverage|service level|sl|occupancy|paid hours)|coverage (today|now|of the plan)|occupancy (today|now)|paid hours (today|in the plan)|الخطة عاملة ايه|خطتي|التغطية كام|الاشغال كام|مستوى الخدمة كام/.test(
      text,
    )
  ) {
    return { kind: "plan_health" };
  }

  // the shape of the file itself
  if (/(what|which) (hours|window|times)|how many intervals|how many rows|data (range|cover)|الفترة الزمنية|من كام لكام|كام فترة|كام صف|بيغطي ايه/.test(text)) {
    return { kind: "window" };
  }

  // totals
  if (/total|how many (calls|contacts|volumes?|calls)|sum of|overall volume|اجمالي|إجمالي|مجموع|كام مكالمة|حجم العمل|اجمالي الحجم/.test(text)) {
    return { kind: "totals" };
  }

  // a named column: "what is the max of AHT", "does the file have a site column"
  const wantsNumber = /max|min|average|mean|sum|highest|lowest|أعلى|اعلى|أقل|اقل|متوسط|مجموع/.test(text);
  const col = pickColumn(state, message, { numeric: wantsNumber });
  if (col) return { kind: "column_stats", column: col };

  // the peak interval or day
  if (/peak|busiest|busy|highest|max(imum)?|ذروة|الذروة|أعلى|اعلى|أكبر|اكبر|اكتر وقت|أكتر وقت|وقت الضغط/.test(text)) {
    return { kind: "peak" };
  }

  // a column question about a column that is not there: the answer names what
  // the file does hold instead of picking a column that looks close.
  const missingCol = columnPhrase(message);
  if (missingCol) return { kind: "column_stats", column: missingCol };

  return null;
}

// "the average of Handle Time", "the Site column": the phrase he used, so the
// refusal can repeat it back.
function columnPhrase(message) {
  const t = asciiDigits(message);
  const m = t.match(/(?:average|mean|max|min|sum|total|of|column)\s+(?:the\s+)?([A-Za-z][\w /-]{1,30})/i);
  if (!m) return null;
  const phrase = m[1].replace(/\b(column|values?|in the file|from the file)\b/gi, "").trim();
  return phrase.length >= 2 ? phrase : null;
}

function pickPct(text, cue) {
  const m = cue.test(text) ? text.match(new RegExp(`([+-]?\\d+(?:\\.\\d+)?)\\s*%`)) : null;
  if (m) return Number(m[1]);
  // "AHT up 10" / "aht +10" / "ارفع ال AHT 10"
  const m2 = cue.test(text) ? text.match(/(?:up|down|increase|decrease|by|زود|قلل|ارفع|نزل)\s*([+-]?\d+(?:\.\d+)?)/) : null;
  return m2 ? Number(m2[1]) : null;
}

function pickServiceLevel(text) {
  const m = text.match(/(?:sl|service level|مستوى الخدمة)\D{0,12}(\d{2})\s*%?/);
  if (!m) return null;
  const v = Number(m[1]);
  return v > 10 ? v / 100 : v;
}

// A time in the question, resolved to a minute of the day inside the file's
// window. "at 3" on an 08:00-22:00 file means 15:00, not 03:00.
export function pickTime(text, forecast) {
  const t = asciiDigits(text);
  const cands = [];
  let m;
  const re1 = /(\d{1,2}):(\d{2})\s*(am|pm)?/g;
  while ((m = re1.exec(t))) {
    // "الساعة 7:30" is the hour he works, not the small hours: the cue before the
    // number is what makes a morning hour readable as the afternoon.
    const before = t.slice(Math.max(0, m.index - 16), m.index);
    cands.push({ h: +m[1], mm: +m[2], ap: m[3], exact: true, cue: /الساعة|الساعه/.test(before) });
  }
  // Not the hour half of an HH:MM: "at 03:00" is one time, not 03:00 and 03.
  const re2 = /(?:at|around|by|الساعة|الساعه|على|في)\s+(\d{1,2})(?!\d)(?!\s*:\d{2})\s*(am|pm)?/g;
  while ((m = re2.exec(t))) cands.push({ h: +m[1], mm: 0, ap: m[2], cue: /الساعة|الساعه/.test(m[0]) });
  if (!cands.length) return null;
  const open = forecast?.openMin ?? 0;
  const close = forecast?.closeMin ?? 1440;
  const resolved = [];
  for (const c of cands) {
    if (c.h > 24 || c.mm > 59) continue;
    let h = c.h;
    if (c.ap === "pm" && h < 12) h += 12;
    if (c.ap === "am" && h === 12) h = 0;
    let min = h * 60 + c.mm;
    if (min < open || min >= close) {
      // A bare hour reads as the working day: "at 3" on an 08:00-22:00 file is
      // 15:00, and so is "الساعة 7:30". An explicit English "at 03:00" stays
      // 03:00 and is reported as outside the file, because on a night line that
      // is a real question and guessing would answer a different one.
      const shiftable = (!c.ap && !c.exact) || (c.cue && min < open);
      const shifted = shiftable && h < 12 ? (h + 12) * 60 + c.mm : min;
      if (shifted >= open && shifted < close) min = shifted;
    }
    resolved.push({ min, label: fmtTime(min), inside: min >= open && min < close });
  }
  if (!resolved.length) return null;
  return resolved.find((r) => r.inside) || resolved[0];
}

function pickColumn(state, message, { numeric = false } = {}) {
  const text = norm(message);
  const sheets = (state.files || []).flatMap((f) => f.sheets || []);
  if (!sheets.length) return null;
  const looksLikeValueQuestion = /max|min|highest|lowest|average|mean|sum|distinct|how many|does the file|is there|has a|column|أعلى|اعلى|أقل|اقل|متوسط|مجموع|عمود/.test(text);
  if (!looksLikeValueQuestion) return null;
  for (const sheet of sheets) {
    for (const h of sheet.headers || []) {
      const name = norm(h).trim();
      if (name.length < 2) continue;
      // "the average of Handle Time" is not a question about a Time column:
      // when he is asking for a figure, only a numeric column can answer it.
      if (numeric && sheet.columns.find((c) => c.name === h)?.type !== "number") continue;
      if (text.includes(name)) return h;
    }
  }
  return null;
}

// ----------------------------------------------------------------- answers

// Turn the intent into figures computed from the loaded data, plus a plain
// headline in the language he asked in. `covered:false` means the file does
// not hold the answer, and says what it does hold instead.
export function answerDataQuestion(state, intent) {
  const ar = intent.ar;
  const L = (en, arText) => (ar ? arText : en);
  // A column question is about the sheet as a table, not about the intraday
  // plan: it is answered whether or not the sheet loaded as a forecast.
  if (intent.kind === "column_stats") return columnAnswer(state, intent, L);
  const f = state.forecast;
  if (!f) {
    return {
      covered: false,
      intent,
      reason: L(
        "No file is loaded, so there is nothing to read the answer from. Attach a forecast sheet, or press Sample day, and ask again.",
        "مفيش ملف متحمّل، فمفيش داتا أجاوب منها. ارفع شيت الفوركاست أو دوس Sample day واسأل تاني.",
      ),
    };
  }
  const src = dataSource(state);
  const req = state.requirements || computeRequirements(f, state.params);
  const staff = state.staffing || applyShrinkage(req, state.params.shrinkagePct, state.params.absencePct);
  const ev = state.evaluation;
  const m = ev?.metrics || null;
  const base = { covered: true, intent, source: src, figures: [] };

  const needPlan = ["shortfall", "gap_size", "missing_shifts", "plan_health"].includes(intent.kind);
  if (needPlan && !ev) {
    return {
      covered: true,
      intent,
      source: src,
      kind: "no_plan",
      headline: L(
        `The requirement is loaded but no roster plan is built for ${src.day || "this day"} yet: the peak is ${n1(req.summary.peakRequired)} productive agents at ${req.summary.peakTime}, ${n1(staff.summary.peakGross)} on the roster after ${state.params.shrinkagePct}% shrinkage and ${state.params.absencePct}% absence. Build the plan and I can say where it falls short.`,
        `الاحتياج متحمّل بس مفيش خطة شيفتات مبنية لـ${src.day || "اليوم دا"}: الذروة ${n1(req.summary.peakRequired)} فرد إنتاجي الساعة ${req.summary.peakTime}، و${n1(staff.summary.peakGross)} على الجدول بعد ${state.params.shrinkagePct}% shrinkage و${state.params.absencePct}% غياب. ابني الخطة وأقولك فين النقص.`,
      ),
      figures: [
        { label: "Peak requirement", value: `${n1(req.summary.peakRequired)} at ${req.summary.peakTime}` },
        { label: "On the roster at the peak", value: n1(staff.summary.peakGross) },
      ],
    };
  }

  if (intent.kind === "totals" || intent.kind === "window") {
    const s = f.summary;
    base.figures = [
      { label: "Contacts", value: String(s.totalVolume) },
      { label: "Workload", value: `${n1(s.workloadHours)} h` },
      { label: "Weighted AHT", value: `${s.avgAhtSec}s` },
      { label: "Intervals", value: `${s.intervalCount} × ${s.intervalMin} min, ${s.openClose}` },
    ];
    base.headline = L(
      `The file covers ${s.openClose} in ${s.intervalMin}-minute intervals: ${s.intervalCount} intervals, ${s.totalVolume} contacts, ${n1(s.workloadHours)} workload hours at a weighted AHT of ${s.avgAhtSec}s. Peak volume ${s.peakVolume} at ${s.peakTime}.`,
      `الملف بيغطي ${s.openClose} بفترات ${s.intervalMin} دقيقة: ${s.intervalCount} فترة، ${s.totalVolume} مكالمة، ${n1(s.workloadHours)} ساعة عمل بمتوسط AHT ${s.avgAhtSec} ثانية. أعلى حجم ${s.peakVolume} الساعة ${s.peakTime}.`,
    );
    if (state.days.length > 1) {
      const days = state.days.map((d) => ({ label: d.label, volume: d.forecast.summary.totalVolume }));
      const top = days.reduce((a, b) => (b.volume > a.volume ? b : a), days[0]);
      base.figures.push({ label: "Busiest day", value: `${top.label} (${top.volume})` });
      base.headline += L(
        ` The file holds ${days.length} days; the busiest is ${top.label} with ${top.volume} contacts.`,
        ` الملف فيه ${days.length} يوم؛ الأكبر ${top.label} بـ${top.volume} مكالمة.`,
      );
    }
    return base;
  }

  if (intent.kind === "peak") {
    const peakReq = req.summary;
    base.figures = [
      { label: "Peak volume", value: `${f.summary.peakVolume} at ${f.summary.peakTime}` },
      { label: "Peak requirement", value: `${n1(peakReq.peakRequired)} at ${peakReq.peakTime}` },
      { label: "On the roster at the peak", value: n1(staff.summary.peakGross) },
    ];
    base.headline = L(
      `The busiest interval is ${f.summary.peakTime} with ${f.summary.peakVolume} contacts. That is also where the requirement peaks: ${n1(peakReq.peakRequired)} productive agents, ${n1(staff.summary.peakGross)} on the roster after ${state.params.shrinkagePct}% shrinkage and ${state.params.absencePct}% absence.`,
      `أعلى فترة ${f.summary.peakTime} بـ${f.summary.peakVolume} مكالمة، وعندها أعلى احتياج: ${n1(peakReq.peakRequired)} فرد إنتاجي، و${n1(staff.summary.peakGross)} على الجدول بعد ${state.params.shrinkagePct}% shrinkage و${state.params.absencePct}% غياب.`,
    );
    if (state.days.length > 1) {
      const days = state.days.map((d) => {
        const r = d.requirements || computeRequirements(d.forecast, state.params);
        return { label: d.label, volume: d.forecast.summary.totalVolume, peak: r.summary.peakRequired, peakTime: r.summary.peakTime };
      });
      const top = days.reduce((a, b) => (b.volume > a.volume ? b : a), days[0]);
      base.figures.push({ label: "Busiest day", value: `${top.label} (${top.volume})` });
      base.headline += L(
        ` Over the ${days.length} days in the file, ${top.label} is the heaviest (${top.volume} contacts, ${n1(top.peak)} needed at ${top.peakTime}).`,
        ` على مدى ${days.length} يوم في الملف، ${top.label} هو الأثقل (${top.volume} مكالمة، ${n1(top.peak)} مطلوب الساعة ${top.peakTime}).`,
      );
    }
    return base;
  }

  if (intent.kind === "requirement_at") {
    const t = intent.time;
    const detail = ev ? intervalDetail(ev, f, t.label) : null;
    const idx = f.intervals.findIndex((i) => i.startMin === t.min);
    if (idx < 0) {
      return {
        covered: false,
        intent,
        reason: L(
          `The file runs ${f.summary.openClose}; there is no interval at ${t.label} in it.`,
          `الملف من ${f.summary.openClose}؛ مفيش فترة الساعة ${t.label} فيه.`,
        ),
      };
    }
    const row = detail || { ...req.perInterval[idx], ...staff.perInterval[idx] };
    const required = detail ? row.required : row.required;
    const commitment = detail ? row.grossRequired : row.grossRequired;
    base.figures = [
      { label: `Requirement at ${t.label}`, value: `${n1(required)} productive` },
      { label: "Commitment after shrinkage", value: n1(commitment) },
      { label: "Volume / AHT", value: `${row.volume} / ${row.ahtSec}s` },
    ];
    if (detail) {
      base.figures.push({ label: "On the roster", value: `${n1(detail.staffed)} (${detail.delta >= 0 ? "+" : ""}${n1(detail.delta)})` });
      base.headline = L(
        `At ${detail.time} the requirement is ${n1(required)} productive agents, ${n1(commitment)} on the roster once ${state.params.shrinkagePct}% shrinkage and ${state.params.absencePct}% absence are counted. The plan has ${n1(detail.staffed)} there: ${detail.delta < -0.34 ? `${n1(-detail.delta)} short` : detail.delta > 0.34 ? `${n1(detail.delta)} over` : "on plan"}. Volume ${row.volume}, AHT ${row.ahtSec}s, occupancy ${pct((row.occupancy || 0) * 100)}, modelled service level ${pct((row.sl || 0) * 100)}.`,
        `الساعة ${detail.time} الاحتياج ${n1(required)} فرد إنتاجي، و${n1(commitment)} على الجدول بعد ${state.params.shrinkagePct}% shrinkage و${state.params.absencePct}% غياب. الخطة فيها ${n1(detail.staffed)}: ${detail.delta < -0.34 ? `ناقص ${n1(-detail.delta)}` : detail.delta > 0.34 ? `زيادة ${n1(detail.delta)}` : "مطابقة للخطة"}. الحجم ${row.volume}، الـAHT ${row.ahtSec} ثانية، الإشغال ${pct((row.occupancy || 0) * 100)}، ومستوى الخدمة الموديل ${pct((row.sl || 0) * 100)}.`,
      );
    } else {
      base.headline = L(
        `At ${t.label} the requirement is ${n1(required)} productive agents, ${n1(commitment)} on the roster after ${state.params.shrinkagePct}% shrinkage and ${state.params.absencePct}% absence. Volume ${row.volume}, AHT ${row.ahtSec}s. No roster plan is built yet, so there is nothing to compare it against.`,
        `الساعة ${t.label} الاحتياج ${n1(required)} فرد إنتاجي، و${n1(commitment)} على الجدول بعد ${state.params.shrinkagePct}% shrinkage و${state.params.absencePct}% غياب. الحجم ${row.volume}، الـAHT ${row.ahtSec} ثانية. مفيش خطة شيفتات مبنية، فمفيش حاجة أقارن بيها.`,
      );
    }
    return base;
  }

  if (intent.kind === "shortfall" || intent.kind === "gap_size" || intent.kind === "missing_shifts") {
    const view = intervalView(staff, ev, f);
    const blocks = underBlocks(view.rows, f.intervalMin);
    const worst = view.summary.worst;
    const gap = {
      worstHeads: worst ? round(-worst.variance, 1) : 0,
      worstAt: worst ? worst.time : null,
      underHours: m.understaffHours,
      overHours: m.overstaffHours,
      blocks,
      underIntervals: view.summary.underIntervals,
      intervals: view.summary.intervals,
      sharePct: round((view.summary.underIntervals / view.summary.intervals) * 100, 0),
      coveragePct: m.coveragePct,
    };
    base.gap = gap;
    base.figures = [
      { label: "Short intervals", value: `${gap.underIntervals} of ${gap.intervals} (${gap.sharePct}%)` },
      { label: "Worst shortfall", value: worst ? `${n1(gap.worstHeads)} heads at ${gap.worstAt}` : "none" },
      { label: "Under / over the day", value: `${n1(gap.underHours)} h under, ${n1(gap.overHours)} h over` },
      { label: "Coverage", value: pct(gap.coveragePct) },
    ];
    if (!gap.underIntervals) {
      base.headline = L(
        `No shortfall in ${src.day || "this day"}: all ${gap.intervals} intervals are covered to their commitment, ${n1(gap.overHours)} agent-hours over across the day, coverage ${pct(gap.coveragePct)}.`,
        `مفيش نقص في ${src.day || "اليوم دا"}: كل ${gap.intervals} فترة مغطاة لحد الالتزام، و${n1(gap.overHours)} ساعة-فرد زيادة على مدار اليوم، التغطية ${pct(gap.coveragePct)}.`,
      );
      return base;
    }
    const blockText = blocks.map((b) => `${b.from}-${b.to} (${n1(b.worst)} ${L("short", "نقص")})`).join(", ");
    if (intent.kind === "gap_size") {
      const plan = shortfallPlan(ev, f, state.params, {});
      base.figures.push({ label: "What would close it", value: plan.recommendation.choice });
      base.headline = L(
        `The plan misses by ${n1(gap.worstHeads)} heads at its worst interval (${gap.worstAt}), and ${n1(gap.underHours)} agent-hours across the day. It is short in ${gap.underIntervals} of ${gap.intervals} intervals (${gap.sharePct}%), while running ${n1(gap.overHours)} agent-hours over elsewhere. ${plan.recommendation.reason}`,
        `الخطة ناقصة ${n1(gap.worstHeads)} فرد في أسوأ فترة (${gap.worstAt})، و${n1(gap.underHours)} ساعة-فرد على مدار اليوم. النقص في ${gap.underIntervals} من ${gap.intervals} فترة (${gap.sharePct}%)، وفي نفس الوقت فيه ${n1(gap.overHours)} ساعة-فرد زيادة في حتت تانية. ${plan.recommendation.reason}`,
      );
      return base;
    }
    if (intent.kind === "missing_shifts") {
      const plan = shortfallPlan(ev, f, state.params, {});
      base.figures.push({ label: "Blocks to cover", value: blocks.map((b) => `${b.from}-${b.to}`).join(", ") });
      base.figures.push({ label: "Cheapest fix it finds", value: plan.recommendation.choice });
      base.headline = L(
        `The gaps sit in ${blocks.length} block${blocks.length === 1 ? "" : "s"}: ${blockText}. A pattern change, overtime or a class each close a different part of it - the planner's pick for this shape is ${plan.recommendation.choice}. ${plan.recommendation.reason}`,
        `الفجوات في ${blocks.length} بلوك: ${blockText}. تغيير الباترن أو أوفرتايم أو كلاس بيسدوا حتت مختلفة - اختيار المخطط للشكل دا ${plan.recommendation.choice}. ${plan.recommendation.reason}`,
      );
      return base;
    }
    base.headline = L(
      `Short in ${gap.underIntervals} of ${gap.intervals} intervals (${gap.sharePct}% of the day): ${blockText}. Worst is ${gap.worstAt} at ${n1(gap.worstHeads)} heads under. Across the day that is ${n1(gap.underHours)} agent-hours under against ${n1(gap.overHours)} over, coverage ${pct(gap.coveragePct)}.`,
      `النقص في ${gap.underIntervals} من ${gap.intervals} فترة (${gap.sharePct}% من اليوم): ${blockText}. الأسوأ ${gap.worstAt} بنقص ${n1(gap.worstHeads)} فرد. على مدار اليوم دا ${n1(gap.underHours)} ساعة-فرد ناقصة مقابل ${n1(gap.overHours)} زيادة، والتغطية ${pct(gap.coveragePct)}.`,
    );
    return base;
  }

  if (intent.kind === "plan_health") {
    base.figures = [
      { label: "Shifts", value: String(m.shiftCount) },
      { label: "Paid hours", value: `${n1(m.scheduledHours)} h` },
      { label: "Coverage", value: pct(m.coveragePct) },
      { label: "Modelled service level", value: pct(m.estDaySL * 100) },
      { label: "Under / over", value: `${n1(m.understaffHours)} h / ${n1(m.overstaffHours)} h` },
    ];
    base.headline = L(
      `The plan for ${src.day || "this day"}: ${m.shiftCount} shifts, ${n1(m.scheduledHours)} paid hours, ${pct(m.coveragePct)} of intervals covered, modelled service level ${pct(m.estDaySL * 100)}. It is ${n1(m.understaffHours)} agent-hours under and ${n1(m.overstaffHours)} over; the worst interval is ${m.worstInterval?.time} (${n1(m.worstInterval?.gap)}).`,
      `خطة ${src.day || "اليوم دا"}: ${m.shiftCount} شيفت، ${n1(m.scheduledHours)} ساعة مدفوعة، تغطية ${pct(m.coveragePct)}، ومستوى الخدمة الموديل ${pct(m.estDaySL * 100)}. ناقص ${n1(m.understaffHours)} ساعة-فرد وزيادة ${n1(m.overstaffHours)}؛ أسوأ فترة ${m.worstInterval?.time} (${n1(m.worstInterval?.gap)}).`,
    );
    return base;
  }

  if (intent.kind === "what_if") {
    const params = { ...state.params };
    if (intent.sl != null) params.targetSL = Math.min(0.99, Math.max(0.1, intent.sl));
    if (intent.shrink != null) params.shrinkagePct = Math.min(90, Math.max(0, intent.shrink));
    const scenarioForecast =
      intent.ahtPct != null
        ? { ...f, intervals: f.intervals.map((i) => ({ ...i, ahtSec: Math.max(1, i.ahtSec * (1 + intent.ahtPct / 100)) })) }
        : f;
    const sReq = computeRequirements(scenarioForecast, params);
    const sStaff = applyShrinkage(sReq, params.shrinkagePct, params.absencePct);
    const dPeak = round(sReq.summary.peakRequired - req.summary.peakRequired, 1);
    const dHours = round(sReq.summary.requiredHours - req.summary.requiredHours, 1);
    const dCommit = round(sStaff.summary.grossHours - staff.summary.grossHours, 1);
    const dPeakPct = req.summary.peakRequired ? round((dPeak / req.summary.peakRequired) * 100, 1) : 0;
    const what = [];
    if (intent.ahtPct != null) what.push(`AHT ${intent.ahtPct >= 0 ? "+" : ""}${intent.ahtPct}%`);
    if (intent.sl != null) what.push(`service level ${Math.round(params.targetSL * 100)}% in ${params.targetAnswerSec}s`);
    if (intent.shrink != null) what.push(`shrinkage ${params.shrinkagePct}%`);
    base.whatIf = { change: what.join(", "), basePeak: req.summary.peakRequired, scenarioPeak: sReq.summary.peakRequired, dPeak, dHours, dCommit };
    base.figures = [
      { label: "Change", value: what.join(", ") },
      { label: "Peak requirement", value: `${n1(req.summary.peakRequired)} → ${n1(sReq.summary.peakRequired)}` },
      { label: "Required hours", value: `${n1(req.summary.requiredHours)} → ${n1(sReq.summary.requiredHours)}` },
      { label: "Commitment hours", value: `${n1(staff.summary.grossHours)} → ${n1(sStaff.summary.grossHours)}` },
    ];
    const dir = dPeak > 0 ? L("more", "أكتر") : L("fewer", "أقل");
    base.headline = L(
      `${what.join(", ")}: the peak requirement goes from ${n1(req.summary.peakRequired)} to ${n1(sReq.summary.peakRequired)} agents (${dPeak >= 0 ? "+" : ""}${n1(dPeak)}, ${dPeakPct >= 0 ? "+" : ""}${n1(dPeakPct)}%), productive hours ${n1(req.summary.requiredHours)} → ${n1(sReq.summary.requiredHours)} (${dHours >= 0 ? "+" : ""}${n1(dHours)}), commitment ${n1(staff.summary.grossHours)} → ${n1(sStaff.summary.grossHours)} agent-hours (${dCommit >= 0 ? "+" : ""}${n1(dCommit)}). The roster does not change on its own, so the plan would need ${n1(Math.abs(dPeak))} ${dir} heads at the peak.`,
      `${what.join(", ")}: أعلى احتياج بيروح من ${n1(req.summary.peakRequired)} لـ${n1(sReq.summary.peakRequired)} فرد (${dPeak >= 0 ? "+" : ""}${n1(dPeak)}، ${dPeakPct >= 0 ? "+" : ""}${n1(dPeakPct)}%)، ساعات العمل الإنتاجية ${n1(req.summary.requiredHours)} → ${n1(sReq.summary.requiredHours)} (${dHours >= 0 ? "+" : ""}${n1(dHours)})، والالتزام ${n1(staff.summary.grossHours)} → ${n1(sStaff.summary.grossHours)} ساعة-فرد (${dCommit >= 0 ? "+" : ""}${n1(dCommit)}). الجدول مش بيتغير لوحده، فالخطة محتاجة ${n1(Math.abs(dPeak))} فرد ${dir} عند الذروة.`,
    );
    return base;
  }

  if (intent.kind === "column_stats") {
    return columnAnswer(state, intent, L);
  }

  return { covered: false, intent, reason: L("That is not something this file answers.", "دا مش حاجة الملف دا بيجاوب عليها.") };
}

// Contiguous runs of short intervals, the way a planner says them: 11:00-12:00.
function underBlocks(rows, step) {
  const blocks = [];
  let cur = null;
  for (const r of rows) {
    if (r.variance < -0.34) {
      if (!cur) {
        cur = { from: r.time, to: r.endTime, worst: round(-r.variance, 1) };
        blocks.push(cur);
      } else {
        cur.to = r.endTime;
        cur.worst = Math.max(cur.worst, round(-r.variance, 1));
      }
    } else cur = null;
  }
  void step;
  return blocks;
}

// A column of the sheet as a table: what is in it, and its numbers.
function columnAnswer(state, intent, L) {
  const sheet = (state.files || []).flatMap((x) => x.sheets || []).find((s) => (s.headers || []).includes(intent.column));
  if (!sheet) {
    const headers = (state.files || []).flatMap((x) => x.sheets || []).flatMap((s) => s.headers || []);
    return {
      covered: false,
      intent,
      reason: L(
        `That column is not in the file. It has: ${[...new Set(headers)].slice(0, 20).join(", ")}.`,
        `العمود دا مش موجود في الملف. الموجود: ${[...new Set(headers)].slice(0, 20).join(", ")}.`,
      ),
    };
  }
  const stats = tableStats(sheet)[intent.column];
  if (!stats) {
    return {
      covered: false,
      intent,
      reason: L(
        `The column "${intent.column}" holds no numbers to summarise; it is ${sheet.columns.find((c) => c.name === intent.column)?.type || "text"}.`,
        `العمود "${intent.column}" مفيش فيه أرقام ألخصها؛ نوعه ${sheet.columns.find((c) => c.name === intent.column)?.type || "text"}.`,
      ),
    };
  }
  const mapping = detectColumns(sheet);
  const figures = [
    { label: "Column", value: `${intent.column} (${stats.type})` },
    { label: "Values", value: String(stats.count) },
    ...(stats.type === "number"
      ? [
          { label: "Sum", value: String(stats.sum) },
          { label: "Mean", value: String(stats.mean) },
          { label: "Min / max", value: `${stats.min} / ${stats.max}` },
        ]
      : [{ label: "Distinct", value: String(stats.distinct ?? "-") }]),
  ];
  const headline =
    stats.type === "number"
      ? L(
          `Column "${intent.column}" in ${sheet.name}: ${stats.count} values, sum ${stats.sum}, mean ${stats.mean}, min ${stats.min}, max ${stats.max}.${mapping.volumeCol === intent.column ? " That is the volume column the planner reads." : ""}`,
          `العمود "${intent.column}" في ${sheet.name}: ${stats.count} قيمة، المجموع ${stats.sum}، المتوسط ${stats.mean}، أقل ${stats.min}، أعلى ${stats.max}.${mapping.volumeCol === intent.column ? " دا عمود الحجم اللي المخطط بيقرأه." : ""}`,
        )
      : L(
          `Column "${intent.column}" in ${sheet.name} is text: ${stats.count} values, ${stats.distinct ?? "-"} distinct.`,
          `العمود "${intent.column}" في ${sheet.name} نص: ${stats.count} قيمة، ${stats.distinct ?? "-"} قيمة مختلفة.`,
        );
  return { covered: true, intent, source: dataSource(state), figures, headline };
}

// One call for the tool and the local loop: classify, then answer.
export function dataQuestion(state, message) {
  const intent = classifyDataQuestion(state, message);
  if (!intent) return null;
  intent.ar = hasArabic(message);
  return answerDataQuestion(state, intent);
}

// The figures the page prints under an answer that came from the file.
export function dataUsedFor(answer) {
  if (!answer?.covered) return null;
  return {
    file: answer.source?.file || "the loaded file",
    sheet: answer.source?.sheet || null,
    sample: Boolean(answer.source?.sample),
    kind: answer.intent?.kind || "data",
    figures: answer.figures || [],
  };
}
