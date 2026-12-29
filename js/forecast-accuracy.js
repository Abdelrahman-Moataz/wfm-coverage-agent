// Forecast accuracy, measured the way the COPC standard defines it.
//
// Two questions, two measures:
//
//   1. How far the forecast was from the actual, as a percentage of the
//      forecast. COPC Glossary: "The quantified difference between a
//      forecasted number (e.g., volume, AHT, required staff) and the actual
//      results as a percentage of the forecast." The denominator is the
//      forecast, not the actual - that is the whole difference from MAPE.
//
//   2. How many days landed inside a tolerance of the forecast. COPC Exhibit 2
//      carries two of these: Forecast Accuracy - Peak ("the percentage of days
//      that the actual peak demand was within a tolerance of the forecast peak
//      in the day") and Forecast Accuracy - Run Rate ("the percentage of days
//      that the actual transaction arrival rate was within a tolerance of the
//      forecast transaction arrival rate").
//
// COPC sets no single target for either share: its benchmark column reads
// "various targets depending upon the volatility of the transaction arrival
// rate". So the tolerance is an argument here, the target is optional, and
// nothing in this module declares a plan accurate on its own.
//
// Peak is the day's busiest interval, measured on whatever interval the data
// is in. Arrival rate is the day's total volume: two days of the same opening
// window compare their totals directly.
//
// Pure functions: no DOM, no network, no imports.

// COPC leaves the tolerance to the operation. Five percent of the forecast is
// the common starting point; pass your own and say so in the report.
export const DEFAULT_TOLERANCE_PCT = 5;

// Inputs arrive from a sheet or from the plan, so every number goes through
// this: a blank cell, a label, an empty string or a negative volume is not a
// zero, it is missing.
const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export const round = (v, d = 1) => {
  const f = 10 ** d;
  return Math.round(v * f) / f;
};

const toleranceOf = (opts = {}) => {
  const t = Number(opts.tolerancePct);
  return Number.isFinite(t) && t >= 0 ? t : DEFAULT_TOLERANCE_PCT;
};

// ------------------------------------------------------------------ the day

// One day of data reduced to what the two measures need: the day's volume (the
// arrival rate) and the day's peak interval. Takes intraday intervals (the
// shape normalizeForecast produces) or a day that already carries volume and
// peakVolume. AHT rides along, weighted by volume, when the data has it.
export function summarizeDay(day) {
  if (!day) return null;
  const intervals = Array.isArray(day.intervals) ? day.intervals : Array.isArray(day.rows) ? day.rows : null;

  if (intervals && intervals.length) {
    let volume = 0;
    let peak = null;
    let ahtWeighted = 0;
    let ahtVolume = 0;
    for (const iv of intervals) {
      const v = num(iv && iv.volume);
      if (v === null || v <= 0) continue;
      volume += v;
      const start = num(iv.startMin);
      const earlier = start !== null && peak && peak.startMin !== null && start < peak.startMin;
      if (!peak || v > peak.volume || (v === peak.volume && earlier)) {
        peak = { volume: v, startMin: start };
      }
      const aht = num(iv.ahtSec);
      if (aht !== null && aht > 0) {
        ahtWeighted += aht * v;
        ahtVolume += v;
      }
    }
    return {
      date: day.date || day.label || "",
      volume: round(volume, 1),
      peakVolume: peak ? round(peak.volume, 1) : null,
      peakStartMin: peak ? peak.startMin : null,
      ahtSec: ahtVolume > 0 ? round(ahtWeighted / ahtVolume, 1) : null,
      intervalMin: num(day.intervalMin),
      basis: "intervals",
    };
  }

  return {
    date: day.date || day.label || "",
    volume: num(day.volume) ?? num(day.totalVolume),
    peakVolume: num(day.peakVolume) ?? num(day.peak),
    peakStartMin: num(day.peakStartMin),
    ahtSec: num(day.ahtSec) ?? num(day.avgAhtSec),
    intervalMin: num(day.intervalMin),
    basis: "totals",
  };
}

// The COPC difference: (actual - forecast) / forecast. Signed, so the sign
// says which way the miss went; absolutePct is what the tolerance compares
// against. Null when there is no positive forecast to divide by - a day with
// no forecast has no accuracy to score, and dividing by the actual instead is
// exactly the error being fixed here.
export function differenceOf(forecast, actual) {
  const f = num(forecast);
  const a = num(actual);
  if (f === null || a === null || f <= 0) return null;
  const diff = a - f;
  return {
    forecast: round(f, 1),
    actual: round(a, 1),
    difference: round(diff, 1),
    differencePct: round((diff / f) * 100, 1),
    absolutePct: round((Math.abs(diff) / f) * 100, 1),
  };
}

