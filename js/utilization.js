// Utilization, as COPC defines it, kept apart from occupancy.
//
//   utilization = (productive time + available time) ÷ paid hours onsite
//
// Productive time is handle time: talk, hold and after-call work. Available
// time is logged-in time with no contact to handle. Paid hours onsite is every
// paid hour the agent is at work: productive, available, plus the paid breaks,
// meetings, training and coaching that are paid but not on the phone.
//
// Occupancy answers a narrower question with a different denominator:
//
//   occupancy = handle time ÷ (handle time + available time)
//
// Occupancy only describes the hour an agent is logged in, so it never sees the
// paid time that is not on the phone at all. Utilization counts available time
// as used, so a plan with idle agents can sit at the utilization benchmark
// while occupancy shows the idle time. Neither number can be worked out from
// the other: one needs the paid-hours denominator, the other needs the
// handle-time to available-time split. Report them side by side and name which
// one is meant.
//
// The plan's 85% occupancy cap is a design choice about how hard to push the
// queue. COPC's 86% is a utilization benchmark, not an occupancy cap.
//
// Pure functions only: no DOM, no network.

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const round = (v, d = 2) => {
  const f = 10 ** d;
  return Math.round(v * f) / f;
};

const escapeHtml = (v) =>
  String(v).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

// COPC CSS Utilization benchmark, Exhibit 1.
export const COPC_UTILIZATION_BENCHMARK = 0.86;

// How many points below the benchmark still counts as close rather than short.
const NEAR_POINTS = 3;

const statusOf = (utilization) => {
  if (utilization == null) return { status: "unknown", cls: "" };
  const points = (utilization - COPC_UTILIZATION_BENCHMARK) * 100;
  if (points >= 0) return { status: "meets", cls: "good" };
  if (points >= -NEAR_POINTS) return { status: "near", cls: "warn" };
  return { status: "below", cls: "bad" };
};

// The metric itself. Give it the three time buckets in hours; it returns the
// ratio, the benchmark gap, and the occupancy the same buckets produce, so the
// two numbers are always read together.
export function copcUtilization({ productiveHours, availableHours, paidHoursOnsite } = {}) {
  const productive = Math.max(0, num(productiveHours));
  const available = Math.max(0, num(availableHours));
  const paid = Math.max(0, num(paidHoursOnsite));
  const onPhone = productive + available;
  const nonProductive = Math.max(0, paid - onPhone);
  const notes = [];

  const utilization = paid > 0 ? onPhone / paid : null;
  const occupancy = onPhone > 0 ? productive / onPhone : null;
  const { status, cls } = statusOf(utilization);

  if (paid <= 0) {
    notes.push("No paid hours onsite were given, so utilization has nothing to divide by.");
  }
  if (paid > 0 && onPhone > paid + 0.001) {
    notes.push(
      `On-phone hours (${round(onPhone, 1)}h) are above paid hours onsite (${round(paid, 1)}h). Paid hours onsite has to include every hour on the phone, so check the inputs.`,
    );
  }
  if (paid > 0 && onPhone <= 0) {
    notes.push("No productive or available time was given, so utilization reads zero.");
  }

  const gapPoints = utilization == null ? null : round((utilization - COPC_UTILIZATION_BENCHMARK) * 100, 1);

  return {
    productiveHours: round(productive, 2),
    availableHours: round(available, 2),
    onPhoneHours: round(onPhone, 2),
    nonProductiveHours: round(nonProductive, 2),
    paidHoursOnsite: round(paid, 2),
    nonProductiveSharePct: paid > 0 ? round((nonProductive / paid) * 100, 1) : null,
    utilization: utilization == null ? null : round(utilization, 4),
    utilizationPct: utilization == null ? null : round(utilization * 100, 1),
    benchmark: COPC_UTILIZATION_BENCHMARK,
    benchmarkPct: round(COPC_UTILIZATION_BENCHMARK * 100, 0),
    gapPoints,
    meetsBenchmark: utilization == null ? null : utilization >= COPC_UTILIZATION_BENCHMARK,
    status,
    cls,
    occupancy: occupancy == null ? null : round(occupancy, 4),
    occupancyPct: occupancy == null ? null : round(occupancy * 100, 1),
    spreadPoints: utilization == null || occupancy == null ? null : round((occupancy - utilization) * 100, 1),
    notes,
  };
}

