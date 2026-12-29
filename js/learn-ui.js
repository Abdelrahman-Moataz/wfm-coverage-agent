// The Learning card: export a training table, point at the Colab notebook, and
// run the model the notebook gives back. Self-contained on purpose - it reads
// the app state through the hook ui.js publishes and never touches its code.
// No network, no upload: the model is JSON and the maths runs here.

import { trainingRowsFromDays, syntheticTrainingRows, rowsToCsv, validateModel, scoreModel } from "./learn.js";

const COLAB =
  "https://colab.research.google.com/github/Abdelrahman-Moataz/wfm-coverage-agent/blob/main/colab/train_volume_model.ipynb";

const body = document.getElementById("learn-body");
const meta = document.getElementById("learn-meta");

let learnModel = null;
let learnModelName = "";

const escapeHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const pct = (id, fallback) => {
  const v = Number(document.getElementById(id)?.value);
  return Number.isFinite(v) ? v : fallback;
};

function appState() {
  try {
    return (window.__wfm && window.__wfm.state()) || { days: [] };
  } catch {
    return { days: [] };
  }
}

// The plan loaded in the page when there is one, the built-in sample otherwise.
function currentTrainingRows() {
  const days = appState().days || [];
  const rows = trainingRowsFromDays(days, { shrinkagePct: pct("shrink", 30), absencePct: pct("absence", 5) });
  if (rows.length) return { rows, source: "the plan loaded in this page", synthetic: false };
  return { rows: syntheticTrainingRows(), source: "the built-in sample (made-up numbers)", synthetic: true };
}