// The volume band a tolerance describes, so a chart can draw it: a 5% band
// around a forecast of 1,000 runs 950 to 1,050.
export function toleranceBand(forecast, tolerancePct = DEFAULT_TOLERANCE_PCT) {
  const f = num(forecast);
  if (f === null || f <= 0) return null;
  const t = toleranceOf({ tolerancePct });
  return { low: round(f * (1 - t / 100), 1), high: round(f * (1 + t / 100), 1) };
}

const within = (forecast, actual, tolerancePct) => {
  const f = num(forecast);
  const a = num(actual);
  if (f === null || a === null || f <= 0) return null;
  return Math.abs(a - f) / f <= tolerancePct / 100 + 1e-12;
};

const measure = (forecast, actual, tolerancePct, extra = {}) => {
  const diff = differenceOf(forecast, actual);
  const hit = within(forecast, actual, tolerancePct);
  const f = num(forecast);
  const a = num(actual);
  let reason = null;
  if (hit === null) {
    if (f === null) reason = "no forecast for this day";
    else if (f <= 0) reason = "the forecast is zero, so there is nothing to divide by";
    else reason = "no actual for this day";
  }
  return {
    ...extra,
    forecast: diff ? diff.forecast : f,
    actual: diff ? diff.actual : a,
    difference: diff ? diff.difference : null,
    differencePct: diff ? diff.differencePct : null,
    absolutePct: diff ? diff.absolutePct : null,
    band: diff ? toleranceBand(diff.forecast, tolerancePct) : null,
    measured: hit !== null,
    withinTolerance: hit,
    reason,
  };
};

// ------------------------------------------------------------------- the day
//
// One forecast day against the day that actually happened. Each of the three
// measures is scored on its own: a day can hold its arrival rate and miss its
// peak, and the report should be able to say so.
export function dayAccuracy(forecastDay, actualDay, opts = {}) {
  const tolerancePct = toleranceOf(opts);
  const f = summarizeDay(forecastDay);
  const a = summarizeDay(actualDay);
  const date = (f && f.date) || (a && a.date) || "";

  const run = measure(f ? f.volume : null, a ? a.volume : null, tolerancePct);
  const peak = measure(f ? f.peakVolume : null, a ? a.peakVolume : null, tolerancePct, {
    forecastPeakStartMin: f ? f.peakStartMin : null,
    actualPeakStartMin: a ? a.peakStartMin : null,
    peakShiftMin:
      f && a && f.peakStartMin !== null && a.peakStartMin !== null ? a.peakStartMin - f.peakStartMin : null,
  });
  if (peak.measured === false && peak.reason === "no forecast for this day") {
    peak.reason = "this day has no intraday peak to compare";
  } else if (peak.measured === false && peak.reason === "no actual for this day") {
    peak.reason = "this day has no actual intraday peak to compare";
  }

  const aht = measure(f ? f.ahtSec : null, a ? a.ahtSec : null, tolerancePct);
  if (!aht.measured && aht.reason === "no forecast for this day") aht.reason = "no forecast AHT for this day";
  if (!aht.measured && aht.reason === "no actual for this day") aht.reason = "no actual AHT for this day";

  return {
    date,
    tolerancePct,
    forecast: f,
    actual: a,
    run,
    peak,
    aht,
  };
}

// -------------------------------------------------------------- the measure
//
// The share of days inside tolerance is a count of days, not an average of
// percentages: a quiet Monday counts the same as a busy Saturday, which is
// what "percentage of days" means in Exhibit 2. The period-wide difference is
// reported separately and volume-weighted, because a 20% miss on a 200-contact
// day is not the same size of miss as a 20% miss on a 5,000-contact day.
function share(rows, tolerancePct) {
  const measured = rows.filter((r) => r.measured);
  const forecastTotal = measured.reduce((s, r) => s + (num(r.forecast) || 0), 0);
  const actualTotal = measured.reduce((s, r) => s + (num(r.actual) || 0), 0);
  const absTotal = measured.reduce((s, r) => s + Math.abs((num(r.actual) || 0) - (num(r.forecast) || 0)), 0);
  const daysWithin = measured.filter((r) => r.withinTolerance).length;
  const meanAbsolutePct = measured.length
    ? measured.reduce((s, r) => s + (num(r.absolutePct) || 0), 0) / measured.length
    : null;

  return {
    tolerancePct,
    measuredDays: measured.length,
    daysWithin,
    daysOutside: measured.length - daysWithin,
    accuracyPct: measured.length ? round((daysWithin / measured.length) * 100, 1) : null,
    meanAbsolutePct: meanAbsolutePct === null ? null : round(meanAbsolutePct, 1),
    weightedAbsolutePct: forecastTotal > 0 ? round((absTotal / forecastTotal) * 100, 1) : null,
    biasPct: forecastTotal > 0 ? round(((actualTotal - forecastTotal) / forecastTotal) * 100, 1) : null,
    forecastTotal: round(forecastTotal, 1),
    actualTotal: round(actualTotal, 1),
  };
}