// Utilization for a built plan, from the evaluation and plan the engine already
// produces.
//
//   paid hours onsite   the plan's scheduled paid hours
//   off the phone       the paid breaks placed in the shifts, plus the modelled
//                       meetings, training and coaching share
//   productive          the handle time the plan actually covers
//   available           logged-in time left over after that
//
// opts: { plan, params }. Measured data from a system goes straight into
// copcUtilization with its own three buckets.
export function planUtilization(evaluation, opts = {}) {
  const rows = Array.isArray(evaluation?.perInterval) ? evaluation.perInterval : [];
  let covered = 0;
  let shortIntervals = 0;

  for (const row of rows) {
    const hours = (num(row.endMin) - num(row.startMin)) / 60;
    if (!(hours > 0)) continue;
    const staffed = Math.max(0, num(row.staffed));
    const load = Math.max(0, num(row.load));
    if (load > staffed + 1e-9) shortIntervals++;
    covered += Math.min(staffed, load) * hours;
  }

  const paidHoursOnsite = num(evaluation?.metrics?.scheduledHours);

  const shifts = Array.isArray(opts.plan?.shifts) ? opts.plan.shifts : [];
  let paidBreakHours = 0;
  for (const shift of shifts) {
    for (const b of Array.isArray(shift?.breaks) ? shift.breaks : []) {
      if (b?.paid) paidBreakHours += num(b.durMin) / 60;
    }
  }

  // Meetings, training and coaching are modelled as a share of scheduled time
  // and never appear in the coverage vector, so they come out of the on-phone
  // hour here. Breaks are already counted from the shifts themselves.
  const parts = opts.params?.shrinkParts || {};
  const offPhoneSharePct = num(parts.meetings) + num(parts.training) + num(parts.coaching);
  const otherOffPhoneHours = (paidHoursOnsite * offPhoneSharePct) / 100;

  const loggedInHours = Math.max(0, paidHoursOnsite - paidBreakHours - otherOffPhoneHours);
  const productiveHours = Math.min(covered, loggedInHours);

  const model = copcUtilization({
    productiveHours,
    availableHours: loggedInHours - productiveHours,
    paidHoursOnsite,
  });

  model.source = "plan";
  model.intervals = rows.length;
  model.loggedInHours = round(loggedInHours, 2);
  model.paidBreakHours = round(paidBreakHours, 2);
  model.otherOffPhoneHours = round(otherOffPhoneHours, 2);
  model.offPhoneSharePct = round(offPhoneSharePct, 1);

  if (!shifts.length) {
    model.notes.push(
      "No shift records came with this plan, so paid break time could not be taken out of the on-phone hours and utilization reads high.",
    );
  }
  if (shortIntervals) {
    model.notes.push(
      `${shortIntervals} interval(s) are staffed below their load, so productive time stops at the heads on the phone and occupancy reads 100% there.`,
    );
  }
  if (model.occupancy != null && model.occupancy < model.utilization) {
    model.notes.push(
      "Available time counts in the numerator here but drags occupancy down, so a plan with idle agents can still meet the utilization benchmark. Read the two numbers together.",
    );
  }
  model.notes.push(
    "Planning figure: paid hours are the roster's scheduled paid hours, before absence. A measured figure divides by the paid hours actually on site.",
  );
  return model;
}

// The KPI the plan strip shows. Same shape the other cards use.
export function utilizationKpi(model) {
  const pct = model?.utilizationPct;
  return {
    label: "Utilization",
    value: pct == null ? "-" : `${pct.toFixed(1)}%`,
    sub: `COPC ${model?.benchmarkPct ?? 86}% benchmark`,
    cls: model?.cls || "",
  };
}

// One sentence for the chat and the report.
export function describeUtilization(model) {
  if (!model || model.utilizationPct == null) {
    return "Utilization needs paid hours onsite before it can be worked out.";
  }
  const pct = model.utilizationPct.toFixed(1);
  const gap = model.gapPoints;
  const where =
    model.status === "meets"
      ? `${gap === 0 ? "level with" : `${Math.abs(gap).toFixed(1)} points above`} COPC's ${model.benchmarkPct}% benchmark`
      : `${Math.abs(gap).toFixed(1)} points under COPC's ${model.benchmarkPct}% benchmark`;
  const occ =
    model.occupancyPct == null
      ? ""
      : ` Occupancy for the same time is ${model.occupancyPct.toFixed(1)}%, which divides by handle time plus available time, so the two are different numbers and are read side by side.`;
  return `Utilization is ${pct}%, ${where}.${occ}`;
}

