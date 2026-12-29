import assert from "node:assert/strict";
import fs from "node:fs";
import { requireFixture } from "./fixtures.mjs";
import { createRequire } from "node:module";
import { parseWorkbook, detectColumns, forecastFromSheet, tableQuery, tableStats, capacityPlan } from "../js/files.js";
import { normalizeForecast, computeRequirements, DEFAULT_PARAMS } from "../js/engine.js";

const require = createRequire(import.meta.url);
globalThis.XLSX = require("../vendor/xlsx.full.min.js");

// --- intraday forecast workbook
const dayBuf = requireFixture("forecast-day.xlsx");
const day = parseWorkbook(dayBuf, "forecast-day.xlsx");
assert.equal(day.sheets.length, 1);
const sheet = day.sheets[0];
assert.equal(sheet.rowCount, 28, `rows ${sheet.rowCount}`);
assert.deepEqual(sheet.headers, ["Date", "Time", "Volume", "AHT"]);
const types = Object.fromEntries(sheet.columns.map((c) => [c.name, c.type]));
assert.equal(types.Volume, "number");
assert.equal(types.AHT, "number");
assert.ok(["time", "date", "text"].includes(types.Time), `time type ${types.Time}`);

const mapping = detectColumns(sheet);
assert.equal(mapping.timeCol, "Time", `time col ${mapping.timeCol}`);
assert.equal(mapping.volumeCol, "Volume");
assert.equal(mapping.ahtCol, "AHT");

const input = forecastFromSheet(sheet);
assert.equal(input.days.length, 1, "one date in the sheet, one day");
const day0 = input.days[0];
assert.equal(day0.rows.length, 28);
assert.equal(day0.openMin, 480);
assert.equal(day0.closeMin, 1320);
assert.equal(day0.intervalMin, 30);

const stats = tableStats(sheet);
assert.equal(stats.Volume.sum, 3905, `volume sum ${stats.Volume.sum}`);
assert.equal(stats.Volume.max, 190);

const forecast = normalizeForecast(day0);
const req = computeRequirements(forecast, { ...DEFAULT_PARAMS });
assert.equal(req.summary.peakRequired, 42, `peak ${req.summary.peakRequired}`);

// --- weekly capacity workbook
const weekBuf = requireFixture("weekly-capacity.xlsx");
const week = parseWorkbook(weekBuf, "weekly-capacity.xlsx");
const ws = week.sheets[0];
assert.equal(ws.rowCount, 7);
const wmap = detectColumns(ws);
assert.equal(wmap.volumeCol, "Calls offered", `volume col ${wmap.volumeCol}`);
assert.equal(wmap.ahtCol, "Average handle time (sec)", `aht col ${wmap.ahtCol}`);
assert.equal(wmap.dateCol, "Week starting", `date col ${wmap.dateCol}`);

const cap = capacityPlan(ws, {});
assert.equal(cap.summary.dayCount, 7);
assert.equal(cap.summary.totalVolume, 21685, `total volume ${cap.summary.totalVolume}`);
assert.ok(cap.summary.peakFte > cap.summary.averageFte, "peak above average");
assert.ok(cap.summary.peakAgentsAtInterval === null, "no intraday profile in a daily file");
const wed = cap.days.find((d) => d.label.startsWith("2026-12-30"));
assert.ok(wed.fte > 2, `wed fte ${wed.fte}`);

const cap2 = capacityPlan(sheet, {});
assert.equal(cap2.summary.dayCount, 1);
assert.equal(cap2.summary.peakAgentsAtInterval, 42, `intraday peak ${cap2.summary.peakAgentsAtInterval}`);

// --- queries
const q = tableQuery(ws, { groupBy: "Day", aggregate: { column: "Calls offered", fn: "sum" }, sort: { dir: "desc" }, limit: 3 });
assert.equal(q.groups.length, 3);
assert.equal(q.groups[0].value, 4310);
const filtered = tableQuery(ws, { filter: { column: "Calls offered", op: ">", value: 3000 }, select: ["Day", "Calls offered"] });
assert.equal(filtered.matched, 4, `matched ${filtered.matched}`);
const top = tableQuery(ws, { sort: { column: "Calls offered", dir: "desc" }, limit: 2 });
assert.equal(top.rows[0]["Day"], "Wed");

// --- csv path
const csv = Buffer.from("time,volume,aht\n08:00,40,300\n08:30,55,310\n09:00,70,305\n");
const csvBook = parseWorkbook(csv, "small.csv");
assert.equal(csvBook.sheets[0].rowCount, 3);
const csvInput = forecastFromSheet(csvBook.sheets[0]);
assert.equal(csvInput.days.length, 1);
assert.equal(csvInput.days[0].intervalMin, 30);

// --- a week of intervals becomes seven days
{
  const weekFile = parseWorkbook(requireFixture("week-intervals.xlsx"), "week-intervals.xlsx");
  const multi = forecastFromSheet(weekFile.sheets[0]);
  assert.equal(multi.days.length, 7, `days ${multi.days.length}`);
  assert.equal(multi.days[0].label, "2026-12-28");
  assert.equal(multi.days[0].rows.length, 28);
  assert.equal(multi.mapping.dateCol, "Date");
}

console.log("files tests passed");
console.log(JSON.stringify({ weekPeakFte: cap.summary.peakFte, weekPaidHours: cap.summary.totalPaidHours, dayPeakAgents: cap2.summary.peakAgentsAtInterval }));
