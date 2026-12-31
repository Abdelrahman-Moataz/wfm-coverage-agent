// Cut the shelf into the files the page actually fetches.
//
// One kb.json was fine at 48 documents. At a hundred it is a megabyte-shaped file
// on a phone, so the shelf becomes a manifest plus one file per domain: a question
// fetches the domain it is about, and the Knowledge pane pulls the rest in the
// background. This script is the only thing that writes those files, and it
// refuses to run if a document would go missing or a shard would grow past the
// budget.
//
// Run: node scripts/shard-shelf.mjs [--check]

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const SRC = path.join(root, "kb", "kb.json");
const OUT = path.join(root, "kb");
const BUDGET_GZ = 40 * 1024;

// Which domain a document belongs to. New documents are added here, by id, and
// the script does the rest; an id with no home is an error rather than a silent
// default, because a document nobody can find is a document that never answers.
const DOMAINS = [
  {
    id: "foundations",
    title: "The discipline and its standards",
    keywords: ["workforce", "wfm", "metric", "definition", "copc", "standard", "contact centre", "contact center", "service level", "asa"],
    docs: ["copc-wfm", "contact-centre", "metrics-defs", "metrics-service", "metrics-delivery", "metrics-cost"],
  },
  {
    id: "forecasting",
    title: "Forecasting and accuracy",
    keywords: ["forecast", "forecasting", "accuracy", "bias", "season", "seasonality", "trend", "smoothing", "holt", "winters", "regression", "interval", "wape", "mape", "mae", "rmse", "reconcil", "intraday arrivals", "special day"],
    docs: ["forecasting", "accuracy", "fc-decomposition", "fc-smoothing", "fc-regression", "fc-intervals", "fc-hierarchy", "fc-intraday", "fc-review", "ops-seasonality"],
  },
  {
    id: "staffing",
    title: "Erlang, queueing and staffing",
    keywords: ["erlang", "queue", "queueing", "occupancy", "staffing", "headcount requirement", "service level", "asa", "abandon", "patience", "pooling", "skill", "square root", "variability"],
    docs: ["erlang", "erlang-detail", "queueing", "staffing-models", "square-root", "abandonment", "multiskill", "sl-cost"],
  },
  {
    id: "the-hour",
    title: "Shrinkage, adherence and the paid hour",
    keywords: ["shrinkage", "adherence", "conformance", "absence", "absenteeism", "occupancy", "utilization", "paid hour", "intraday", "reforecast"],
    docs: ["shrinkage", "shrinkage-arith", "absence", "adherence", "occupancy", "intraday", "reforecast"],
  },
  {
    id: "scheduling",
    title: "Shifts, rosters and the law",
    keywords: ["shift", "roster", "rostering", "schedule", "break", "fairness", "preference", "working time", "overtime", "fatigue", "night work"],
    docs: ["rostering", "shift-design", "breaks", "roster-opt", "fairness", "working-time-law", "wellbeing"],
  },
  {
    id: "capacity",
    title: "Capacity, hiring and money",
    keywords: ["capacity", "hiring", "recruit", "ramp", "training", "attrition", "turnover", "headcount", "fte", "budget", "cost per contact", "cost to serve", "site", "new site", "second site", "new centre", "new center", "centre", "center", "location", "network", "offshore"],
    docs: ["capacity", "hiring", "ramp", "attrition", "headcount", "budget", "ops-sites"],
  },
  {
    id: "operations",
    title: "Running the day",
    keywords: ["real time", "intraday", "escalation", "daily call", "variance", "root cause", "plan review", "reskill", "report", "reporting", "review", "governance", "escalation level"],
    docs: ["rt-day", "daily-call", "plan-review", "variance", "ops-escalation", "ops-governance", "ops-reporting"],
  },
  {
    id: "multichannel",
    title: "Multi-channel and the back office",
    keywords: ["chat", "web chat", "concurrency", "email", "backlog", "messaging", "social", "back office", "back-office", "work item", "deflection", "channel", "blend", "async", "response time", "containment"],
    docs: ["chat-concurrency", "chat-staffing-arith", "email-backlog", "deferred-channels", "back-office-measurement", "back-office-staffing", "channel-blending", "deflection"],
  },
  {
    id: "ops-management",
    title: "Operations management",
    keywords: ["operations", "strategy", "performance objectives", "process", "bottleneck", "lean", "waste", "six sigma", "control chart", "variation", "yield", "demand", "scheduling", "job shop", "inventory", "supply chain", "bullwhip", "customer contact", "waiting", "servqual", "service quality", "recovery", "governance", "operating rhythm", "tool", "software", "technology", "virtual hold", "callback"],
    docs: ["ops-strategy", "ops-process", "ops-lean", "ops-variation", "ops-capacity", "ops-scheduling", "ops-inventory", "ops-contact-model", "ops-wait-psychology", "ops-service-quality", "ops-quality-rhythm", "ops-tools"],
  },
  {
    id: "worked",
    title: "Worked arithmetic",
    keywords: ["worked example", "arithmetic", "calculate", "formula", "how do you work out"],
    docs: ["worked"],
  },
];

