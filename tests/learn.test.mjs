// The learning path: training rows, the CSV, and the model running in JS.
// Every number here is synthetic - the sample CSV and the sample model in the
// repo are made up, and so is the data these tests build.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  TRAINING_COLUMNS,
  FEATURE_NAMES,
  featureVector,
  syntheticTrainingRows,
  trainingRowsFromDays,
  rowsToCsv,
  parseTrainingCsv,
  validateModel,
  predict,
  scoreModel,
  dayIndexOf,
} from "../js/learn.js";

const model = validateModel(JSON.parse(readFileSync(new URL("../models/sample-model.json", import.meta.url), "utf8")));

// Monday = 0.
assert.equal(dayIndexOf("2026-01-05"), 0, "a Monday is 0");
assert.equal(dayIndexOf("2026-01-11"), 6, "a Sunday is 6");
assert.equal(dayIndexOf(""), null, "no date, no day index");
assert.equal(dayIndexOf("not-a-date"), null, "a bad date gives no day index");

// ------------------------------------------------------------- the sample
const rows = syntheticTrainingRows({ weeks: 4, seed: 7 });
assert.equal(rows.length, 4 * 7 * 28, "four weeks of 30-minute intervals from 08:00 to 22:00");
assert.deepEqual(Object.keys(rows[0]), TRAINING_COLUMNS, "every row carries the training columns");
assert.equal(rows[0].interval_time, "08:00");
assert.equal(rows[0].day_of_week, "Monday");
assert.ok(rows.every((r) => r.volume >= 0), "no negative volumes");
assert.ok(rows.every((r) => r.heads > 0), "every interval has heads");

// The CSV round-trips, quoting included.
const csv = rowsToCsv(rows);
assert.equal(csv.split("\n")[0], TRAINING_COLUMNS.join(","), "header is the column list");
const back = parseTrainingCsv(csv);
assert.equal(back.length, rows.length, "every row survives the round trip");
assert.equal(Number(back[5].volume), rows[5].volume);
assert.equal(parseTrainingCsv('a,b\n"x, y","he said ""hi"""')[0].a, "x, y", "quoted commas");
assert.equal(parseTrainingCsv('a,b\n"x, y","he said ""hi"""')[0].b, 'he said "hi"', "escaped quotes");

// ------------------------------------------------------------- the model
assert.equal(FEATURE_NAMES.length, model.normalize.mean.length, "the model takes the features the page builds");
const x = featureVector(rows[0]);
assert.equal(x.length, FEATURE_NAMES.length);
assert.equal(x[0], 1, "a Monday lights the Monday column");
assert.equal(x.slice(0, 7).reduce((s, v) => s + v, 0), 1, "exactly one day is lit");
assert.ok(x.slice(7, 13).every((v) => Math.abs(v) <= 1), "the harmonics stay in [-1, 1]");
assert.ok(Math.abs(x[13] - 301 / 300) < 1e-9, "AHT is scaled by 300");

// Inference is deterministic and lands in the right order of magnitude.
const one = rows[0];
assert.equal(predict(model, one), predict(model, one), "same row, same answer");
assert.ok(Math.abs(predict(model, one) - one.volume) / one.volume < 0.2, "a sample interval predicts within 20%");

// The JS model reproduces the score Python reported for the same held-out days.
const heldOut = rows.filter((r) => r.date >= "2026-01-27");
const score = scoreModel(model, heldOut);
assert.equal(score.n, heldOut.length);
assert.equal(score.n, 168, "six held-out days");
assert.ok(Math.abs(score.wape - model.metrics.wape) < 0.6, `JS WAPE ${score.wape}% against the model file's ${model.metrics.wape}%`);
assert.ok(score.r2 > 0.95, `R squared ${score.r2}`);
assert.equal(score.points.length, heldOut.length);
assert.ok(score.points.every((p) => Number.isFinite(p.predicted) && p.predicted >= 0));

// Rows without a date cannot be predicted: they are left out rather than guessed.
const undated = rows.map((r) => ({ ...r, date: "", day_index: "" }));
assert.equal(scoreModel(model, undated).n, 0, "no day of week, no prediction");

// ------------------------------------------------------- rows from a plan
const day = {
  forecast: {
    date: "2026-01-06",
    intervals: [
      { startMin: 480, volume: 60, ahtSec: 300 },
      { startMin: 510, volume: 80, ahtSec: 300 },
    ],
  },
  evaluation: { perInterval: [{ staffed: 12.5 }, { staffed: 16 }] },
};
const planRows = trainingRowsFromDays([day], { shrinkagePct: 30, absencePct: 5 });
assert.equal(planRows.length, 2);
assert.equal(planRows[0].day_of_week, "Tuesday");
assert.equal(planRows[0].day_index, 1);
assert.equal(planRows[0].interval_time, "08:00");
assert.equal(planRows[0].heads, 12.5, "heads come from the evaluated plan");
assert.equal(planRows[1].shrinkage_pct, 30);

// A rejected file says why instead of failing silently.
assert.throws(() => validateModel({ format: "something-else" }), /wfm-volume-model\/1/);
assert.throws(() => validateModel({ ...model, normalize: { mean: [1, 2], std: [1, 1] } }), /inputs/);

console.log("learn.test.mjs ok");