const withTarget = (summary, targetPct) => {
  const t = num(targetPct);
  if (t === null) return { ...summary, targetPct: null, onTarget: null };
  return { ...summary, targetPct: t, onTarget: summary.accuracyPct === null ? null : summary.accuracyPct >= t };
};

// ------------------------------------------------------------------ the set
//
// days: [{ forecast, actual }] where each side is a day in either shape
// summarizeDay takes. Dates pair the two sides when both carry one; a day that
// cannot be scored is listed in `skipped` with the reason, never counted as a
// miss - an unscorable day is a hole in the data, not a bad forecast.
export function forecastAccuracy(days, opts = {}) {
  const tolerancePct = toleranceOf(opts);
  const perDay = [];
  const skipped = [];

  for (const entry of days || []) {
    if (!entry) {
      skipped.push({ date: "", reason: "empty entry" });
      continue;
    }
    const forecastDay = entry.forecast ?? entry.planned ?? null;
    const actualDay = entry.actual ?? entry.result ?? null;
    const f = summarizeDay(forecastDay);
    const a = summarizeDay(actualDay);
    const date = (f && f.date) || (a && a.date) || "";

    if (!f) {
      skipped.push({ date, reason: "no forecast side for this day" });
      continue;
    }
    if (!a) {
      skipped.push({ date, reason: "no actual side for this day" });
      continue;
    }
    if (f.date && a.date && f.date !== a.date) {
      skipped.push({ date: f.date, reason: `actual date is ${a.date}, which does not pair with the forecast` });
      continue;
    }
    if (num(f.volume) === null) {
      skipped.push({ date, reason: "the forecast side has no volume" });
      continue;
    }

    const scored = dayAccuracy(f, a, { tolerancePct });
    if (!scored.run.measured && !scored.peak.measured && !scored.aht.measured) {
      skipped.push({ date, reason: scored.run.reason || "nothing measurable on this day" });
      continue;
    }
    perDay.push(scored);
  }

  const run = share(perDay.map((d) => d.run), tolerancePct);
  const peak = share(perDay.map((d) => d.peak), tolerancePct);
  const aht = share(perDay.map((d) => d.aht), tolerancePct);

  return {
    tolerancePct,
    days: perDay,
    skipped,
    dayCount: perDay.length,
    run: withTarget(run, opts.targetPct),
    peak: withTarget(peak, opts.targetPct),
    aht: aht.measuredDays ? withTarget(aht, opts.targetPct) : null,
  };
}

// The two Exhibit 2 measures as one short line each, for a report header. No
// verdict: the target is the operation's, so the line states the share and the
// tolerance it was measured at.
export function accuracyLines(accuracy) {
  if (!accuracy) return [];
  const lines = [];
  const at = `${accuracy.tolerancePct}% of the forecast`;
  if (accuracy.run.accuracyPct !== null) {
    lines.push(
      `Forecast accuracy - run rate: ${accuracy.run.daysWithin} of ${accuracy.run.measuredDays} days ` +
        `(${accuracy.run.accuracyPct}%) within ${at}; period volume ${accuracy.run.biasPct > 0 ? "+" : ""}${accuracy.run.biasPct}% against forecast.`,
    );
  }
  if (accuracy.peak.accuracyPct !== null) {
    lines.push(
      `Forecast accuracy - peak: ${accuracy.peak.daysWithin} of ${accuracy.peak.measuredDays} days ` +
        `(${accuracy.peak.accuracyPct}%) within ${at}.`,
    );
  }
  if (accuracy.skipped.length) {
    lines.push(`${accuracy.skipped.length} day(s) could not be scored and are left out of both shares.`);
  }
  return lines;
}
