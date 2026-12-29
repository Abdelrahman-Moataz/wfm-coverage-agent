import assert from "node:assert/strict";
import {
  DEFAULT_TOLERANCE_PCT,
  differenceOf,
  toleranceBand,
  summarizeDay,
  dayAccuracy,
  forecastAccuracy,
  accuracyLines,
} from "../js/forecast-accuracy.js";

// 1. The COPC difference divides by the forecast, not by the actual. This is
// the point of the whole module: 1000 forecast, 900 actual is a 10% miss, not
// the 11.1% MAPE would report.
const d = differenceOf(1000, 900);
assert.equal(d.differencePct, -10, `difference % got ${d.differencePct}`);
assert.equal(d.absolutePct, 10, `absolute % got ${d.absolutePct}`);
assert.equal(d.difference, -100);
assert.ok(Math.abs(d.absolutePct - 11.1) > 0.5, "difference must not be MAPE over the actual");
// Sign says which way the miss went.
assert.equal(differenceOf(1000, 1080).differencePct, 8);

// 2. No positive forecast means no accuracy to score - never a division by the
// actual and never a silent zero.
assert.equal(differenceOf(0, 50), null);
assert.equal(differenceOf(null, 50), null);
assert.equal(differenceOf(100, null), null);

// 3. The band a tolerance describes, in volume terms.
assert.deepEqual(toleranceBand(1000, 5), { low: 950, high: 1050 });
assert.deepEqual(toleranceBand(547, 10), { low: 492.3, high: 601.7 });
assert.equal(toleranceBand(0, 5), null);
assert.equal(DEFAULT_TOLERANCE_PCT, 5);

// 4. A day of intervals reduces to volume, peak and volume-weighted AHT. The
// peak is the busiest interval; a tie goes to the earlier one.
const intraday = summarizeDay({
  date: "2026-12-01",
  intervalMin: 30,
  intervals: [
    { startMin: 480, volume: 10, ahtSec: 300 },
    { startMin: 510, volume: 40, ahtSec: 200 },
    { startMin: 540, volume: 40, ahtSec: 200 },
    { startMin: 570, volume: 0, ahtSec: 200 },
  ],
});
assert.equal(intraday.volume, 90, `volume ${intraday.volume}`);
assert.equal(intraday.peakVolume, 40, `peak ${intraday.peakVolume}`);
assert.equal(intraday.peakStartMin, 510, `peak start ${intraday.peakStartMin}`);
assert.equal(intraday.ahtSec, 211.1, `weighted AHT ${intraday.ahtSec}`);
assert.equal(intraday.basis, "intervals");

// 5. A day that already carries totals needs no intervals, and a blank cell is
// missing rather than zero.
const totals = summarizeDay({ date: "2026-12-01", volume: "1000", peakVolume: 120, avgAhtSec: 300 });
assert.equal(totals.volume, 1000);
assert.equal(totals.peakVolume, 120);
assert.equal(totals.ahtSec, 300);
assert.equal(totals.basis, "totals");
assert.equal(summarizeDay({ date: "x", volume: "" }).volume, null);

// 6. One day against the day that happened: three measures, each scored on its
// own.
const good = dayAccuracy(
  { date: "2026-12-01", volume: 1000, peakVolume: 120, ahtSec: 300 },
  { date: "2026-12-01", volume: 1040, peakVolume: 125, ahtSec: 315 },
);
assert.equal(good.run.differencePct, 4);
assert.equal(good.run.measured, true);
assert.equal(good.run.withinTolerance, true);
assert.equal(good.peak.absolutePct, 4.2);
assert.equal(good.peak.withinTolerance, true);
assert.equal(good.aht.differencePct, 5);
assert.equal(good.aht.withinTolerance, true, "a 5% AHT miss sits on the 5% band edge and counts as inside");
assert.deepEqual(good.run.band, { low: 950, high: 1050 });

