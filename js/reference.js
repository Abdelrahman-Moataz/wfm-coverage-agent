// The reference shelf: every term this tool uses, what it means, the formula
// behind it, and how the number is worked out step by step - so a number on the
// page can always be traced back to its definition.
//
// Worked examples are computed here with the same functions the planner uses,
// so the reference cannot drift from the engine.

import { serviceLevel, occupancy, erlangC } from "./erlang.js";
import { REFERENCE_PATCH } from "./adherence-asa.js";
import { UTILIZATION_REFERENCE_GROUP } from "./utilization.js";

const pct = (x, d = 1) => `${(x * 100).toFixed(d)}%`;

// A worked example used by the queue-maths entries: 45 contacts in a half hour,
// 310s handle time, 11 agents on the phone, 20s answer target.
const EX = (() => {
  const volume = 45;
  const aht = 310;
  const intervalSec = 1800;
  const agents = 11;
  const load = (volume * aht) / intervalSec;
  const occ = occupancy(load, agents);
  const sl = serviceLevel(load, agents, aht, 20);
  const c = erlangC(load, agents);
  return { volume, aht, intervalSec, agents, load, occ, sl, c };
})();

export const REFERENCE_GROUPS = [
  {
    id: "basics",
    title: "The basics",
    items: [
      {
        term: "Interval",
        plain: "The slice of time the plan is built in. Everything - volume, agents, coverage - is counted per interval, then added up for the day.",
        formula: "intervals in the day = (close − open) ÷ interval length",
        steps: [
          "This tool plans in 30-minute intervals, 48 across a full day.",
          "A forecast with a different interval (15 minutes, 60 minutes) is read at its own interval and compared only against the same interval.",
        ],
        where: "Interval view, one row per interval.",
      },
      {
        term: "Volume (contacts offered)",
        plain: "How many contacts arrive in an interval and ask for an agent.",
        formula: "volume = forecast contacts for that interval",
        steps: [
          "From your file: the contacts column for that date and time.",
          "From a projection: the trend line for the day, multiplied by the weekday factor, split across the day by the intraday shape.",
        ],
        where: "Interval view, the volume column.",
      },
      {
        term: "AHT (average handle time)",
        plain: "How long one contact takes an agent, start to finish: talk time plus hold plus after-call work.",
        formula: "AHT = total handling seconds ÷ contacts handled",
        steps: [
          "Use seconds, not minutes: the queue maths needs the same unit everywhere.",
          "If your file has talk, hold and wrap as separate columns, they are added into one AHT.",
        ],
        where: "KPI strip and every interval row.",
      },
      {
        term: "Workload hours",
        plain: "The raw work in the day, before any staffing: contacts multiplied by handle time.",
        formula: "workload hours = Σ (volume × AHT) ÷ 3600",
        steps: [
          "For each interval: contacts × handle seconds = handling seconds.",
          "Add every interval, then divide by 3600 to get hours.",
        ],
        where: "Report headline, and the capacity plan's paid-hours line.",
      },
      {
        term: "FTE (full-time equivalent)",
        plain: "One person working full paid hours. Two people at half the hours are one FTE.",
        formula: "FTE = paid hours ÷ paid hours of one full-time person",
        steps: [
          "A 9-hour shift here pays 8.5 hours, so 40 paid hours a week is about 4.7 such shifts.",
          "Capacity plans report FTE per day so a month of work can be read as a headcount.",
        ],
        where: "Capacity plan card.",
      },
      {
        term: "Erlang (unit of load)",
        plain: "The amount of work one person can do non-stop for the interval. 7.75 erlangs means 7.75 people would be busy every second of the interval.",
        formula: "erlangs = (volume × AHT in seconds) ÷ interval seconds",
        steps: [
          `Example: ${EX.volume} contacts × ${EX.aht}s ÷ ${EX.intervalSec}s = ${EX.load.toFixed(2)} erlangs.`,
          "Load is what drives every queue number below; agents are compared against it.",
        ],
        where: "Interval view, the erlangs column.",
      },
    ],
  },
  {
    id: "queue",
    title: "The queue maths",
    items: [
      {
        term: "Erlang C",
        plain: "The probability that a contact has to wait at all, given the load and the number of agents. It is the model behind every staffing number here.",
        formula:
          "Erlang B = recursive; Erlang C = B ÷ (1 − (load ÷ agents) × (1 − B)); agents must exceed load or the queue never clears",
        steps: [
          `Example: load ${EX.load.toFixed(2)} erlangs with ${EX.agents} agents gives C = ${EX.c.toFixed(3)}, so about ${(EX.c * 100).toFixed(0)}% of contacts wait.`,
          "If agents ≤ load the queue grows without limit, so the tool refuses to staff an interval below its load.",
        ],
        where: "Every requirement figure in the plan.",
      },
      {
        term: "Service level (SL)",
        plain: "The share of contacts answered inside the target time. 80% in 20 seconds means 80 out of 100 contacts are answered within 20 seconds.",
        formula: "SL = 1 − C × e^(−(agents − load) × target seconds ÷ AHT)",
        steps: [
          `Example: ${EX.agents} agents on ${EX.load.toFixed(2)} erlangs at ${EX.aht}s AHT gives ${pct(EX.sl)} in 20 seconds.`,
          "The plan targets the service level you set, interval by interval, then reports the volume-weighted day figure.",
        ],
        where: "KPI strip (modelled SL) and the report headline.",
      },
      {
        term: "ASA (average speed of answer)",
        plain: "The average wait across the contacts that wait. The other half of the service-level story: SL counts how many, ASA counts how long.",
        formula: "ASA = C × AHT ÷ (agents − load)",
        steps: [
          "A day can hit its service level and still have a poor ASA if the contacts that wait wait a long time.",
          "This tool reports the modelled service level; ASA is derived from the same C, load and agents.",
        ],
        where: "Derived from the same numbers as SL.",
      },
      {
        term: "Occupancy",
        plain: "How busy the agents on the phone actually are: load divided by agents.",
        formula: "occupancy = load ÷ agents",
        steps: [
          `Example: ${EX.load.toFixed(2)} erlangs over ${EX.agents} agents = ${pct(EX.occ)} occupied.`,
          "The plan caps occupancy (85% by default). Past the cap agents burn out and the queue gets worse, not better.",
          "The requirement is the smaller of what the service level needs and what the occupancy cap allows - the plan says which one was binding in each interval.",
        ],
        where: "Interval view and the requirement note in the report.",
      },
      {
        term: "Required agents (on-phone requirement)",
        plain: "The fewest agents that meet the service-level target without breaking the occupancy cap.",
        formula: "required = smallest n where SL(n) ≥ target and occupancy(n) ≤ cap",
        steps: [
          "Start at one agent and add agents one at a time.",
          "Stop at the first count that satisfies both the service level and the occupancy cap.",
          "If the agent cap is reached first, the interval is flagged as capped rather than quietly understaffed.",
        ],
        where: "Interval view, the on-phone column.",
      },
      {
        term: "Abandonment and patience",
        plain: "Real queues lose contacts who hang up. This model does not simulate abandonment: it staffs to a service-level target, which is the standard planning assumption.",
        formula: "not modelled",
        steps: [
          "If you have abandonment data, treat the service-level target as the guardrail and watch abandonment separately in your own reporting.",
          "The report says this in its assumptions so nobody reads the modelled SL as a measured one.",
        ],
        where: "Report, assumptions section.",
      },
    ],
  },
  {
    id: "people",
    title: "People and paid time",
    items: [
      {
        term: "Shrinkage",
        plain: "Paid time when an agent is not taking contacts: breaks, meetings, training, coaching, one-to-ones, system downtime.",
        formula: "combined shrinkage = 1 − (1 − a) × (1 − b) × (1 − c) …",
        steps: [
          "Shrinkage parts multiply, they do not add: 10% and 10% is 19%, not 20%.",
          "This tool keeps breaks, meetings, training and coaching as separate parts, each with its own effect in hours, so you can see which one is expensive.",
        ],
        where: "Shrinkage card, and the shrinkage column per interval.",
      },
      {
        term: "Absence",
        plain: "Planned and unplanned time off the roster: sick leave, no-shows, holidays. Kept separate from shrinkage on purpose.",
        formula: "absence % = absent hours ÷ scheduled paid hours",
        steps: [
          "Shrinkage is time at work but off the phone; absence is time not at work at all.",
          "The commitment adds absence on top of shrinkage, so a 30% shrinkage and 5% absence day needs 1 ÷ (0.7 × 0.95) = 1.50 agents per productive agent.",
        ],
        where: "Shrinkage card, and the absence column per interval.",
      },
      {
        term: "Commitment",
        plain: "The number of heads you must have on the roster for that interval so that, after shrinkage and absence, enough are on the phone.",
        formula: "commitment = ceil( required ÷ (1 − shrinkage) ÷ (1 − absence) )",
        steps: [
          "Take the on-phone requirement for the interval.",
          "Divide by (1 − shrinkage) to cover breaks, meetings, training and coaching.",
          "Divide by (1 − absence) to cover the people who will not turn up.",
          "Round up, because half a person cannot be rostered.",
        ],
        where: "Interval view, commitment column; every cell's hover shows the arithmetic.",
      },
      {
        term: "Heads (scheduled heads)",
        plain: "The agents your shift plan actually puts on the roster in that interval.",
        formula: "heads = number of shifts covering the interval",
        steps: [
          "A shift covers an interval when the interval sits inside the shift's on-phone window, breaks excluded.",
          "Heads is a count of people, so it moves in whole numbers; the commitment can be fractional before it is rounded up.",
        ],
        where: "Interval view, heads column.",
      },
      {
        term: "On floor",
        plain: "How many of the scheduled heads are expected to be at their desk after absence.",
        formula: "on floor = heads × (1 − absence %)",
        steps: [
          "Heads is who is rostered; on floor is who is expected to actually be there.",
          "The variance is judged against the commitment, which already includes absence, so on floor is there to show the gap in people, not just in paperwork.",
        ],
        where: "Interval view, on-floor column.",
      },
      {
        term: "Variance (coverage gap)",
        plain: "Heads minus commitment. Positive means you are over, negative means you are short, and the sign is the colour of the cell.",
        formula: "variance = heads − commitment",
        steps: [
          "Green where the number is at or above zero, red where it is below.",
          "The day total is reported as hours: variance × interval length, summed across the day.",
        ],
        where: "Every cell of the coverage grid, and the overstaff/understaff KPIs.",
      },
      {
        term: "Paid hours vs productive hours",
        plain: "Paid hours are what the roster costs. Productive hours are the part spent on contacts.",
        formula: "productive hours = paid hours × (1 − shrinkage) × (1 − absence)",
        steps: [
          "A 9-hour shift pays 8.5 hours: 8 hours on the phone plus a 1-hour break split 15 + 15 + 30 minutes.",
          "The plan compares the paid hours it schedules against the gross hours the requirement needs, so the cost of the pattern is visible.",
        ],
        where: "KPI strip: paid hours, and the hours needed underneath.",
      },
      {
        term: "Break structure",
        plain: "How the unpaid break inside a shift is split, because it decides which intervals a shift really covers.",
        formula: "9h shift = 8h on the phone + 15 + 15 + 30 min break = 8.5 paid hours",
        steps: [
          "The planner places breaks inside the shift rather than ignoring them, so a shift does not count as coverage while its agent is on a break.",
          "Other shift lengths follow the same rule: hours at work minus the break, paid at the paid rate.",
        ],
        where: "Shift plan table, paid hours each.",
      },
      {
        term: "Adherence and conformance",
        plain: "Adherence is whether agents are where the schedule says, when it says. Conformance is whether the time worked matches the time scheduled.",
        formula: "adherence = minutes in adherence ÷ minutes scheduled",
        steps: [
          "Adherence is measured after the fact against the roster; this tool plans the roster, it does not measure adherence.",
          "The plan is only as good as the adherence to it: 5 points of missed adherence eats most of a 5% coverage cushion.",
        ],
        where: "Explained here; measured by your own real-time reporting.",
      },
    ],
  },
  {
    id: "plan",
    title: "Plan against reality",
    items: [
      {
        term: "Coverage %",
        plain: "The share of intervals where the roster meets the commitment.",
        formula: "coverage % = intervals with heads ≥ commitment ÷ all intervals",
        steps: [
          "An interval counts as covered when the variance is no worse than −0.34 of an agent, which absorbs rounding.",
          "Coverage is not the same as service level: a day can be 100% covered and still miss SL if the forecast was wrong.",
        ],
        where: "KPI strip.",
      },
      {
        term: "Overstaff and understaff hours",
        plain: "The size of the mismatch, in hours rather than agents, so it can be compared with paid hours and cost.",
        formula: "overstaff hours = Σ max(0, heads − commitment) × interval hours",
        steps: [
          "The same sum on the negative side gives understaff hours.",
          "A day that is 365h over and 0h short is not free: that surplus is the price of a shift pattern that cannot follow the curve.",
        ],
        where: "KPI strip (overstaff / short).",
      },
      {
        term: "Forecast accuracy (MAPE)",
        plain: "How far the forecast was from what happened, as a percentage of the actual.",
        formula: "MAPE = average of |actual − forecast| ÷ actual",
        steps: [
          "Forecast from history reports the error of the fit on the days it was given.",
          "Staffing forecast accuracy and scheduling forecast accuracy are tracked separately in most operations, because a good volume forecast can still be scheduled badly.",
        ],
        where: "Forecast from history card.",
      },
      {
        term: "Seasonality and trend",
        plain: "Trend is the direction volume is moving; seasonality is the repeating shape, usually by weekday and by time of day.",
        formula: "projection = trend line at the date × weekday factor × intraday shape",
        steps: [
          "A straight line is fitted to the daily totals (least squares).",
          "Each weekday's factor is the average of actual over trend for that weekday.",
          "The intraday shape splits the day's total into intervals in the same proportions as the history.",
        ],
        where: "Forecast from history card.",
      },
      {
        term: "What-if",
        plain: "Re-running the same day with one assumption changed, so the difference in heads and hours is visible side by side.",
        formula: "what-if = plan(day, changed assumption) vs plan(day, base assumption)",
        steps: [
          "Change AHT, service-level target or volume, and the whole chain re-runs: load, requirement, commitment, shifts, hours.",
          "The comparison shows the delta in heads, shifts and paid hours, not just the new number.",
        ],
        where: "What-if card.",
      },
    ],
  },
  {
    id: "pipeline",
    title: "Hiring, classes and ramp",
    items: [
      {
        term: "Attrition",
        plain: "The share of the team that leaves in a year. It turns a headcount target into a hiring number.",
        formula: "monthly losses = headcount × annual attrition ÷ 12",
        steps: [
          "Each month: required FTE grows with demand, losses come off the current headcount, and hires close the difference.",
          "Hires = required − headcount + losses, never below zero.",
        ],
        where: "Hiring plan card.",
      },
      {
        term: "Training class",
        plain: "A group of new hires who start together, train together and become productive together.",
        formula: "classes needed = ceil(heads short at the peak ÷ class size)",
        steps: [
          "The class size is a choice (12 by default); the number of classes follows from the shortfall.",
          "A new class starts every two weeks by default, so hiring and training capacity are not swamped in one week.",
        ],
        where: "Hiring plan card, filling the gap.",
      },
      {
        term: "Ramp (time to productive)",
        plain: "A new hire produces nothing while in training, then part of a full load, then a full load.",
        formula: "productive heads = class size × ramp factor for the week since the class started",
        steps: [
          "This tool ramps 0% for two weeks of training, then 50%, 75% and 100% - fully productive in week 5.",
          "The class schedule shows, week by week, how much of the gap is closed, so the wait is visible rather than assumed away.",
        ],
        where: "Hiring plan card, week-by-week table.",
      },
      {
        term: "Overtime, pattern change or classes",
        plain: "Three ways to close a shortfall, and they are not interchangeable: overtime buys hours now, a pattern change moves the roster you have, classes add people for good.",
        formula: "overtime: gap hours × 1.5 cost · pattern: move starts and breaks · classes: ceil(gap ÷ class size)",
        steps: [
          "If the day is over overall but short in a few blocks, the roster is the wrong shape: change the pattern, do not hire.",
          "If the gap is small and local, overtime closes it this week at 1.5x and costs less than a class that overshoots.",
          "If the gap is spread across the day, only more people fix it, and that means classes with a ramp.",
          "The plan states which one it recommends and why the other two were rejected, with the numbers.",
        ],
        where: "Hiring plan card, filling the gap.",
      },
    ],
  },
  {
    id: "copc",
    title: "COPC standard terms",
    items: [
      {
        term: "The COPC standard",
        plain:
          "COPC Inc. publishes the CX Standard for customer operations and a WFM benchmarking series. Its workforce-management metric set is the common vocabulary operations teams are audited against.",
        formula: "source: COPC Inc., Global Benchmarking Series - Contact Center Workforce Management (2023), Metrics section",
        steps: [
          "The eight WFM metrics COPC tracks are: Service Level, Average Handle Time, Adherence, Frontline Occupancy, Agent Absenteeism, Agent Attrition, Staffing Forecast Accuracy, Scheduling Forecast Accuracy.",
          "Each is covered in this reference and, where the tool can compute it, in the plan itself.",
        ],
        source: { label: "COPC Inc. WFM benchmarking (2023), Metrics", url: "https://cx.copc.com/hubfs/COPC.com%20PDF%20and%20Docs/GBS%202023/5.%20Global%20Benchmarking%20Series%202023_Contact%20Center%20WFM.pdf" },
      },
      {
        term: "Service Level (COPC)",
        plain: "The share of contacts answered within a target time, per channel. Measured for human-assisted and self-service channels separately.",
        formula: "see Service level above",
        steps: ["The tool models it; your telephony platform measures it. Compare the two before trusting either."],
      },
      {
        term: "Average Handle Time (COPC)",
        plain: "Handle time per contact for the channel, including talk, hold and after-contact work.",
        formula: "see AHT above",
        steps: ["Forecast AHT as carefully as volume: a 10% AHT miss moves required heads by roughly the same 10%."],
      },
      {
        term: "Adherence (COPC)",
        plain: "Whether agents follow the schedule they were given. COPC's survey reports most operations measure it at interval level for real-time channels.",
        formula: "see Adherence above",
        steps: ["A plan with no adherence measurement is an intention, not a plan."],
      },
      {
        term: "Frontline Occupancy (COPC)",
        plain: "COPC defines it as the amount of time staff is productive compared to the time they are logged in.",
        formula: "occupancy = productive time ÷ logged-in time",
        steps: [
          "This is the same occupancy the queue maths uses, measured from system data rather than modelled.",
          "The plan caps modelled occupancy; your system measures the real one.",
        ],
      },
      {
        term: "Agent Absenteeism (COPC)",
        plain: "The share of scheduled time lost to absence.",
        formula: "absenteeism = absent hours ÷ scheduled hours",
        steps: ["This tool takes absence as an input percentage and carries it through the commitment."],
      },
      {
        term: "Agent Attrition (COPC)",
        plain: "The share of the team leaving over a period, usually annualised.",
        formula: "see Attrition above",
        steps: ["Given as an input, it drives the monthly hiring plan."],
      },
      {
        term: "Staffing and Scheduling Forecast Accuracy (COPC)",
        plain: "Two separate accuracy measures: how close the staffing requirement forecast was, and how close the schedule built from it was.",
        formula: "see Forecast accuracy above",
        steps: [
          "This tool reports the error of the volume forecast it builds.",
          "Scheduling accuracy depends on the shift pattern and on adherence, which is why the plan reports its own coverage rather than assuming it.",
        ],
      },
    ],
  },
];