const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const kb = read(SRC);
const byId = new Map(kb.documents.map((d) => [d.id, d]));
const placed = new Set();
for (const dom of DOMAINS) for (const id of dom.docs) {
  if (placed.has(id)) throw new Error(`document ${id} is in two domains`);
  if (!byId.has(id)) throw new Error(`document ${id} is in no shelf file`);
  placed.add(id);
}
const missing = kb.documents.map((d) => d.id).filter((id) => !placed.has(id));
if (missing.length) throw new Error(`documents with no domain: ${missing.join(", ")}`);

const shards = [];
const write = !process.argv.includes("--check");
fs.mkdirSync(path.join(OUT, "parts"), { recursive: true });
for (const dom of DOMAINS) {
  const documents = dom.docs.map((id) => byId.get(id));
  const body = { id: dom.id, title: dom.title, built: kb.built, documents };
  const text = `${JSON.stringify(body)}\n`;
  const gz = zlib.gzipSync(Buffer.from(text), { level: 9 }).length;
  if (gz > BUDGET_GZ) throw new Error(`shard ${dom.id} is ${Math.round(gz / 1024)} KB gzipped, over the ${BUDGET_GZ / 1024} KB budget`);
  if (write) fs.writeFileSync(path.join(OUT, "parts", `${dom.id}.json`), text);
  shards.push({
    id: dom.id,
    title: dom.title,
    file: `parts/${dom.id}.json`,
    documents: documents.length,
    passages: documents.reduce((n, d) => n + d.chunks.length, 0),
    bytes: Buffer.byteLength(text),
    gz,
    keywords: dom.keywords,
  });
}

const manifest = {
  built: kb.built,
  documents: kb.documents.length,
  passages: kb.documents.reduce((n, d) => n + d.chunks.length, 0),
  glossary: kb.glossary || { terms: [], contrasts: [] },
  shards,
};
const manifestText = `${JSON.stringify(manifest, null, 1)}\n`;
if (write) fs.writeFileSync(path.join(OUT, "manifest.json"), manifestText);

const total = shards.reduce((n, s) => n + s.passages, 0);
if (total !== manifest.passages) throw new Error(`shards hold ${total} passages, the shelf has ${manifest.passages}`);
console.log(`${manifest.documents} documents, ${manifest.passages} passages, ${shards.length} shards`);
for (const s of shards) console.log(`  ${s.id.padEnd(12)} ${String(s.documents).padStart(3)} docs ${String(s.passages).padStart(4)} passages ${String(Math.round(s.gz / 1024)).padStart(3)} KB gz`);
const manifestGz = zlib.gzipSync(Buffer.from(manifestText), { level: 9 }).length;
console.log(`  manifest ${Math.round(manifestGz / 1024)} KB gz`);
// The number the budget is about: everything the page fetches, manifest included.
const shelfGz = shards.reduce((n, s) => n + s.gz, 0) + manifestGz;
console.log(`  total ${Math.round(shelfGz / 1024)} KB gz (shards + manifest)`);