// 7. A day that missed both: run rate off 10%, peak off 16.7%.
const bad = dayAccuracy(
  { date: "2026-12-02", volume: 1000, peakVolume: 120 },
  { date: "2026-12-02", volume: 900, peakVolume: 100 },
);
assert.equal(bad.run.differencePct, -10);
assert.equal(bad.run.withinTolerance, false);
assert.equal(bad.peak.differencePct, -16.7);
assert.equal(bad.peak.withinTolerance, false);
// No AHT on either side is not a miss, it is unmeasured.
assert.equal(bad.aht.measured, false);
assert.match(bad.aht.reason, /AHT/);

// 8. The tolerance is an argument, and the band edge is inside. The same 10%
// miss counts at a 10% tolerance.
const loose = dayAccuracy(
  { date: "2026-12-02", volume: 1000, peakVolume: 120 },
  { date: "2026-12-02", volume: 900, peakVolume: 100 },
  { tolerancePct: 10 },
);
assert.equal(loose.run.withinTolerance, true, "10% miss at a 10% tolerance is inside the band");
assert.equal(loose.peak.withinTolerance, false, "16.7% is still outside a 10% tolerance");
assert.equal(loose.tolerancePct, 10);

// 9. When the peak moved, say when it moved to.
const shifted = dayAccuracy(
  { date: "2026-12-03", volume: 1000, peakVolume: 120, peakStartMin: 600 },
  { date: "2026-12-03", volume: 1000, peakVolume: 120, peakStartMin: 660 },
);
assert.equal(shifted.peak.peakShiftMin, 60);
assert.equal(shifted.peak.withinTolerance, true);

// 10. A day with no intraday peak is unmeasured for peak, not a zero peak.
const totalsOnly = dayAccuracy({ date: "2026-12-04", volume: 1000 }, { date: "2026-12-04", volume: 1000 });
assert.equal(totalsOnly.run.measured, true);
assert.equal(totalsOnly.peak.measured, false);
assert.match(totalsOnly.peak.reason, /intraday peak/);

// 11. The set: the share of days inside tolerance, counted by day, and the
// period-wide difference weighted by volume.
const accuracy = forecastAccuracy(
  [
    {
      forecast: { date: "2026-12-01", volume: 1000, peakVolume: 120 },
      actual: { date: "2026-12-01", volume: 1040, peakVolume: 125 },
    },
    {
      forecast: { date: "2026-12-02", volume: 1000, peakVolume: 120 },
      actual: { date: "2026-12-02", volume: 900, peakVolume: 100 },
    },
    {
      forecast: { date: "2026-12-03", volume: 2000, peakVolume: 240 },
      actual: { date: "2026-12-03", volume: 1980, peakVolume: 250 },
    },
  ],
  { tolerancePct: 5 },
);
assert.equal(accuracy.dayCount, 3);
assert.equal(accuracy.run.measuredDays, 3);
assert.equal(accuracy.run.daysWithin, 2);
assert.equal(accuracy.run.accuracyPct, 66.7, `run share ${accuracy.run.accuracyPct}`);
// The peak shares do not have to match the run shares: day 2 missed both.
assert.equal(accuracy.peak.daysWithin, 2);
assert.equal(accuracy.peak.accuracyPct, 66.7);
// Totals: forecast 4000, actual 3920.
assert.equal(accuracy.run.forecastTotal, 4000);
assert.equal(accuracy.run.actualTotal, 3920);
assert.equal(accuracy.run.biasPct, -2);
// Absolute misses are 40, 100 and 20: 160 / 4000 = 4.0% of the forecast.
assert.equal(accuracy.run.weightedAbsolutePct, 4);
// The plain average of 4.0, 10.0 and 1.0 treats every day the same size.
assert.equal(accuracy.run.meanAbsolutePct, 5);
assert.equal(accuracy.aht, null, "no AHT anywhere means no AHT measure");

