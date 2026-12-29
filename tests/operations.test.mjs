// The operations view: a team lead asks about his own workbook and gets answers
// from its rows.
import assert from "node:assert/strict";
import { createState, runTool, teamQuestion, teamAnswer, ROLES } from "../js/agent.js";

const team = {
  master: {
    agents: [
      { id: "P101", name: "Agent One", tl: "Lead A", site: "Site A", lob: "Support-A", status: "Production" },
      { id: "P102", name: "Agent Two", tl: "Lead A", site: "Site B", lob: "Sales-B", status: "Production" },
      { id: "P103", name: "Agent Three", tl: "Lead B", site: "Site A", lob: "Support-A", status: "Production" },
    ],
  },
  shifts: {
    shifts: [
      { id: "P101", startMin: 480, spanHours: 9, breaks: [{ startMin: 120, durMin: 15 }] },
      { id: "P102", startMin: 840, spanHours: 8, breaks: [] },
    ],
  },
  summary: { agents: 3, shiftRowsWithStart: 2, shiftProblems: 0, matchedToRegister: 2, restrictionRows: 4, peakHeads: 2, peakAt: "14:00" },
};

const state = createState({});
state.team = team;

assert.equal(ROLES.operations.label, "Operations", "the operations role exists");

// Who is on at a time.
const at = teamQuestion(state, "who is on at 14:30?");
assert.equal(at.args.kind, "at_time");
assert.equal(at.args.value, "14:30");
const atRes = runTool(state, "team_query", at.args);
assert.equal(atRes.summary.onPhone, 2, "both shifts are running at 14:30");
assert.match(teamAnswer(atRes), /At 14:30 there are 2 agents on the phone/);

// A time when only the late shift is on.
const late = runTool(state, "team_query", { kind: "at_time", value: "20:00" });
assert.equal(late.summary.onPhone, 1);
assert.deepEqual(late.summary.names, ["Agent Two"]);

// An agent by id.
const byId = teamQuestion(state, "what is P101 doing?");
assert.equal(byId.args.kind, "agent");
const one = runTool(state, "team_query", byId.args);
assert.equal(one.summary.name, "Agent One");
assert.equal(one.summary.start, "08:00");
assert.equal(one.summary.shiftHours, 9);
assert.match(teamAnswer(one), /Agent One \(P101\)/);

// An agent by name.
const byName = teamQuestion(state, "tell me about Agent Three");
assert.equal(byName.args.value, "P103");

// A breakdown by site.
const bySite = teamQuestion(state, "break the team down by site");
assert.equal(bySite.args.kind, "team");
assert.equal(bySite.args.value, "site");
const groups = runTool(state, "team_query", bySite.args);
assert.equal(groups.summary.groupedBy, "site");
assert.equal(groups.summary.groups, 2, "two sites");

// Who has no shift data.
const gaps = teamQuestion(state, "who has no shift?");
assert.equal(gaps.args.kind, "gaps");
const gapRes = runTool(state, "team_query", gaps.args);
assert.equal(gapRes.summary.agentsWithoutShift, 1);
assert.match(teamAnswer(gapRes), /1 agents have no shift row/);

// A question with no team workbook goes back to the normal path.
const bare = createState({});
assert.equal(teamQuestion(bare, "who is on at 14:30?"), null);

console.log("operations.test.mjs ok");