// The card. Kept as HTML in the tool's own classes so it drops into the page.
export function utilizationCardHtml(model) {
  if (!model) return "";
  const pct = (v) => (v == null ? "-" : `${v.toFixed(1)}%`);
  const hours = (v) => (v == null ? "-" : `${v.toFixed(1)}h`);

  const kpis = [
    {
      label: "Utilization",
      value: pct(model.utilizationPct),
      sub:
        model.gapPoints == null
          ? "no paid hours yet"
          : `${model.gapPoints >= 0 ? "+" : ""}${model.gapPoints.toFixed(1)} pts vs COPC ${model.benchmarkPct}%`,
      cls: model.cls,
    },
    {
      label: "Occupancy",
      value: pct(model.occupancyPct),
      sub: "handle time ÷ (handle time + available)",
      cls: "",
    },
    {
      label: "Paid hours onsite",
      value: hours(model.paidHoursOnsite),
      sub: `${hours(model.nonProductiveHours)} not on the phone`,
      cls: "",
    },
  ];

  const buckets = [
    { name: "Productive time", hours: model.productiveHours, note: "handle time: talk, hold, after-call work" },
    { name: "Available time", hours: model.availableHours, note: "logged in with no contact to handle" },
    { name: "Not on the phone", hours: model.nonProductiveHours, note: "paid breaks, meetings, training, coaching" },
  ];

  return `<div class="card" id="utilization-card">
    <div class="card-head"><h2>Utilization</h2><span class="muted">COPC: (productive + available) ÷ paid hours onsite</span></div>
    <div class="kpis">
      ${kpis
        .map(
          (k) => `<div class="kpi ${k.cls || ""}"><div class="label">${escapeHtml(k.label)}</div>
        <div class="value">${escapeHtml(k.value)}</div><div class="sub">${escapeHtml(k.sub || "")}</div></div>`,
        )
        .join("")}
    </div>
    <table>
      <thead><tr><th>Time bucket</th><th class="num">Hours</th><th class="num">Share of paid</th><th>What it is</th></tr></thead>
      <tbody>
        ${buckets
          .map((b) => {
            const share =
              model.paidHoursOnsite > 0 && b.hours != null
                ? `${((b.hours / model.paidHoursOnsite) * 100).toFixed(1)}%`
                : "-";
            return `<tr><td>${escapeHtml(b.name)}</td><td class="num">${escapeHtml(hours(b.hours))}</td>
            <td class="num">${escapeHtml(share)}</td><td class="muted">${escapeHtml(b.note)}</td></tr>`;
          })
          .join("")}
        <tr class="total"><td>Paid hours onsite</td><td class="num">${escapeHtml(hours(model.paidHoursOnsite))}</td>
          <td class="num">100%</td><td></td></tr>
      </tbody>
    </table>
    <p class="hint dim">${escapeHtml(describeUtilization(model))}</p>
    ${model.notes?.length ? `<p class="hint dim">${escapeHtml(model.notes.join(" "))}</p>` : ""}
  </div>`;
}

// The reference shelf entry. The same item shape reference.js renders.
export const UTILIZATION_REFERENCE_GROUP = {
  id: "utilization",
  title: "Utilization (COPC)",
  items: [
    {
      term: "Utilization (COPC)",
      plain:
        "The share of paid time onsite an agent spends either handling contacts or waiting available for one. It is the efficiency measure COPC asks for, and it is not occupancy.",
      formula: "utilization = (productive time + available time) ÷ paid hours onsite",
      steps: [
        "Productive time is handle time: talk, hold and after-call work.",
        "Available time is logged-in time with no contact to handle.",
        "Paid hours onsite is every paid hour at work, so it also holds the paid breaks, meetings, training and coaching.",
        "Benchmark: 86%. Under it, paid time is going somewhere other than the phone.",
      ],
      where: "Utilization card, and the plan KPI strip.",
      source: {
        label: "COPC CX Standard for Customer Operations 7.0 v1.2, Exhibit 1 p.51 and Glossary p.91",
        url: "https://cx.copc.com/hubfs/PDF/COPC_2021_CX_Standard_for_Customer_Operations_Release_7.0.pdf",
      },
    },
    {
      term: "Utilization vs occupancy",
      plain:
        "The two numbers look alike and are not interchangeable. Occupancy divides by the time an agent is on the phone; utilization divides by the time they are paid for, and counts available time as used.",
      formula: "occupancy = handle time ÷ (handle time + available time)",
      steps: [
        "Occupancy never sees the paid hours that are not on the phone at all: breaks, meetings, training, coaching.",
        "Utilization counts available time as used, so a plan with idle agents can meet the benchmark while occupancy shows the idle time. A busy queue shows the opposite: occupancy above utilization.",
        "The plan's 85% occupancy cap is a design choice about how hard to push the queue, not a COPC figure.",
        "COPC's 86% is the utilization benchmark, so a plan at 85% occupancy still has no utilization figure until it is worked out on paid hours.",
      ],
      where: "Utilization card, under the two KPI values.",
      source: {
        label: "COPC CX Standard for Customer Operations 7.0 v1.2, Glossary p.83 (Occupancy) and p.91 (Utilization)",
        url: "https://cx.copc.com/hubfs/PDF/COPC_2021_CX_Standard_for_Customer_Operations_Release_7.0.pdf",
      },
    },
  ],
};