function itemHtml(item) {
  return `<article class="ref-item">
    <h5>${item.term}</h5>
    <p class="ref-plain">${item.plain}</p>
    ${item.formula ? `<p class="ref-formula"><code>${item.formula}</code></p>` : ""}
    <ol class="ref-steps">${item.steps.map((s) => `<li>${s}</li>`).join("")}</ol>
    ${item.where ? `<p class="ref-where">Where you see it: ${item.where}</p>` : ""}
    ${
      item.source
        ? `<p class="ref-where">Source: <a href="${item.source.url}" target="_blank" rel="noopener">${item.source.label}</a></p>`
        : ""
    }
  </article>`;
}

// The adherence/ASA module ships its own corrected entries: it owns the
// definitions it measures, so the shelf takes them from there rather than
// keeping a second copy that can drift. `replace` swaps an entry in place,
// `add` inserts one below the entry named in `after`.
export function applyReferencePatch(groups, patch) {
  for (const { group, term, item } of patch.replace || []) {
    const g = groups.find((x) => x.id === group);
    if (!g) throw new Error(`reference patch: no group ${group}`);
    const at = g.items.findIndex((it) => it.term === term);
    if (at < 0) throw new Error(`reference patch: no term "${term}" in ${group}`);
    g.items[at] = item;
  }
  for (const { group, after, item } of patch.add || []) {
    const g = groups.find((x) => x.id === group);
    if (!g) throw new Error(`reference patch: no group ${group}`);
    const at = after ? g.items.findIndex((it) => it.term === after) : -1;
    if (at < 0) g.items.push(item);
    else g.items.splice(at + 1, 0, item);
  }
  return groups;
}

