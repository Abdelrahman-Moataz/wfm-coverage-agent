// The learning path: a training table out of the page, and a small model back
// in. Pure functions - no DOM, no network, no library. The model is plain JSON,
// so the page runs it in the browser with nothing uploaded and nothing hosted.
//
// Column order here is the contract with scripts/train_model.py and the Colab
// notebook: change it in one place and change it in all three.

import { fmtTime } from "./engine.js";

export const TRAINING_COLUMNS = [
  "date",
  "day_of_week",
  "day_index",
  "interval_start",
  "interval_time",
  "volume",
  "aht_sec",
  "heads",
  "shrinkage_pct",
  "absence_pct",
];

export const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

// Monday = 0, Sunday = 6. Returns null when the date is missing or not ISO.
export function dayIndexOf(date) {
  const s = String(date || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return (d.getUTCDay() + 6) % 7;
}

// ---------------------------------------------------------------- features
//
// Day of week as seven one-hot columns, time of day as three harmonics, plus
// AHT and the two shrinkage parts. Planned heads are deliberately NOT an input:
// in a plan they are derived from the volume being predicted, so feeding them
// back would leak the answer and make the score look far better than it is.

export const FEATURE_NAMES = [
  "dow_0",
  "dow_1",
  "dow_2",
  "dow_3",
  "dow_4",
  "dow_5",
  "dow_6",
  "sin1",
  "cos1",
  "sin2",
  "cos2",
  "sin3",
  "cos3",
  "aht",
  "shrinkage",
  "absence",
];

const num = (v, fallback = 0) => {
  if (v === "" || v == null) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export function featureVector(row) {
  const dow = Number(row.day_index);
  const minutes = num(row.interval_start);
  const t = (minutes / 1440) * Math.PI * 2;
  const x = new Array(7).fill(0);
  if (Number.isFinite(dow) && dow >= 0 && dow <= 6) x[Math.round(dow)] = 1;
  for (let k = 1; k <= 3; k++) x.push(Math.sin(k * t), Math.cos(k * t));
  x.push(num(row.aht_sec, 300) / 300, num(row.shrinkage_pct, 30) / 100, num(row.absence_pct, 5) / 100);
  return x;
}

// ---------------------------------------------------------------- the model
//
// {"format":"wfm-volume-model/1", "normalize":{"mean":[],"std":[]},
//  "layers":[{"w":[[..]],"b":[..]}, {"w":[[..]],"b":[..]}],
//  "activations":["tanh","linear"], "target_transform":"log1p", "metrics":{..}}

export function validateModel(model) {
  const bad = (why) => {
    throw new Error(`This is not a model file this page can run: ${why}.`);
  };
  if (!model || typeof model !== "object") bad("it is not an object");
  if (model.format !== "wfm-volume-model/1") bad(`format is "${model.format ?? "missing"}", expected wfm-volume-model/1`);
  const mean = model.normalize?.mean;
  const std = model.normalize?.std;
  if (!Array.isArray(mean) || !Array.isArray(std)) bad("the input scaling is missing");
  if (mean.length !== FEATURE_NAMES.length) bad(`${mean.length} inputs, this page expects ${FEATURE_NAMES.length}`);
  if (!Array.isArray(model.layers) || !model.layers.length) bad("it has no layers");
  let width = mean.length;
  model.layers.forEach((layer, i) => {
    if (!Array.isArray(layer.w) || layer.w.length !== width) bad(`layer ${i + 1} does not take ${width} inputs`);
    if (!Array.isArray(layer.b) || layer.b.length !== layer.w[0].length) bad(`layer ${i + 1} has mismatched weights and bias`);
    layer.w.forEach((row) => {
      if (!Array.isArray(row) || row.length !== layer.w[0].length) bad(`layer ${i + 1} is not a full weight matrix`);
    });
    width = layer.b.length;
  });
  if (width !== 1) bad("the last layer should have one output");
  return model;
}

export function predict(model, row) {
  let a = featureVector(row).map(
    (v, i) => (v - model.normalize.mean[i]) / (model.normalize.std[i] || 1),
  );
  model.layers.forEach((layer, li) => {
    const out = new Array(layer.b.length).fill(0);
    for (let j = 0; j < layer.b.length; j++) {
      let s = layer.b[j];
      for (let i = 0; i < a.length; i++) s += a[i] * layer.w[i][j];
      out[j] = model.activations?.[li] === "tanh" ? Math.tanh(s) : s;
    }
    a = out;
  });
  const y = a[0];
  return model.target_transform === "log1p" ? Math.max(0, Math.expm1(y)) : y;
}

// How the model did on rows it was not trained on: mean absolute error in
// calls, WAPE (the volume-weighted error a forecaster reports), R squared, and
// the average signed error so an over- or under-forecast shows.
export function scoreModel(model, rows) {
  const usable = (rows || []).filter((r) => Number.isFinite(Number(r.volume)) && r.day_index !== "" && r.day_index != null);
  if (!usable.length) return { n: 0, mae: 0, wape: 0, r2: 0, bias: 0 };
  let abs = 0;
  let signed = 0;
  let total = 0;
  let ssRes = 0;
  const actuals = usable.map((r) => Number(r.volume));
  const meanActual = actuals.reduce((s, v) => s + v, 0) / actuals.length;
  let ssTot = 0;
  const points = usable.map((r) => {
    const actual = Number(r.volume);
    const predicted = predict(model, r);
    abs += Math.abs(predicted - actual);
    signed += predicted - actual;
    total += actual;
    ssRes += (predicted - actual) ** 2;
    ssTot += (actual - meanActual) ** 2;
    return { ...r, predicted: Math.round(predicted * 100) / 100 };
  });
  return {
    n: usable.length,
    mae: Math.round((abs / usable.length) * 100) / 100,
    wape: total > 0 ? Math.round((abs / total) * 1000) / 10 : 0,
    r2: ssTot > 0 ? Math.round((1 - ssRes / ssTot) * 1000) / 1000 : 0,
    bias: Math.round((signed / usable.length) * 100) / 100,
    points,
  };
}

// ------------------------------------------------------------- training rows

// One row per interval from the days already loaded in the page. Heads come
// from the evaluated plan when there is one.
export function trainingRowsFromDays(days, opts = {}) {
  const rows = [];
  const shrinkagePct = opts.shrinkagePct ?? 30;
  const absencePct = opts.absencePct ?? 5;
  for (const day of days || []) {
    const forecast = day.forecast || day;
    const intervals = forecast.intervals || [];
    const evaluated = day.evaluation?.perInterval || null;
    const date = forecast.date || "";
    const dow = dayIndexOf(date);
    intervals.forEach((iv, i) => {
      rows.push({
        date,
        day_of_week: dow == null ? "" : DAY_NAMES[dow],
        day_index: dow == null ? "" : dow,
        interval_start: iv.startMin,
        interval_time: fmtTime(iv.startMin),
        volume: iv.volume,
        aht_sec: iv.ahtSec,
        heads: evaluated?.[i]?.staffed ?? "",
        shrinkage_pct: shrinkagePct,
        absence_pct: absencePct,
      });
    });
  }
  return rows;
}

// Synthetic data for the sample, the tests and every committed file. His
// workbook never leaves his machine, so nothing real is ever in the repo.
export function syntheticTrainingRows(opts = {}) {
  const weeks = opts.weeks ?? 4;
  const intervalMin = opts.intervalMin ?? 30;
  const openMin = opts.openMin ?? 480;
  const closeMin = opts.closeMin ?? 1320;
  const start = opts.startDate ?? "2026-01-05"; // a Monday
  const rnd = mulberry32(opts.seed ?? 7);
  const dayFactor = [1.06, 1.0, 1.02, 1.0, 0.94, 0.74, 0.86];
  const rows = [];
  const base = new Date(`${start}T00:00:00Z`);
  for (let d = 0; d < weeks * 7; d++) {
    const date = new Date(base.getTime() + d * 86400000).toISOString().slice(0, 10);
    const dow = dayIndexOf(date);
    const factor = dayFactor[dow];
    const dayShrink = Math.round((30 + (rnd() - 0.5) * 4) * 10) / 10;
    const dayAbsence = Math.round((5 + (rnd() - 0.5) * 1.6) * 10) / 10;
    for (let m = openMin; m < closeMin; m += intervalMin) {
      const morning = 265 * Math.exp(-(((m - 660) / 95) ** 2));
      const afternoon = 215 * Math.exp(-(((m - 960) / 115) ** 2));
      const volume = Math.max(0, Math.round((38 + morning + afternoon) * factor * (0.94 + rnd() * 0.12)));
      const aht = Math.round(268 + 34 * Math.sin((m / 1440) * Math.PI * 2) + (rnd() - 0.5) * 18);
      const onPhone = (volume * aht) / 1800 / 0.72; // agents busy at 72% occupancy
      const heads = Math.max(1, Math.round(onPhone / (1 - dayShrink / 100 - dayAbsence / 100)));
      rows.push({
        date,
        day_of_week: DAY_NAMES[dow],
        day_index: dow,
        interval_start: m,
        interval_time: fmtTime(m),
        volume,
        aht_sec: aht,
        heads,
        shrinkage_pct: dayShrink,
        absence_pct: dayAbsence,
      });
    }
  }
  return rows;
}

function mulberry32(a) {
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------- CSV

const cell = (v) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function rowsToCsv(rows, columns = TRAINING_COLUMNS) {
  const lines = [columns.join(",")];
  for (const row of rows) lines.push(columns.map((c) => cell(row[c])).join(","));
  return `${lines.join("\n")}\n`;
}

export function parseTrainingCsv(text) {
  const lines = String(text || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((l) => l.trim() !== "");
  if (!lines.length) return [];
  const split = (line) => {
    const out = [];
    let cur = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ",") {
        out.push(cur);
        cur = "";
      } else cur += ch;
    }
    out.push(cur);
    return out;
  };
  const header = split(lines[0]).map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cells = split(line);
    const row = {};
    header.forEach((h, i) => {
      row[h] = cells[i] ?? "";
    });
    return row;
  });
}