function chart(points) {
  if (points.length < 2) return "";
  const w = 640;
  const h = 190;
  const pad = 30;
  const max = Math.max(...points.flatMap((p) => [p.volume, p.predicted]), 1);
  const x = (i) => pad + (i * (w - pad * 2)) / Math.max(1, points.length - 1);
  const y = (v) => h - pad - (v / max) * (h - pad * 2);
  const path = (key) => points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p[key]).toFixed(1)}`).join(" ");
  const ticks = [0, Math.floor(points.length / 2), points.length - 1]
    .map(
      (i) =>
        `<text x="${x(i).toFixed(1)}" y="${h - 8}" font-size="11" text-anchor="middle" fill="#6b7280">${escapeHtml(points[i].interval_time || "")}</text>`,
    )
    .join("");
  return `<svg class="learn-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="actual against predicted volume per interval">
    <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#e5e7eb" />
    <line x1="${pad}" y1="${pad}" x2="${pad}" y2="${h - pad}" stroke="#e5e7eb" />
    <text x="${pad - 6}" y="${pad + 4}" font-size="11" text-anchor="end" fill="#6b7280">${Math.round(max)}</text>
    <path class="learn-actual" d="${path("volume")}" />
    <path class="learn-predicted" d="${path("predicted")}" />
    ${ticks}
  </svg>
  <div class="learn-legend"><span><i class="learn-swatch" style="background:#0f766e"></i>actual</span><span><i class="learn-swatch" style="background:#b45309"></i>predicted</span></div>`;
}

function resultHtml(rows, synthetic) {
  const trained = learnModel.metrics || {};
  const live = scoreModel(learnModel, rows);
  const kpi = (label, value) => `<div class="learn-kpi"><span>${label}</span><strong>${value}</strong></div>`;

  if (!live.n) {
    return `<p class="hint">The model is loaded, but these rows carry no date, so there is no day of week to predict from. Load a plan that has dates, or use the sample.</p>`;
  }

  const firstDate = live.points[0].date || "";
  const dayPoints = firstDate ? live.points.filter((p) => p.date === firstDate) : live.points.slice(0, 28);
  const table = dayPoints.slice(0, 14);

  return `
    <div class="learn-grid">
      ${kpi("WAPE on these rows", `${live.wape}%`)}
      ${kpi("MAE per interval", `${live.mae} calls`)}
      ${kpi("R squared", live.r2)}
      ${kpi("Bias", `${live.bias > 0 ? "+" : ""}${live.bias}`)}
    </div>
    <p class="hint">
      Model <strong>${escapeHtml(learnModelName)}</strong>, trained on ${
        trained.test_rows ? `${trained.test_rows} held-out intervals` : "an exported table"
      }${trained.wape != null ? ` at WAPE ${trained.wape}%` : ""}. The numbers above are scored here, on ${
        synthetic ? "the sample" : "the plan in this page"
      } (${live.n} intervals), so you see it on data Colab never touched.
    </p>
    ${chart(dayPoints)}
    <table class="fill-weeks">
      <thead><tr><th>Interval</th><th>Day</th><th class="num">Actual</th><th class="num">Predicted</th><th class="num">Error</th></tr></thead>
      <tbody>
        ${table
          .map((p) => {
            const err = p.predicted - Number(p.volume);
            return `<tr><td>${escapeHtml(p.interval_time || "")}</td><td>${escapeHtml(p.day_of_week || "")}</td><td class="num">${Math.round(Number(p.volume))}</td><td class="num">${p.predicted}</td><td class="num">${err > 0 ? "+" : ""}${Math.round(err * 10) / 10}</td></tr>`;
          })
          .join("")}
      </tbody>
    </table>
    <p class="hint dim">
      Showing ${table.length} of ${dayPoints.length} intervals${firstDate ? ` on ${escapeHtml(firstDate)}` : ""}.
      Heads are exported for reference but are not a model input: in a plan they come from the volume, so using them would leak the answer.
      <button class="btn btn-ghost btn-sm" type="button" id="learn-rescore">Score it again</button>
    </p>`;
}

function render() {
  if (!body) return;
  const { rows, source, synthetic } = currentTrainingRows();
  const days = new Set(rows.map((r) => r.date).filter(Boolean)).size;
  if (meta) meta.textContent = learnModel ? `model: ${learnModelName}` : "no server, nothing uploaded";
  body.innerHTML = `
    <div class="learn-steps">
      <div class="learn-step">
        <h4>1 - Export the training table</h4>
        <p class="hint">One row per interval: date, day of week, interval time, volume, AHT, heads, shrinkage, absence. Built from ${source}.</p>
        <button class="btn btn-ghost btn-sm" type="button" id="learn-export">Download training table (CSV)</button>
        <p class="hint dim" id="learn-count">${rows.length} intervals${days ? ` over ${days} days` : ""}</p>
      </div>
      <div class="learn-step">
        <h4>2 - Train it in Colab, free</h4>
        <p class="hint">Upload the CSV there, press Run all. It holds out the last 20% of days, prints WAPE and hands back <code>model.json</code>. No GPU, no server, a few seconds.</p>
        <a class="btn btn-ghost btn-sm" href="${COLAB}" target="_blank" rel="noopener">Open the Colab notebook</a>
      </div>
      <div class="learn-step">
        <h4>3 - Load the model back</h4>
        <p class="hint">Predictions then run in this tab, on the plan in this page. Nothing is sent anywhere.</p>
        <label class="btn btn-ghost btn-sm">Load model.json<input type="file" id="learn-model" accept=".json,application/json" hidden /></label>
        ${learnModel ? '<button class="btn btn-ghost btn-sm" type="button" id="learn-clear">Unload</button>' : ""}
      </div>
    </div>
    ${learnModel ? resultHtml(rows, synthetic) : ""}`;
}

body?.addEventListener("click", (e) => {
  const id = e.target?.id;
  if (id === "learn-export") {
    const { rows, synthetic } = currentTrainingRows();
    const blob = new Blob([rowsToCsv(rows)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = synthetic ? "training-table-sample.csv" : `training-table-${rows[0]?.date || "plan"}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }
  if (id === "learn-rescore") render();
  if (id === "learn-clear") {
    learnModel = null;
    learnModelName = "";
    render();
  }
});

body?.addEventListener("change", async (e) => {
  if (e.target?.id !== "learn-model") return;
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    learnModel = validateModel(JSON.parse(await file.text()));
    learnModelName = file.name;
    render();
  } catch (err) {
    learnModel = null;
    learnModelName = "";
    render();
    body.insertAdjacentHTML("afterbegin", `<p class="hint" role="alert">That file did not load: ${escapeHtml(err.message)}</p>`);
  }
});

// The count follows whatever plan the app loads, without touching ui.js.
setInterval(() => {
  const count = document.getElementById("learn-count");
  if (!count || !body || body.querySelector(".learn-grid")) return;
  const { rows } = currentTrainingRows();
  const days = new Set(rows.map((r) => r.date).filter(Boolean)).size;
  const text = `${rows.length} intervals${days ? ` over ${days} days` : ""}`;
  if (count.textContent !== text) count.textContent = text;
}, 2500);

render();

// For the console and for the tests: the same path the card takes.
window.__wfmLearn = {
  render,
  rows: () => currentTrainingRows(),
  loadModel: (json, name = "model.json") => {
    learnModel = validateModel(json);
    learnModelName = name;
    render();
    return learnModel.metrics;
  },
};
