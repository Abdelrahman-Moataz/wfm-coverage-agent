// Reading the real workbook shape: registers, shifts, restrictions, interval heads.
import assert from "node:assert/strict";
import { parseMaster, parseShifts, parseRestrictions, intervalHeads, breakPlan, toMinutes, parseModule, readWorkbookShape, rosterFromSheets } from "../js/roster.js";

// Synthetic rows with the real headers - no real data in the repository.
const master = [
  ["ID", "ExternalID", "NetworkID", "Full Name", "TL Name", "Site", "LOB", "Status", "Module", "Road Number", "Site/LOB", "DST Shift Bag"],
  ["E31439", "X1001", "ZSAYEDKA", "Sayed K", "Marco E", "Site A", "Support-A", "Production", "OFF (2) - W (5) - OFF (2)", "-", "Site A", "BAG_A"],
  ["E30688", "X1002", "MSAEEDRA", "Saeed R", "Seifeldin H", "Site B", "Sales-B", "Production", "OFF (3) - W (4)", "-", "Site B", "BAG_A"],
  ["", "", "", "", "", "", "", "", "", "", "", ""],
  ["Total", "", "", "", "", "", "", "", "", "", "", ""],
];
const m = parseMaster(master);
assert.equal(m.agents.length, 2, "blank and total rows are dropped");
assert.equal(m.agents[0].id, "E31439");
assert.equal(m.agents[0].tl, "Marco E");
assert.equal(m.agents[1].lob, "Sales-B");

const shiftsRows = [
  ["ID", "Site", "Module", "Hours", "", "", "", "", "", "EST", "CLT", "Shift Bag"],
  ["E31439", "Site B", "OFF (3) - W (4)", 36, "", "", "", "", "", "06:00:00", "13:00:00", "SHIFT_A"],
  ["E30688", "Site B", "OFF (2) - W (5)", 40, "", "", "", "", "", "14:00:00", "23:00:00", "SHIFT_B"],
  ["E00000", "Site B", "OFF (2) - W (5)", "", "", "", "", "", "", "", "", ""],
];
const sh = parseShifts(shiftsRows);
assert.equal(sh.shifts.length, 2, "the row with no start and no hours is reported, not parsed");
assert.equal(sh.problems.length, 1);
assert.equal(sh.shifts[0].startMin, 360, "06:00 is minute 360");
assert.equal(sh.shifts[1].startMin, 840);

const restrictionRows = [
  ["LEAVES", "SHIFTS", "OFF", "Restrictions", "", "", "", "", "", "", "ID", "ExtRef", "Name", "TL", "LOB", "Site"],
  ["annual 12/12", "pref morning", "Fri", "", "", "", "", "", "", "", "E31439", "X1001", "Sayed K", "Marco E", "Support-A", "Site A"],
  ["", "", "", "no nights", "", "", "", "", "", "", "E30688", "X1002", "Saeed R", "-", "Sales-B", "Site B"],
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

// Sheet recognition is structural: names are never matched and never printed.
const mk = (name, headers, rows) => ({ name, headers, rows, rowCount: rows.length });
const regHeaders = ["ID", "Full Name", "TL Name", "Site", "LOB", "Status", "Module"];
const shiftHeaders = ["ID", "Site", "Module", "Hours", "EST", "CLT"];
const resHeaders = ["LEAVES", "SHIFTS", "OFF", "Restrictions", "ID", "Name", "TL"];
const sheets = [
  mk("anything", ["Interval", "Variance With Shrinkage"], []),
  mk("whatever", regHeaders, [
    { ID: "P1", "Full Name": "Agent One", "TL Name": "Lead A", Site: "Site A", LOB: "Support-A", Status: "Production", Module: "OFF (2) - W (5)" },
    { ID: "P2", "Full Name": "Agent Two", "TL Name": "Lead A", Site: "Site B", LOB: "Sales-B", Status: "Production", Module: "OFF (3) - W (4)" },
  ]),
  mk("other name", shiftHeaders, [
    { ID: "P1", Site: "Site A", Module: "OFF (2) - W (5)", Hours: 9, EST: "06:00:00", CLT: "15:00:00" },
    { ID: "P2", Site: "Site B", Module: "OFF (3) - W (4)", Hours: 8, EST: "14:00:00", CLT: "22:00:00" },
  ]),
  mk("third name", resHeaders, [
    { LEAVES: "annual", SHIFTS: "morning", OFF: "Fri", Restrictions: "", ID: "P1", Name: "Agent One", TL: "Lead A" },
  ]),
  mk("noise", ["a", "b"], [{ a: 1, b: 2 }]),
];
const shape = readWorkbookShape(sheets);
assert.equal(shape.roles.master.rows, 2, "register found by its columns");
assert.equal(shape.roles.shifts.rows, 2, "shift input found by its columns");
assert.equal(shape.roles.restrictions.rows, 1, "restrictions found by their columns");
assert.deepEqual(shape.readableLabels.map((r) => r.label), ["agent register", "shift input", "restrictions and register"]);
assert.equal(shape.viewsOnly, 1, "a formula-only sheet is counted as a view");
assert.equal(shape.unused.length, 1);
const printed = JSON.stringify(shape);
for (const name of ["anything", "whatever", "other name", "third name", "noise"]) {
  assert.ok(!printed.includes(name), `the shape must not carry the sheet name ${name}`);
}
// Everything it prints is either a generic label or "Sheet n" - nothing else.
const printedLabels = [
  ...shape.readableLabels.map((r) => r.label),
  ...shape.views.map((v) => v.label),
  ...shape.unused.map((u) => u.label),
];
const generic = ["agent register", "shift input", "restrictions and register"];
for (const label of printedLabels) {
  assert.ok(generic.includes(label) || /^Sheet \d+$/.test(label), `unexpected label: ${label}`);
}

// The whole workbook read end to end; the summary carries no names either.
const team = rosterFromSheets(sheets);
assert.equal(team.summary.agents, 2);
assert.equal(team.summary.shiftRowsWithStart, 2);
assert.equal(team.summary.matchedToRegister, 2);
assert.equal(team.summary.peakHeads > 0, true);
assert.equal(team.summary.agents, 2);
console.log("roster.test.mjs ok");