// 12. A day that cannot be scored is a hole in the data, not a miss. It is
// listed with its reason and kept out of both shares.
const withHoles = forecastAccuracy([
  { forecast: { date: "2026-12-05", volume: 1000 }, actual: { date: "2026-12-05", volume: 1000 } },
  { forecast: { date: "2026-12-06", volume: 1000 }, actual: null },
  { forecast: { date: "2026-12-07", volume: 0 }, actual: { date: "2026-12-07", volume: 400 } },
  { forecast: { date: "2026-12-08", volume: 1000 }, actual: { date: "2026-12-09", volume: 1000 } },
]);
assert.equal(withHoles.dayCount, 1);
assert.equal(withHoles.run.measuredDays, 1);
assert.equal(withHoles.run.accuracyPct, 100);
assert.equal(withHoles.skipped.length, 3);
assert.match(withHoles.skipped[0].reason, /no actual side/);
assert.match(withHoles.skipped[1].reason, /zero/);
assert.match(withHoles.skipped[2].reason, /does not pair/);

// 13. Interval-shaped days pair up too - the shape the plan actually holds.
const fromIntervals = forecastAccuracy(
  [
    {
      forecast: { date: "2026-12-10", intervalMin: 30, intervals: [{ startMin: 480, volume: 50 }, { startMin: 510, volume: 80 }] },
      actual: { date: "2026-12-10", intervalMin: 30, intervals: [{ startMin: 480, volume: 52 }, { startMin: 510, volume: 82 }] },
    },
  ],
  { tolerancePct: 5 },
);
assert.equal(fromIntervals.run.forecastTotal, 130);
assert.equal(fromIntervals.run.actualTotal, 134);
assert.equal(fromIntervals.run.differencePct, undefined, "the set reports shares, not one day's difference");
assert.equal(fromIntervals.run.accuracyPct, 100, "run rate 134 vs 130 is +3.1%");
assert.equal(fromIntervals.days[0].peak.forecast, 80, "peak is the busiest interval, not the day total");
assert.equal(fromIntervals.days[0].peak.actual, 82);
assert.equal(fromIntervals.days[0].peak.peakShiftMin, 0);
assert.equal(fromIntervals.peak.accuracyPct, 100);

// 14. The target is the operation's, so it is optional and echoed when given.
const targeted = forecastAccuracy(
  [
    { forecast: { date: "a", volume: 1000 }, actual: { date: "a", volume: 1040 } },
    { forecast: { date: "b", volume: 1000 }, actual: { date: "b", volume: 900 } },
  ],
  { tolerancePct: 5, targetPct: 90 },
);
assert.equal(targeted.run.accuracyPct, 50);
assert.equal(targeted.run.targetPct, 90);
assert.equal(targeted.run.onTarget, false);
assert.equal(accuracy.run.targetPct, null);
assert.equal(accuracy.run.onTarget, null);

// 15. Empty and malformed input yields no numbers rather than NaN.
const empty = forecastAccuracy([], {});
assert.equal(empty.dayCount, 0);
assert.equal(empty.run.accuracyPct, null);
assert.equal(empty.run.biasPct, null);
assert.deepEqual(empty.skipped, []);
assert.deepEqual(forecastAccuracy(null).days, []);
const junk = forecastAccuracy([null, { forecast: { date: "c" } }, {}]);
assert.equal(junk.dayCount, 0);
assert.equal(junk.skipped.length, 3);
assert.ok(junk.skipped.every((s) => typeof s.reason === "string" && s.reason.length > 0));

// 16. The two Exhibit 2 lines, with no verdict and no NaN.
const lines = accuracyLines(accuracy);
assert.equal(lines.length, 2, `lines: ${JSON.stringify(lines)}`);
assert.match(lines[0], /run rate: 2 of 3 days \(66\.7%\) within 5% of the forecast/);
assert.match(lines[0], /period volume -2% against forecast/);
assert.match(lines[1], /peak: 2 of 3 days \(66\.7%\)/);
assert.ok(lines.every((l) => !/NaN|undefined/.test(l)), `lines: ${JSON.stringify(lines)}`);
const holedLines = accuracyLines(withHoles);
assert.match(holedLines[holedLines.length - 1], /3 day\(s\) could not be scored/);
assert.deepEqual(accuracyLines(null), []);

console.log("forecast accuracy: all checks passed");
