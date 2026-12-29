import { normalizeForecast, computeRequirements, applyShrinkage, buildPlan, evaluatePlan, sampleForecast, DEFAULT_PARAMS, fmtTime } from "./js/engine.js";

const f = normalizeForecast(sampleForecast(30));
for (const evening of [false, true]) {
  const p = { ...DEFAULT_PARAMS, eveningPatterns: evening };
  const st = applyShrinkage(computeRequirements(f, p), p.shrinkagePct, p.absencePct);
  const plan = buildPlan(st, f, p);
  const ev = evaluatePlan(plan, st, f, p);
  const rows = st.perInterval.map((i, idx) => ({ t: fmtTime(i.startMin), commit: i.grossRequired, heads: Math.round(ev.perInterval[idx].staffed * 10) / 10 }));
  const close = rows[rows.length - 1];
  const worst = rows.reduce((a, b) => ((b.heads - b.commit) > (a.heads - a.commit) ? b : a), rows[0]);
  console.log(
    evening ? "evening ON " : "evening OFF",
    "shifts", plan.shifts.length,
    "paid", ev.metrics.scheduledHours,
    "close", close.t, close.heads + "/" + close.commit,
    "worst", worst.t, worst.heads + "/" + worst.commit,
    "coverage", ev.metrics.coveragePct,
  );
}
