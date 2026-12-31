// The meaning layer: what a question is about, independent of the words it uses.
//
// The shelf is searched by BM25 in js/kb.js, which matches words. That is exact
// and explainable, and it is why an answer can always be traced to the sentence
// it came from. It also means a question phrased differently from the passage
// misses: "what brings shrinkage down" shares one word with the passage that
// says how to lower it, and an Arabic question shares none with an English
// passage unless the passage carries Arabic text.
//
// This module adds the missing half without a model and without a network call.
// It is a small bilingual lexicon of concept groups - the things this shelf is
// about (shrinkage, absence, attrition, adherence, roster, holidays, backlog...)
// and the few things a planner does to them (reduce it, raise it, measure it,
// find out why, decide when, work out how many, compare two, choose between).
// Each group lists the surface forms that mean it, in English and in Egyptian
// Arabic, including the colloquial verbs he actually types.
//
// A question is folded to the same concepts a passage is folded to. Two
// questions with the same concepts are the same question to this layer, whether
// they are written in English or Arabic, and whichever words they use. Nothing
// here writes text: it only decides which passages are worth scoring, and how
// much of a question a passage actually covers.

// ---------------------------------------------------------------- folding

// English is folded with the same light stemmer the lexical index uses, so a
// form listed as "reduce" matches "reduces", "reduced" and "reducing" in a
// passage, and the same in a question.
export function foldEn(word) {
  let w = String(word || "").toLowerCase();
  if (w.length > 5 && w.endsWith("ation")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  // Long enough that the stem is still a word: "reducing" folds to "reduc",
  // but "bring" must not fold to "br", or "bring" and "brings" stop meeting.
  else if (w.length > 6 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("es")) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

// Arabic is folded the way the lexical index folds it: diacritics and tatweel
// dropped, alef and ya and ta-marbuta folded, the definite article stripped, and
// the plural and verb endings trimmed. "الغياب" and "غياب" are one word, and so
// are "الموظفين" and "موظف".
export function foldAr(word) {
  let w = String(word || "")
    .replace(/[\u064B-\u0652\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\u0621-\u064A]/g, "");
  if (w.length > 4 && w.startsWith("لل")) w = w.slice(2);
  else if (w.length > 5 && /^[وفبك]ال/.test(w)) w = w.slice(1);
  if (w.length > 4 && /^[وف]/.test(w)) w = w.slice(1);
  if (w.length > 2 && w.startsWith("ال")) w = w.slice(2);
  for (const suf of ["وات", "ات", "ون", "ين", "وا", "ها", "هم", "نا", "يه"]) {
    if (w.length > 4 && w.endsWith(suf)) {
      w = w.slice(0, -suf.length);
      break;
    }
  }
  return w;
}

const AR = /[\u0600-\u06FF]/;

// A text to the words this layer compares. Scripts are split apart, so
// "الـshrinkage" is an Arabic word and a Latin one, the way he writes it.
export function wordsOf(text) {
  const raw = String(text || "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .match(/[a-z0-9]+|[\u0600-\u06FF]+/g) || [];
  const out = [];
  for (const piece of raw) out.push(AR.test(piece) ? `a${foldAr(piece)}` : foldEn(piece));
  return out.filter((w) => w.length > 1);
}

// ---------------------------------------------------------------- the concepts

// strength: how specific the concept is to this shelf. 1 is a term that means
// one thing here (shrinkage, attrition, OPEL escalation); 0.5 is a topic that
// could be about anything (cost, demand, capacity). Only the specific ones are
// allowed to lift a question over the "is this covered" line, so an off-topic
// question that happens to share a generic word is still refused.
export const OBJECTS = [
  { id: "shrinkage", strength: 1, en: ["shrinkage", "shrink", "lost time", "off queue time", "off phone time", "non productive time", "time not on contacts", "paid but not productive"], ar: ["shrinkage", "شيرينكج", "نقص الوقت", "الوقت الضايع", "وقت ضايع", "وقت مش شغل", "وقت مش على الطابور", "وقت مش بيتصرف على الاتصالات"] },
  { id: "absence", strength: 1, en: ["absence", "absenteeism", "absent", "sick leave", "sickness", "no show", "no shows", "unplanned leave", "not coming in"], ar: ["غياب", "تغيب", "بيتغيب", "اجازة مرضية", "مرض", "مجاش", "مش جاي", "مش بتحضر"] },
  { id: "adherence", strength: 1, en: ["adherence", "adhere", "followed the schedule", "on schedule", "late from break", "late back from break", "started on time", "schedule adherence"], ar: ["التزام", "التزم", "التزموا", "بريكات متاخرة", "جات متاخر", "ملتزمين"] },
  { id: "conformance", strength: 0.8, en: ["conformance", "hours worked against scheduled"], ar: ["كونفورمانس", "مطابقة الساعات"] },
  { id: "attainment", strength: 0.8, en: ["attainment", "staffed to requirement", "coverage against requirement"], ar: ["اتينمنت", "التغطية مقابل المطلوب"] },
  { id: "occupancy", strength: 1, en: ["occupancy", "occupied", "busy time"], ar: ["occupancy", "الاشغال", "نسبة الاشغال", "مشغولين"] },
  { id: "utilization", strength: 0.9, en: ["utilization", "utilisation", "utilised", "utilized", "productive time"], ar: ["utilization", "الاستغلال", "استغلال الوقت"] },
  { id: "service-level", strength: 0.8, en: ["service level", "service levels", "80/20", "sl target", "answer time", "service-level"], ar: ["service level", "مستوى الخدمة", "نسبة الرد", "الرد في الوقت"] },
  { id: "asa", strength: 0.9, en: ["asa", "average speed of answer", "average wait", "waiting time", "speed of answer", "how long customers wait", "customers wait", "customers waiting"], ar: ["asa", "متوسط الانتظار", "الانتظار", "بيستنوا", "مستنيين", "وقت الانتظار", "بيستنى كتير"] },
  { id: "abandonment", strength: 0.9, en: ["abandonment", "abandon", "abandoned", "hang up", "hung up", "gave up", "drop rate"], ar: ["abandonment", "بيقفلوا", "بيقفل", "سابوا", "قفل السكة", "نسبة الاقفال", "يمشي من الطابور"] },
  { id: "aht", strength: 0.8, en: ["aht", "handle time", "average handle time", "talk time", "wrap up", "wrap-up", "handling time"], ar: ["aht", "زمن المعالجة", "وقت المكالمة", "وقت الكلام", "الشغل بعد المكالمة"] },
  { id: "erlang", strength: 0.9, en: ["erlang", "erlang c", "erlang b", "erlangs"], ar: ["ارلانج", "إيرلانج", "ايرلانج", "ارلنج"] },
  { id: "forecast-accuracy", strength: 0.9, en: ["forecast accuracy", "wape", "mape", "mae", "rmse", "forecast error", "accuracy", "tracking signal", "forecast was wrong", "forecast is wrong"], ar: ["دقة الفوركاست", "دقة التوقع", "الخطا في الفوركاست", "الفوركاست غلط", "الفوركاست بتاعي غلط", "غلط في التوقع"] },
  { id: "forecast-bias", strength: 0.9, en: ["bias", "biased", "systematically high", "always too high", "always too low", "over forecast", "under forecast", "over-forecast", "under-forecast", "consistently high", "consistently low"], ar: ["بايس", "تحيز", "دايما عالي", "دايما قليل", "دايما اعلى", "دايما اقل", "مبالغ فيه"] },
  { id: "forecast", strength: 0.5, en: ["forecast", "forecasting", "predict", "prediction", "volume forecast", "arrivals"], ar: ["فوركاست", "توقع", "اتوقع", "التوقعات", "الفوليوم"] },
  { id: "attrition", strength: 1, en: ["attrition", "turnover", "resignation", "resign", "quit", "quitting", "leaving", "leavers", "people leave", "keep people", "retention", "retain", "staff leaving", "people leaving", "early attrition", "first month", "requisition", "requisitions"], ar: ["دوران", "استقالة", "يسيبوا الشغل", "بيسيبوا", "بيسيب", "سايبين", "يستقيلوا", "بيمشوا", "الاحتفاظ بالموظفين", "بيسيبوا الشغل بسرعة", "بيسيبوا بسرعة"] },
  { id: "hiring", strength: 0.9, en: ["hire", "hiring", "recruit", "recruitment", "new hires", "headcount plan", "backfill", "fill the seats"], ar: ["تعيين", "نعين", "اعين", "نجيب ناس", "توظيف", "اجيب موظفين", "بكمل مكان"] },
  { id: "ramp", strength: 0.9, en: ["ramp", "ramp up", "time to proficiency", "learning curve", "new hire productivity", "nesting", "probation", "how long until", "time to productivity"], ar: ["منحنى التعلم", "فترة التاهيل", "مبتدي", "جديد يتعلم", "وقت ما يبقى فاهم", "بياخد وقت اد ايه"] },
  { id: "training", strength: 0.6, en: ["training", "coaching", "upskill", "class", "nesting class"], ar: ["تدريب", "كوتشينج", "كوتش", "كورس"] },
  { id: "cost", strength: 0.4, en: ["cost", "price", "cheap", "expensive", "spend", "money", "costs"], ar: ["تكلفة", "مصروف", "فلوس", "بيكلف", "اغلى", "ارخص"] },
  { id: "cost-per-contact", strength: 0.9, en: ["cost per contact", "cost to serve", "cost per call", "cost curve", "cost of the plan", "cost of service"], ar: ["تكلفة الاتصال", "تكلفة الخدمة", "تكلفة الشغل"] },
  { id: "sl-cost", strength: 0.9, en: ["overstaff", "overstaffing", "understaff", "understaffing", "over staffing", "under staffing", "cost of a service level", "service level and cost", "marginal agent", "cost curve", "cost of the plan", "bad forecast", "forecast error", "forecast miss", "cost of error"], ar: ["تكلفة الخدمة", "موظف زيادة", "تكلفة الـ service level", "فوركاست غلط", "خطأ الفوركاست"] },
  { id: "budget", strength: 0.6, en: ["budget", "contingency", "padding"], ar: ["ميزانية", "الموازنة"] },
  { id: "requirement", strength: 0.8, en: ["requirement", "requirements", "how many agents", "how many people", "headcount requirement", "staffing requirement", "number of agents", "agents needed", "how many staff", "how many do i need", "how many people do i need", "demand requirement", "productive requirement"], ar: ["كام موظف", "كام واحد", "محتاج كام", "عدد الموظفين", "كام شخص", "كام اجيب", "محتاج كام واحد", "احتياج", "الاحتياج", "الاحتياجات"] },
  { id: "fte", strength: 0.6, en: ["fte", "full time equivalent", "workload hours", "paid hours", "headcount"], ar: ["fte", "ساعات الشغل", "الساعات المدفوعة", "هيد كاونت"] },
  { id: "capacity", strength: 0.5, en: ["capacity", "capacity plan", "supply and demand", "chase demand", "level capacity"], ar: ["كاباسيتي", "الطاقة", "القدرة", "خطة الطاقة"] },
  { id: "breaks", strength: 0.9, en: ["break", "breaks", "lunch", "meal break", "rest break", "stagger", "staggered breaks"], ar: ["بريك", "بريكات", "راحة", "الراحة", "فطار", "الغدا", "توزيع البريكات", "اوزع البريكات"] },
  { id: "roster", strength: 0.9, en: ["roster", "rostering", "rota", "shift pattern", "shift plan", "shift design", "shift start", "shift starts", "shifts", "shift"], ar: ["روستر", "جدول الورديات", "الورديات", "شيفت", "شيفتات", "الجدول", "نوبتجيات"] },
  { id: "working-time-law", strength: 0.9, en: ["working time", "law", "legal", "regulation", "regulations", "directive", "annual leave", "days off", "day off", "rest period", "overtime", "48 hours", "labour law", "labor law", "entitlement", "holiday entitlement", "maximum hours", "weekly rest", "eleven hours"], ar: ["قانون العمل", "القانون", "قانوني", "اجازة سنوية", "اجازات", "ايام الراحة", "يوم راحة", "اوفر تايم", "ساعات العمل", "مرتاح", "اجازة"] },
  { id: "night-work", strength: 0.9, en: ["night", "nights", "night shift", "night work", "night block", "burnout", "burnt out", "burn out", "fatigue", "tired", "rotation", "rotating", "body clock", "sleep", "exhausted"], ar: ["ليل", "بالليل", "شيفت ليل", "ارهاق", "مضغوطين", "مرهق", "تعبانين", "التناوب", "النوم", "بيرن اوت"] },
  { id: "holidays", strength: 0.9, en: ["holiday", "holidays", "ramadan", "eid", "christmas", "public holiday", "seasonality", "seasonal", "peak season", "special day", "bank holiday", "feast", "winter"], ar: ["رمضان", "العيد", "عيد", "اجازات رسمية", "اعياد", "الموسم", "الشتا", "الصيف", "الاعياد", "الاجازات الرسمية"] },
  { id: "backlog", strength: 0.9, en: ["backlog", "emails", "email", "cases waiting", "work in progress", "respond to email", "response time", "inbox", "tickets"], ar: ["ايميلات", "الايميل", "متراكم", "متاخرين", "شغل متراكم", "الكيسات", "باك لوج", "تذاكر"] },
  { id: "chat", strength: 0.9, en: ["chat", "concurrency", "concurrent", "web chat", "chats at once", "simultaneous", "messaging", "whatsapp", "conversations at once"], ar: ["شات", "محادثات", "شاتات", "اكتر من محادثة", "واتس", "محادثة"] },
  { id: "multichannel", strength: 0.6, en: ["channel", "channels", "multichannel", "blend", "blending", "omnichannel", "deflection", "self service", "self-service", "containment"], ar: ["قنوات", "القنوات", "تعدد القنوات", "خدمة ذاتية", "التحويل"] },
  { id: "escalation", strength: 0.9, en: ["escalation", "escalate", "escalating", "opel", "hand it up", "tier above", "de-escalation", "escalate it"], ar: ["تصعيد", "اصعد", "اصعدها", "ايسكاليشن", "اطلعها لفوق", "نصعد"] },
  { id: "reporting", strength: 0.8, en: ["report", "reporting", "review", "weekly review", "dashboard", "client report", "present the plan", "presenting", "performance call", "daily call", "board"], ar: ["تقرير", "ريبورت", "مراجعة", "اجتماع يومي", "الكول اليومي", "اعرض الخطة", "بورد"] },
  { id: "governance", strength: 0.7, en: ["governance", "target", "targets", "ownership", "accountability", "kpi", "kpis", "review cadence"], ar: ["حوكمة", "الاهداف", "تارجت", "مسؤولية"] },
  { id: "sites", strength: 0.9, en: ["site", "sites", "new centre", "new center", "new site", "location", "where to put", "footprint", "offshore", "nearshore", "second site", "another site"], ar: ["سايت", "موقع جديد", "مركز جديد", "مكان جديد", "فرع", "فين نحط", "افتح مركز", "موقع"] },
  { id: "tools", strength: 0.8, en: ["tool", "tools", "software", "technology", "wfm system", "virtual hold", "callback", "automation", "system", "platform", "vendor"], ar: ["تول", "سيستم", "برنامج", "سوفتوير", "تكنولوجيا", "كول باك", "فيرتشوال هولد", "ادوات"] },
  { id: "variance", strength: 0.8, en: ["variance", "root cause", "five whys", "fishbone", "why did the day miss", "cause", "causes", "investigate", "missed plan", "missed service level", "control chart", "special cause", "common cause", "what went wrong", "swing", "swings", "swinging", "fluctuate", "fluctuation", "fluctuates", "unstable", "up and down", "wobble", "varies", "erratic", "all over the place", "variability", "variable", "volatile", "volatility", "variation", "variations"], ar: ["روت كوز", "الانحراف", "الفرق عن الخطة", "ليه اليوم وحش", "التحليل", "ايه اللي حصل", "السبب", "بيتقلب", "متغير", "مش ثابت", "بيفرق", "مره فوق ومره تحت"] },
  { id: "queue", strength: 0.6, en: ["queue", "queueing", "queuing", "waiting line", "wait in line", "pooling", "one queue"], ar: ["طابور", "الصف", "مستنيين", "طوابير"] },
  { id: "realtime", strength: 0.8, en: ["real time", "realtime", "intraday", "mid day", "midday", "spike", "first hour", "bad day", "same day", "reforecast", "re-forecast", "mid shift"], ar: ["ريال تايم", "وسط اليوم", "الذروة", "سبايك", "اول ساعة", "في النص", "نفس اليوم"] },
  { id: "fairness", strength: 0.9, en: ["fair", "fairness", "unfair", "preference", "preferences", "seniority", "bidding", "rotation fairness", "weekend fairness", "nights and weekends", "who gets the weekend", "weekend", "weekends", "weekend work", "split the weekends"], ar: ["عدل", "مش عدل", "ظلم", "ظالم", "تفضيلات", "الاقدميه", "اقدميه", "بالعدل", "ميزة لحد"] },
  { id: "process", strength: 0.7, en: ["process", "bottleneck", "lean", "waste", "six sigma", "dmaic", "variation", "capability", "little's law", "value stream", "constraint", "pull", "takt"], ar: ["عملية", "بوتل نك", "لين", "هدر", "سيكس سيجما", "التدفق", "اختناق"] },
  { id: "quality", strength: 0.7, en: ["quality", "servqual", "service quality", "gap model", "expectation", "perception", "recovery", "scorecard", "calibration", "quality score"], ar: ["جودة", "الجودة", "توقعات العميل", "ريسكفري", "سكوركارد", "تقييم"] },
  { id: "multiskill", strength: 0.9, en: ["multiskill", "multi skill", "multi-skill", "skill based routing", "skills", "cross training", "skill set", "multi skilled"], ar: ["مهارات", "مالتي سكيل", "اكتر من مهارة", "تخصصات", "مهارة"] },
  { id: "square-root", strength: 0.8, en: ["square root", "square-root", "qed", "halfin whitt", "quality efficiency", "qed regime"], ar: ["سكوير روت", "جزر تربيعي"] },
  { id: "interval", strength: 0.6, en: ["interval", "intervals", "15 minute", "30 minute", "grain", "time slice"], ar: ["انترفال", "فترة", "نص ساعة", "ربع ساعة", "ساعه", "كل ساعه", "في الساعه"] },
  { id: "plan-review", strength: 0.6, en: ["present the plan", "plan review", "approve the plan", "options", "assumptions", "risk", "risks", "trade off"], ar: ["اعرض الخطة", "الموافقة على الخطة", "الافتراضات", "المخاطر"] },
  { id: "horizon", strength: 0.6, en: ["month", "months", "monthly", "quarter", "quarterly", "annual", "yearly", "a year", "twelve months", "week", "weekly", "next month", "next quarter"], ar: ["شهر", "شهري", "كل شهر", "ربع", "سنوي", "السنه", "الاسبوع", "اسبوعي"] },
  { id: "demand", strength: 0.5, en: ["demand", "volume", "seasonal demand", "shape demand", "appointment", "workload"], ar: ["الطلب", "حجم الشغل", "الضغط"] },
  { id: "back-office", strength: 0.8, en: ["back office", "back-office", "backoffice", "work items", "case work", "processing", "application"], ar: ["باك اوفيس", "شغل ورا", "معالجة"] },
  { id: "scheduling", strength: 0.6, en: ["scheduling", "sequencing", "due date", "job shop", "dispatch"], ar: ["جدولة", "ترتيب الشغل"] },
];

// The few things a question does to a concept. An intent alone never matches a
// passage - it only decides, among the passages about the right concept, which
// one is answering the question asked.
export const INTENTS = [
  { id: "reduce", near: [["bring", "down"], ["cut", "down"], ["keep", "down"], ["pull", "down"], ["take", "down"], ["get", "down"], ["bring", "lower"]], en: ["reduce", "lower", "cut", "bring down", "decrease", "drop", "trim", "minimise", "minimize", "lessen", "cut down", "pull down", "improve", "tighten", "save", "control", "get down", "keep down", "bring it down"], ar: ["اقلل", "اخفف", "اخفض", "انزل", "اقل", "اوفر", "اشيل", "نقلل", "تقلل", "يقلل", "اقصر", "اتحكم", "احسن", "تحسين", "امنع", "منع", "اخليها اقل"] },
  { id: "increase", en: ["increase", "raise", "boost", "grow", "add", "upsize", "go up", "goes up", "rise", "rises", "more agents"], ar: ["ازود", "زود", "ارفع", "اكتر", "يزيد", "بيزيد", "زيادة", "اضيف", "زوادة"] },
  { id: "measure", en: ["measure", "measured", "measuring", "track", "metric", "kpi", "calculate", "work out", "compute", "count", "report", "check", "monitor", "how do i know"], ar: ["اقيس", "قيس", "قياس", "احسب", "بحسب", "ازاي اعرف", "اعرف ازاي", "راقب", "متابعة", "اعمل حساب"] },
  { id: "why", en: ["why", "reason", "cause", "because", "explain", "what makes", "what causes", "drives", "driver"], ar: ["ليه", "لماذا", "اسباب", "اشرح", "ايه اللي بيخلي", "بيحصل ليه", "منين"] },
  { id: "when", en: ["when", "how often", "frequency", "timing", "which month", "what time", "season", "how long"], ar: ["امتى", "متى", "اوقات", "كل قد ايه", "في اي وقت", "بعد قد ايه"] },
  { id: "how-many", en: ["how many", "how much", "how many do i need"], ar: ["كام", "كام واحد", "قد ايه"] },
  { id: "compare", en: ["difference", "different", "versus", "vs", "compare", "compared", "better", "instead of"], ar: ["الفرق", "فرق", "ولا", "مقابل", "افضل من"] },
  { id: "choose", en: ["which", "choose", "pick", "should i", "best", "recommend", "right", "suitable", "option"], ar: ["انهي", "اختار", "افضل", "انسب", "ترشح", "اجيب انهي"] },
  { id: "fix", en: ["fix", "solve", "handle", "deal with", "stop", "prevent", "avoid", "manage", "what should i do", "what do i do", "get rid"], ar: ["اصلح", "اتعامل", "اوقف", "ادير", "اعمل ايه", "نعمل ايه", "احلها"] },
  { id: "plan", en: ["plan", "planning", "build", "design", "set up", "prepare", "forecast for"], ar: ["اخطط", "خطط", "ابني", "اظبط", "احضر"] },
  { id: "define", en: ["what is", "what are", "define", "meaning", "explain what"], ar: ["ايه هو", "ايه هي", "يعني ايه", "تعريف"] },
];

// ---------------------------------------------------------------- the lexicon

// Built once: folded form -> concept ids. English forms are expanded to their
// inflections so a passage written in the past tense still matches a question
// written in the present, and phrases are kept whole because "service level" is
// one concept, not two words.
const EN_SUFFIXES = ["", "s", "es", "ed", "d", "ing"];
function expandEn(form) {
  const out = new Set();
  for (const suf of EN_SUFFIXES) out.add(foldEn(form + suf));
  if (form.endsWith("e")) for (const suf of ["", "s", "d", "ing"]) out.add(foldEn(form + suf));
  if (form.endsWith("y")) for (const suf of ["", "ies", "ied"]) out.add(foldEn(form.slice(0, -1) + suf));
  return out;
}

function buildLexicon(list, kind) {
  const byWord = new Map(); // single folded word -> Set of `${kind}:${id}`
  const byFirst = new Map(); // folded first word -> [{words, key}]
  const addPhrase = (words, key) => {
    if (!words.length) return;
    if (!byFirst.has(words[0])) byFirst.set(words[0], []);
    byFirst.get(words[0]).push({ words, key });
  };
  const near = [];
  for (const item of list) {
    const key = `${kind}:${item.id}`;
    for (const pair of item.near || []) near.push({ words: pair.map(foldEn), key });
    for (const form of item.en || []) {
      const parts = form.toLowerCase().trim().split(/\s+/);
      if (parts.length === 1) {
        for (const v of expandEn(parts[0])) {
          if (!v) continue;
          if (!byWord.has(v)) byWord.set(v, new Set());
          byWord.get(v).add(key);
        }
      } else {
        addPhrase(parts.map(foldEn), key);
      }
    }
    for (const form of item.ar || []) {
      const parts = String(form).trim().split(/\s+/).filter(Boolean);
      if (parts.length === 1) {
        const v = `a${foldAr(parts[0])}`;
        if (!byWord.has(v)) byWord.set(v, new Set());
        byWord.get(v).add(key);
      } else {
        addPhrase(parts.map((p) => `a${foldAr(p)}`), key);
      }
    }
  }
  return { byWord, byFirst, near };
}

const OBJ_LEX = buildLexicon(OBJECTS, "o");
const INTENT_LEX = buildLexicon(INTENTS, "i");

// Every concept a text carries, and how often. Counts matter: a passage that
// says "shrinkage" once in passing is not a passage about shrinkage, and the
// difference is what stops the layer from dragging in a passage that merely
// mentions the word.
function scan(text, lex) {
  const words = wordsOf(text);
  const found = new Map();
  const add = (key, n = 1) => found.set(key, (found.get(key) || 0) + n);
  const near = lex.near || [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const hit = lex.byWord.get(w);
    if (hit) for (const k of hit) add(k);
    // "bring shrinkage down" is one verb with its object in the middle. A pair
    // that turns up within three words of each other is the verb, not two words.
    if (near.length) {
      for (const p of near) {
        const [first, second] = p.words;
        if (first !== w && second !== w) continue;
        const other = first === w ? second : first;
        const ahead = first === w;
        for (let d = 1; d <= 3; d++) {
          const j = ahead ? i + d : i - d;
          if (j < 0 || j >= words.length) break;
          if (words[j] === other) {
            add(p.key);
            break;
          }
        }
      }
    }
    // A phrase only has to be looked for where its first word is.
    const starts = lex.byFirst.get(w);
    if (!starts) continue;
    for (const p of starts) {
      let ok = true;
      for (let j = 1; j < p.words.length; j++) {
        if (words[i + j] !== p.words[j]) {
          ok = false;
          break;
        }
      }
      if (ok) add(p.key);
    }
  }
  return found;
}

function split(found, kind) {
  const out = new Map();
  for (const [k, n] of found) if (k.startsWith(`${kind}:`)) out.set(k.slice(2), n);
  return out;
}

// What a question is about: the concepts it names, and the things it does to
// them. A question's own counts are not used - it is short, and one mention is
// the whole question.
export function analyzeText(text) {
  const found = scan(text, OBJ_LEX);
  const intents = scan(text, INTENT_LEX);
  const objects = new Set(split(found, "o").keys());
  return { objects, intents: new Set(split(intents, "i").keys()) };
}

// How much a passage is *about* each concept it carries, not merely aware of it.
// A concept in the document title or the section heading is what the passage is
// for (2.4); a concept named twice in the body is a subject of the passage
// (1.4); named once, it is a mention (1.0). Retrieval and coverage both use this,
// so a passage that only mentions attrition in passing cannot outrank the one
// that is titled "Attrition in the capacity plan", and cannot by itself turn an
// off-topic question into a covered one.
export function passageProfile(bodyText, titleText, sectionText) {
  const body = split(scan(bodyText, OBJ_LEX), "o");
  const title = split(scan(titleText || "", OBJ_LEX), "o");
  // A title names its subject first and mentions the rest afterwards: "The hiring
  // plan: requisitions, classes, ramp" is about hiring; "Ramp: the weeks before a
  // hire is productive" is about ramp. So the first half of a title counts more
  // than the second.
  const titleText2 = String(titleText || "");
  const titleLead = split(scan(titleText2.slice(0, Math.max(24, Math.ceil(titleText2.length / 2))), OBJ_LEX), "o");
  const head = split(scan(sectionText || "", OBJ_LEX), "o");
  const objects = new Map();
  const titleWeight = (id) => (titleLead.has(id) ? 1.8 : title.has(id) ? 1 : 0);
  for (const [id, n] of body) objects.set(id, (n >= 2 ? 1.4 : 1) + (head.has(id) ? 2.4 : 0) + titleWeight(id));
  for (const id of head.keys()) if (!objects.has(id)) objects.set(id, 1 + 2.4 + titleWeight(id));
  // A passage in a document about the thing is about the thing, even when its own
  // section heading is about a corner of it.
  for (const id of title.keys()) if (!objects.has(id)) objects.set(id, 1 + titleWeight(id));
  const intents = new Set([
    ...split(scan(bodyText, INTENT_LEX), "i").keys(),
    ...split(scan(`${titleText || ""} ${sectionText || ""}`, INTENT_LEX), "i").keys(),
  ]);
  return { objects, intents };
}

// A mention is not a subject: this is the bar for "the passage is about it".
export const ABOUT = 1.4;

export const CONCEPT_IDS = { objects: OBJECTS.map((o) => o.id), intents: INTENTS.map((i) => i.id) };

const STRENGTH = new Map(OBJECTS.map((o) => [o.id, o.strength]));

export const strengthOf = (id) => STRENGTH.get(id) || 0;

// Concept weights for an index: how much a concept narrows the shelf. A concept
// in two passages says a lot about those two; a concept in a hundred says little.
export function conceptIdf(sigs) {
  const df = new Map();
  for (const sig of sigs) {
    const ids = sig.objects instanceof Map ? sig.objects.keys() : sig.objects || [];
    for (const id of ids) df.set(id, (df.get(id) || 0) + 1);
  }
  const n = sigs.length || 1;
  const out = new Map();
  for (const [id, count] of df) out.set(id, Math.log(1 + (n - count + 0.5) / (count + 0.5)));
  return out;
}
