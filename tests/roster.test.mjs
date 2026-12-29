// Reading the real workbook shape: registers, shifts, restrictions, interval heads.
import assert from "node:assert/strict";
import { parseMaster, parseShifts, parseRestrictions, intervalHeads, breakPlan, toMinutes, parseModule, readWorkbookShape } from "../js/roster.js";

// Synthetic rows with the real headers - no real data in the repository.
const master = [
  ["Intelcia ID", "EWFMID", "NetworkID", "Full Name", "TL Name", "Site", "LOB", "Status", "Module", "Road Number", "Site/LOB", "DST Shift Bag"],
  ["E31439", "N149304", "ZSAYEDKA", "Sayed K", "Marco E", "Cairo", "Virtual-CSR-Eng", "Production", "OFF (2) - W (5) - OFF (2)", "-", "Cairo V", "WFM-EG_(DST)"],
  ["E30688", "N084694", "MSAEEDRA", "Saeed R", "Seifeldin H", "Alex", "OPT-Retention", "Production", "OFF (3) - W (4)", "-", "Alex OPT", "WFM-EG_(DST)"],
  ["", "", "", "", "", "", "", "", "", "", "", ""],
  ["Total", "", "", "", "", "", "", "", "", "", "", ""],
];
const m = parseMaster(master);
assert.equal(m.agents.length, 2, "blank and total rows are dropped");
assert.equal(m.agents[0].id, "E31439");
assert.equal(m.agents[0].tl, "Marco E");
assert.equal(m.agents[1].lob, "OPT-Retention");

const shiftsRows = [
  ["Intelcia ID", "Site", "Module", "Hours", "", "", "", "", "", "EST", "CLT", "Shift Bag"],
  ["E31439", "Alex", "OFF (3) - W (4)", 36, "", "", "", "", "", "06:00:00", "13:00:00", "EG_1PM_CLT"],
  ["E30688", "Alex", "OFF (2) - W (5)", 40, "", "", "", "", "", "14:00:00", "23:00:00", "EG_3PM_CLT"],
  ["E00000", "Alex", "OFF (2) - W (5)", "", "", "", "", "", "", "", "", ""],
];
const sh = parseShifts(shiftsRows);
assert.equal(sh.shifts.length, 2, "the row with no start and no hours is reported, not parsed");
assert.equal(sh.problems.length, 1);
assert.equal(sh.shifts[0].startMin, 360, "06:00 is minute 360");
assert.equal(sh.shifts[1].startMin, 840);

const restrictionRows = [
  ["LEAVES", "SHIFTS", "OFF", "Restrictions", "", "", "", "", "", "", "ID", "EWFM", "Name", "TL", "LOB", "Site"],
  ["annual 12/12", "pref morning", "Fri", "", "", "", "", "", "", "", "E31439", "N149304", "Sayed K", "Marco E", "Virtual-CSR-Eng", "Cairo"],
  ["", "", "", "no nights", "", "", "", "", "", "", "E30688", "N084694", "Saeed R", "-", "OPT-Retention", "Alex"],
];
const r = parseRestrictions(restrictionRows);
assert.equal(r.leaves.length, 1);
assert.equal(r.leaves[0].value, "annual 12/12");
assert.equal(r.shiftPrefs[0].value, "pref morning");
assert.equal(r.restrictions[0].value, "no nights");
assert.equal(r.register.length, 2);
assert.equal(r.register[1].tl, "-");

// Breaks sit inside the shift as 15 + 15 + 30, the way the planner places them.
const plan = breakPlan(540);
assert.deepEqual(plan.map((b) => b.durMin), [15, 30, 15], "9h shift: 15 + 30 + 15");
assert.equal(plan.reduce((s2, b) => s2 + b.durMin, 0), 60, "one hour of break in a 9h shift");
assert.deepEqual(breakPlan(480).map((b) => b.durMin), [15, 15], "8h shift: two 15s");
assert.deepEqual(breakPlan(360).map((b) => b.durMin), [15], "6h shift: one 15");

// Heads per interval: a 06:00-15:00 shift with those breaks.
const heads = intervalHeads([{ id: "E1", startMin: 360, hours: 9 }], { intervalMin: 30 });
const at = (min) => heads.heads[Math.floor(min / 30)];
assert.equal(heads.placed, 1);
assert.equal(heads.breakMinutes, 60);
assert.equal(at(360), 1, "06:00 is covered");
assert.equal(at(480), 0.5, "the 15-minute break at 08:00 costs half of that interval");
assert.equal(at(510), 1, "08:30 is covered again");
assert.equal(at(780), 0.5, "the 15-minute break at 13:00 costs half of that interval");
assert.equal(at(870), 1, "14:30 is still covered");
assert.equal(at(900), 0, "15:00 is the end of the shift");
assert.equal(at(0), 0, "midnight is not covered");
const covered = heads.heads.reduce((s2, h) => s2 + h, 0) / 2;
assert.equal(covered, 8, "8 hours on the phone");

// Module patterns and times in their various shapes.
assert.deepEqual(parseModule("OFF (3) - W (4) - OFF (3)"), { pattern: "OFF (3) - W (4) - OFF (3)", off: 3, work: 4 });
assert.equal(toMinutes("06:00"), 360);
assert.equal(toMinutes("06:00:00"), 360);
assert.equal(toMinutes(0.25), 360);
assert.equal(toMinutes(""), null);

// Sheet recognition on the real workbook's sheet list.
const shape = readWorkbookShape(
  ["Macros", "Scheduler", "Restriction", "TL", "Action Plan", "TO SCH", "To Report", "Teleopti-People", "Intelcia HC", "Insert", "Days OFF BD", "CSR Breakdown", "Intelcia Leavers", "MM Login", "Dont Touch"],
  { "Intelcia HC": 2082, Insert: 457, Restriction: 225 },
);
assert.equal(shape.recognised.master.sheet, "Intelcia HC");
assert.equal(shape.recognised.master.rows, 2082);
assert.equal(shape.recognised.shifts.sheet, "Insert");
assert.deepEqual(shape.readable, ["master", "shifts", "restrictions"]);
assert.deepEqual(shape.viewsOnly, ["schedulerView", "actionPlanView"]);
assert.ok(shape.unknown.includes("Dont Touch"));
console.log("roster.test.mjs ok");