applyReferencePatch(REFERENCE_GROUPS, REFERENCE_PATCH);
// The utilization module owns its own entry, with the COPC source links, so it
// arrives as a whole group rather than as a patch.
REFERENCE_GROUPS.push(UTILIZATION_REFERENCE_GROUP);

export function referenceHtml() {
  return REFERENCE_GROUPS.map(
    (g) => `<section class="ref-group" id="ref-${g.id}">
      <h4>${g.title}</h4>
      <div class="ref-items">${g.items.map(itemHtml).join("")}</div>
    </section>`,
  ).join("");
}

// Filter by term and by the words in the definition, formulas and steps.
export function filterReference(query) {
  const q = String(query || "").trim().toLowerCase();
  const groups = [];
  let count = 0;
  for (const g of REFERENCE_GROUPS) {
    const items = g.items.filter((it) => {
      if (!q) return true;
      const hay = [it.term, it.plain, it.formula, ...(it.steps || []), it.where || ""].join(" ").toLowerCase();
      return hay.includes(q);
    });
    if (items.length) {
      groups.push({ ...g, items });
      count += items.length;
    }
  }
  return {
    count,
    html: groups.length
      ? groups
          .map(
            (g) => `<section class="ref-group" id="ref-${g.id}">
              <h4>${g.title}</h4>
              <div class="ref-items">${g.items.map(itemHtml).join("")}</div>
            </section>`,
          )
          .join("")
      : `<p class="hint dim">Nothing matches "${query}". Try a term like shrinkage, occupancy, Erlang, service level, commitment, ramp.</p>`,
  };
}
