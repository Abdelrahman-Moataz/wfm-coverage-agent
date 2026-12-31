import { PROVIDERS } from "./providers.js";
import { createThread, saveThread } from "./thread.js";
import { createState, runAgent, runTool, addDay, ROLES, ensureKnowledge } from "./agent.js";
import { sampleForecast, DEFAULT_PARAMS, fmtTime, normalizeForecast, intervalView, coverageGrid, combinedShrinkage, varianceGrid } from "./engine.js";
import { parseWorkbook } from "./files.js";
import { referenceHtml, filterReference } from "./reference.js";
import { buildFormulaWorkbook } from "./workbook.js";
import { rosterFromSheets } from "./roster.js";
import { utilizationCardHtml, utilizationKpi } from "./utilization.js";

const $ = (id) => document.getElementById(id);
const els = {
  provider: $("provider"),
  key: $("api-key"),
  model: $("model"),
  keyField: $("key-field"),
  keyState: $("key-state"),
  hint: $("provider-hint"),
  settings: $("settings"),
  settingsToggle: $("settings-toggle"),
  messages: $("messages"),
  message: $("message"),
  send: $("send"),
  file: $("file"),
  files: $("files"),
  chips: $("chips"),
  varianceCard: $("variance-card"),
  varianceGrid: $("variance-grid"),
  varianceLegend: $("variance-legend"),
  varianceFactor: $("variance-factor"),
  teamCard: $("team-card"),
  teamBody: $("team-body"),
  teamMeta: $("team-meta"),
  refSearch: $("ref-search"),
  refBody: $("reference-body"),
  refCount: $("ref-count"),
  trace: $("trace"),
  traceMeta: $("trace-meta"),
  empty: $("empty"),
  kpis: $("kpis"),
  chartCard: $("chart-card"),
  chart: $("chart"),
  capacityCard: $("capacity-card"),
  capacityTable: $("capacity-table"),
  capacityMeta: $("capacity-meta"),
  tableCard: $("table-card"),
  tableMeta: $("table-meta"),
  shiftTable: $("shift-table"),
  reportCard: $("report-card"),
  report: $("report"),
  knowledgeCard: $("knowledge-card"),
  knowledgeBody: $("knowledge-body"),
  knowledgeMeta: $("knowledge-meta"),
  intervalCard: $("interval-card"),
  intervalGrid: $("interval-grid"),
  intervalTable: $("interval-table"),
  intervalLegend: $("interval-legend"),
  download: $("download"),
  roleChip: $("role-chip"),
  whatIfCard: $("whatif-card"),
  whatIfBody: $("whatif-body"),
  whatIfMeta: $("whatif-meta"),
  forecastCard: $("forecast-card"),
  forecastBody: $("forecast-body"),
  forecastMeta: $("forecast-meta"),
  utilizationSlot: $("utilization-slot"),
  adherencePeriod: $("adherence-period"),
  adherenceCard: $("adherence-card"),
  adherenceBody: $("adherence-body"),
  adherenceMeta: $("adherence-meta"),
  hiringCard: $("hiring-card"),
  hiringBody: $("hiring-body"),
  hiringMeta: $("hiring-meta"),
  exportXlsx: $("export-xlsx"),
  exportPdf: $("export-pdf"),
  statusText: $("status-text"),
  clearThread: $("clear-thread"),
  empty: $("empty"),
  statusDot: $("status-dot"),
};

let state = createState({});
let history = [];
let keyNoteShown = false;
let controller = null;
let busy = false;

// -------------------------------------------------------------- providers

for (const [id, p] of Object.entries(PROVIDERS)) {
  const opt = document.createElement("option");
  opt.value = id;
  opt.textContent = p.label;
  els.provider.appendChild(opt);
}
els.provider.value = localStorage.getItem("wfm.provider") || "gemini";

// The key lives in this browser's localStorage and nowhere else. This line is
// the only place the page says what happens to it.
const KEY_LINE = "Stored in this browser only. It is sent to the model provider and nowhere else.";
const KEY_SAVED = "Saved on this device. It is sent to the model provider and nowhere else.";

function showKeyState() {
  const has = !!(els.key && els.key.value.trim());
  if (els.keyState) {
    els.keyState.textContent = has ? KEY_SAVED : KEY_LINE;
    els.keyState.classList.toggle("is-saved", has);
  }
  // The key prompt disappears entirely once the key is in: a saved key needs
  // no announcement, and the ask box stays for asking.
  const note = document.getElementById("key-note");
  if (note) note.hidden = has;
}

// The one line about the key, in the ask card beside the parameters it belongs
// with. With a key saved there is nothing to say, so it hides itself.
function openingNote() {
  const slot = document.getElementById("key-slot");
  if (!slot) return;
  const el = document.createElement("div");
  el.className = "key-note";
  el.id = "key-note";
  el.innerHTML = `<span class="key-note-text">No model key. Everything works without one; a key lets the agent write free-text answers in its own words.</span>
    <button class="btn btn-ghost btn-sm" type="button" id="add-key">Add a free key</button>
    <a class="key-link" href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a>`;
  slot.appendChild(el);
  const btn = el.querySelector("#add-key");
  if (btn) btn.addEventListener("click", openKeySettings);
  showKeyState();
}

function syncProvider() {
  const id = els.provider.value;
  const p = PROVIDERS[id];
  els.keyField.hidden = !p.needsKey;
  els.hint.textContent = p.hint;
  els.key.value = localStorage.getItem(`wfm.key.${id}`) || "";
  els.model.placeholder = p.defaultModel || "not used";
  els.model.value = localStorage.getItem(`wfm.model.${id}`) || "";
  localStorage.setItem("wfm.provider", id);
  showKeyState();
}
els.provider.addEventListener("change", syncProvider);
els.key.addEventListener("input", () => {
  localStorage.setItem(`wfm.key.${els.provider.value}`, els.key.value.trim());
  showKeyState();
});
els.model.addEventListener("input", () => localStorage.setItem(`wfm.model.${els.provider.value}`, els.model.value.trim()));
syncProvider();

// One step to the key: open Settings, put the cursor in the field.
export function openKeySettings() {
  els.settings.hidden = false;
  els.settingsToggle.setAttribute("aria-expanded", "true");
  if (els.provider.value !== "gemini" && PROVIDERS[els.provider.value].needsKey === false) {
    els.provider.value = "gemini";
    syncProvider();
  }
  els.key.focus();
  els.key.scrollIntoView({ block: "center" });
}

els.settingsToggle.addEventListener("click", () => {
  const open = els.settings.hidden;
  els.settings.hidden = !open;
  els.settingsToggle.setAttribute("aria-expanded", String(open));
});

function readParams() {
  const num = (id, fallback) => {
    const v = Number($(id).value);
    return Number.isFinite(v) ? v : fallback;
  };
  const lengths = [...document.querySelectorAll(".len:checked")].map((c) => Number(c.value));
  return {
    ...DEFAULT_PARAMS,
    targetSL: num("sl", 80) / 100,
    targetAnswerSec: num("answer", 20),
    maxOccupancy: num("occ", 85) / 100,
    shrinkParts: {
      breaks: num("p-breaks", 10),
      meetings: num("p-meetings", 5),
      training: num("p-training", 3),
      coaching: num("p-coaching", 2),
    },
    shrinkagePct: combinedShrinkage({
      breaks: num("p-breaks", 10),
      meetings: num("p-meetings", 5),
      training: num("p-training", 3),
      coaching: num("p-coaching", 2),
    }),
    absencePct: num("absence", 5),
    hourlyCost: num("cost", 0),
    startStepMin: num("step", 30),
    shiftLengths: lengths.length ? lengths : [8],
  };
}

// ------------------------------------------------------------------- chat

function syncRole() {
  const role = ROLES[state.role || "analyst"];
  els.roleChip.textContent = role.label;
  els.roleChip.dataset.role = state.role || "analyst";
}

function setStatus(text, kind = "") {
  els.statusText.textContent = text;
  els.statusDot.className = `dot ${kind}`;
}

function addMessage(role, text, { markdown = role !== "user" } = {}) {
  const el = document.createElement("div");
  el.className = `msg msg-${role}`;
  // Arabic answers read right to left; let the browser pick the direction per message.
  el.dir = "auto";
  if (markdown && role !== "note") el.innerHTML = renderMarkdown(text);
  else el.textContent = text;
  els.messages.appendChild(el);
  els.messages.scrollTop = els.messages.scrollHeight;
  return el;
}

// What the answer was read from: the document and section, linked, with the
// passage itself behind a click. Deterministic - it lists the passages the agent
// was given, not the citations the model claimed.
// The check that ran on the answer, in one line under it: how many passages it
// was traced to, how many figures were worked again, and anything that could not
// be confirmed. Small and always visible - it is the promise the answer rests on.
function addVerdict(line, ok) {
  if (!line) return null;
  const el = document.createElement("div");
  el.className = `msg msg-verdict ${ok ? "ok" : "warn"}`;
  el.dir = "auto";
  el.innerHTML = `<span class="verdict-mark" aria-hidden="true">${ok ? "&#10003;" : "!"}</span><span class="verdict-text">${escapeHtml(line)}</span>`;
  els.messages.appendChild(el);
  els.messages.scrollTop = els.messages.scrollHeight;
  return el;
}

function addSources(passages) {
  if (!passages || !passages.length) return null;
  const el = document.createElement("div");
  el.className = "msg msg-sources";
  const items = passages
    .slice(0, 4)
    .map(
      (p) => `<li><a href="${escapeHtml(p.url)}" target="_blank" rel="noopener">${escapeHtml(p.title)}</a><span class="src-section"> · ${escapeHtml(p.section)}</span><details><summary>read the passage</summary><p>${escapeHtml(p.text)}</p></details></li>`,
    )
    .join("");
  el.innerHTML = `<p class="src-head">Answered from the knowledge base</p><ul class="src-list">${items}</ul>`;
  els.messages.appendChild(el);
  els.messages.scrollTop = els.messages.scrollHeight;
  return el;
}

// The other kind of answer: figures computed on this page from the file he
// loaded. It is not a document, so it is not shown like one - the file is named
// and the figures the answer rests on are listed.
function addDataSources(used) {
  if (!used || !used.figures || !used.figures.length) return null;
  const el = document.createElement("div");
  el.className = "msg msg-data-src";
  const where = `${escapeHtml(used.file)}${used.sheet ? ` · ${escapeHtml(used.sheet)}` : ""}`;
  const items = used.figures
    .slice(0, 6)
    .map((f) => `<li><span class="data-label">${escapeHtml(f.label)}</span> <strong>${escapeHtml(f.value)}</strong></li>`)
    .join("");
  el.innerHTML =
    `<p class="src-head">Answered from your file</p>` +
    `<p class="data-where">${where}${used.sample ? " · the made-up sample day" : ""}</p>` +
    `<ul class="src-list">${items}</ul>` +
    `<p class="data-note">Computed here from the sheet's own numbers, not from the knowledge base.</p>`;
  els.messages.appendChild(el);
  els.messages.scrollTop = els.messages.scrollHeight;
  return el;
}

function renderFiles() {
  els.files.innerHTML = "";
  state.files.forEach((f, i) => {
    const chip = document.createElement("span");
    chip.className = "file-chip";
    chip.innerHTML = `<span>${escapeHtml(f.filename)}</span><em>${f.sheets.length} sheet${f.sheets.length === 1 ? "" : "s"} · ${f.sheets.reduce((s, x) => s + x.rowCount, 0)} rows</em>`;
    const x = document.createElement("button");
    x.type = "button";
    x.textContent = "×";
    x.title = "remove";
    x.addEventListener("click", () => {
      state.files.splice(i, 1);
      renderFiles();
    });
    chip.appendChild(x);
    els.files.appendChild(chip);
  });
}

els.file.addEventListener("change", async (e) => {
  const files = [...(e.target.files || [])];
  for (const file of files) {
    try {
      const buf = await file.arrayBuffer();
      const parsed = parseWorkbook(buf, file.name);
      state.files.push(parsed);
      renderFiles();
      // A workforce workbook (register, shift input, restrictions) is read as a team file.
      try {
        const team = rosterFromSheets(parsed.sheets);
        if (team.shape.readable.length) {
          state.team = team;
          state.role = "operations";
          if (typeof syncRole === "function") syncRole();
          renderTeam(team);
        }
      } catch (err) {
        addMessage("note", `The team sheets could not be read: ${err.message}`);
      }
      addMessage(
        "note",
        `Attached ${file.name}: ${parsed.sheets
          .map((s) => `${s.name} (${s.rowCount} rows, ${s.headers.length} columns)`)
          .join("; ")}.`,
      );
    } catch (err) {
      addMessage("note", `Could not read ${file.name}: ${err.message}`);
    }
  }
  e.target.value = "";
});

function pushHistory(role, content) {
  history.push({ role, content });
  if (history.length > 20) history = history.slice(-20);
}

async function send(text) {
  if (busy) return;
  const message = String(text ?? els.message.value).trim();
  if (!message) return;
  els.message.value = "";
  addMessage("user", message, { markdown: false });

  let provider = els.provider.value;
  const key = els.key.value.trim();
  const model = els.model.value.trim();
  if (PROVIDERS[provider].needsKey && !key) {
    const label = PROVIDERS[provider].label;
    provider = "local";
    // Said once a page, not on every turn: the ask card already carries the
    // line about the key, and a repeat under every answer is just noise.
    if (!keyNoteShown) {
      keyNoteShown = true;
      addMessage(
        "note",
        `Rule-based planner: I answer the commands I know, in English or Arabic ("adherence for the week"), and every question the ` +
          `knowledge base covers ("what is shrinkage?"). Add a free ${label} key in Settings (Gemini: aistudio.google.com/apikey, ` +
          `Groq: console.groq.com/keys) and I will write the answer out in my own words.`,
      );
    }
  }

  busy = true;
  els.send.disabled = true;
  setStatus("Working", "live");
  els.trace.innerHTML = "";
  els.traceMeta.textContent = "";
  controller = new AbortController();

  const before = history.slice();
  pushHistory("user", message);
  const params = readParams();
  state.params = { ...state.params, ...params };

  // The shelf loads once, on the first question. If it cannot load, the run still
  // happens: the agent says it has no sources rather than pretending it has them.
  await ensureKnowledge(state);

  const started = Date.now();
  try {
    const res = await runAgent(state, {
      provider,
      key,
      model,
      history: before,
      userMessage: message,
      signal: controller.signal,
      onStep: (step) => {
        renderStep(step);
        syncRole();
        if (step.type === "tool") setStatus(`Step ${step.index} · ${step.tool}`, "live");
        renderWorkspace(state);
      },
    });
    addMessage("agent", res.reply || "(no reply)");
    if (state.dataUsed) addDataSources(state.dataUsed);
    addSources(state.kbUsed);
    if (state.kbVerdictLine) addVerdict(state.kbVerdictLine, Boolean(state.kbVerdict && state.kbVerdict.ok));
    pushHistory("assistant", res.reply || "");
    setStatus(`Done in ${((Date.now() - started) / 1000).toFixed(1)}s · ${els.trace.querySelectorAll(".step").length} steps`, "done");
  } catch (err) {
    if (String(err.message) === "stopped") {
      setStatus("Stopped", "");
      addMessage("note", "Stopped.");
    } else {
      setStatus("Failed", "err");
      addMessage("note", `Run failed: ${err.message}`);
    }
  } finally {
    busy = false;
    els.send.disabled = false;
    controller = null;
    renderWorkspace(state);
  }
}

els.send.addEventListener("click", () => send());

// Clearing the thread clears the conversation, not his work: the file, the plan
// and the settings stay, so he can start a new line of questioning without
// reloading and re-attaching everything.
els.clearThread?.addEventListener("click", () => {
  state.thread = createThread();
  saveThread(state.thread);
  state.kb = null;
  state.kbUsed = [];
  state.kbVerdict = null;
  state.kbVerdictLine = null;
  els.messages.innerHTML = "";
  document.querySelectorAll(".msg-sources, .msg-data, .msg-verdict").forEach((el) => el.remove());
  if (els.empty) els.empty.hidden = false;
  setStatus("Ready");
});
els.message.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    send();
  }
});

els.chips.addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  if (chip.id === "sample-chip") {
    state.days = [];
    state.selectedDay = 0;
    addDay(state, normalizeForecast(sampleForecast(30)));
    state.forecastSource = { file: "Sample day", sheet: "support line", sample: true };
    state.capacity = null;
    addMessage("note", "Sample day loaded: a support line, 08:00-22:00, 30-minute intervals, 28 intervals.");
    send("Build the coverage plan for this day.");
    return;
  }
  if (chip.id === "evening-chip") {
    // Off by default: the 6-hour evening pattern is his call, not ours.
    const on = !state.params.eveningPatterns;
    state.params.eveningPatterns = on;
    state.shiftPatterns = { ...(state.shiftPatterns || {}), eveningPatterns: on, shiftLengths: state.params.shiftLengths, source: "user" };
    chip.textContent = `Evening patterns: ${on ? "on" : "off"}`;
    addMessage("note", on ? "Evening patterns on: a 6-hour 16:00-22:00 shift is now allowed to cover the tail." : "Evening patterns off: back to 8/9/10/11-hour shifts only.");
    if (state.forecast) {
      try {
        window.__wfm.runTool("build_shifts", {});
        window.__wfm.runTool("evaluate_plan", {});
        window.__wfm.runTool("write_report", {});
      } catch (err) {
        addMessage("note", `Rebuild failed: ${err.message}`);
      }
    }
    return;
  }
  if (chip.dataset.scroll) {
    document.getElementById(chip.dataset.scroll)?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  if (chip.dataset.tool) {
    const tool = chip.dataset.tool;
    const args = chip.dataset.args ? JSON.parse(chip.dataset.args) : {};
    try {
      // A chip is a local command: it runs the tool itself and never goes
      // through the model, whether or not a key is set.
      const summary = window.__wfm.runTool(tool, args);
      // The simple week is one line: the headline and nothing else.
      if (tool === "adherence" && summary.headline) {
        addMessage("agent", summary.headline);
        pushHistory("assistant", summary.headline);
      } else {
        addMessage("note", toolLine(tool, args, summary));
      }
      syncRole();
    } catch (err) {
      addMessage("note", `${tool} needs a plan first: ${err.message}`);
    }
    return;
  }
  send(chip.dataset.prompt);
});

// ---------------------------------------------------------------- trace

function renderStep(step) {
  if (els.trace.querySelector(".hint")) els.trace.innerHTML = "";
  const card = document.createElement("div");
  if (step.type === "tool") {
    card.className = "step";
    const args = step.args && Object.keys(step.args).length ? JSON.stringify(step.args) : "";
    card.innerHTML = `
      <div class="step-head">
        <span class="step-n">${step.index}</span>
        <span class="step-tool">${escapeHtml(step.tool)}</span>
      </div>
      ${step.thought ? `<p class="step-thought">${escapeHtml(step.thought)}</p>` : ""}
      ${args ? `<div class="step-args">${escapeHtml(args)}</div>` : ""}
      <details><summary>result</summary><pre>${escapeHtml(JSON.stringify(step.summary, null, 1))}</pre></details>`;
  } else {
    card.className = `step ${step.type}`;
    card.innerHTML = `
      <div class="step-head"><span class="step-n">${step.type === "answer" ? "✓" : "!"}</span><span class="step-tool">${escapeHtml(step.type)}</span></div>
      <div class="step-answer" dir="auto">${renderMarkdown(step.message || "")}</div>`;
  }
  els.trace.appendChild(card);
  els.trace.scrollTop = els.trace.scrollHeight;
  els.traceMeta.textContent = `${els.trace.querySelectorAll(".step").length} steps`;
}

// ------------------------------------------------------------- workspace

function syncActiveForUi() {
  const day = state.days[state.selectedDay] || state.days[0];
  if (!day) return;
  state.forecast = day.forecast;
  state.requirements = day.requirements;
  state.staffing = day.staffing;
  state.plan = day.plan;
  state.evaluation = day.evaluation;
}

function renderWorkspace(s) {
  const hasSchedule = !!s.evaluation && !!s.days && s.days.length > 0;
  const hasCapacity = !!s.capacity;
  renderKnowledge(s);

  // An adherence result is something to show even with no plan: the Simple week
  // chip answers from the sample, and the card must appear with it.
  if (!hasSchedule && !hasCapacity && !s.adherence) {
    // The knowledge card is something to show on its own: an answer from the
    // shelf should not sit above "nothing to show yet".
    els.empty.hidden = !!(s.kb && s.kb.passages && s.kb.passages.length);
    els.kpis.hidden = true;
    els.chartCard.hidden = true;
    els.tableCard.hidden = true;
    els.capacityCard.hidden = true;
    els.reportCard.hidden = !s.report;
    if (s.report) els.report.innerHTML = renderMarkdown(s.report);
    return;
  }
  els.empty.hidden = true;

  if (hasSchedule) renderSchedule(s);
  if (hasCapacity) renderCapacity(s);

  renderWhatIf(s);
  renderForecastProjection(s);
  renderUtilization(s);
  renderAdherence(s);
  renderHiring(s);

  els.reportCard.hidden = !s.report;
  if (s.report) els.report.innerHTML = renderMarkdown(s.report);
}

// The passages behind the current answer, in the workspace beside it: the whole
// passage, not an excerpt, with the document and the link it came from.
function renderKnowledge(s) {
  if (!els.knowledgeCard) return;
  const passages = s.kb && s.kb.passages ? s.kb.passages : [];
  els.knowledgeCard.hidden = !passages.length;
  if (!passages.length) {
    els.knowledgeBody.innerHTML = "";
    return;
  }
  els.knowledgeMeta.textContent = `${passages.length} passage${passages.length === 1 ? "" : "s"} · ${Math.round((s.kb.match || 0) * 100)}% of the question covered`;
  els.knowledgeBody.innerHTML = passages
    .map(
      (p) => `<article class="kb-hit">
        <h4>${escapeHtml(p.section)}</h4>
        <p class="kb-from">${escapeHtml(p.title)}${p.url ? ` · <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener">source</a>` : ""}</p>
        <p>${escapeHtml(p.text)}</p>
      </article>`,
    )
    .join("");
}

function renderWhatIf(s) {
  const w = s.whatIf;
  els.whatIfCard.hidden = !w;
  if (!w) return;
  const c = w.changes;
  const changeBits = [];
  if (c.ahtChangePct) changeBits.push(`AHT ${c.ahtChangePct > 0 ? "+" : ""}${c.ahtChangePct}%`);
  changeBits.push(`SL ${(c.targetSL * 100).toFixed(0)}% in ${c.targetAnswerSec}s`);
  changeBits.push(`occupancy cap ${(c.maxOccupancy * 100).toFixed(0)}%`);
  els.whatIfMeta.textContent = changeBits.join(" · ");
  const row = (label, base, scen, delta, unit) =>
    `<tr><td>${label}</td><td class="num">${base}${unit}</td><td class="num">${scen}${unit}</td>
     <td class="num ${delta > 0 ? "var-under" : delta < 0 ? "var-over" : ""}">${delta > 0 ? "+" : ""}${delta}${unit}</td></tr>`;
  els.whatIfBody.innerHTML = `
    <table>
      <thead><tr><th></th><th class="num">Now</th><th class="num">Scenario</th><th class="num">Change</th></tr></thead>
      <tbody>
        ${row("Peak on-phone requirement", w.base.peakRequired, w.scenario.peakRequired, w.delta.peakRequired, "")}
        ${row("On-phone hours", w.base.requiredHours, w.scenario.requiredHours, w.delta.requiredHours, "h")}
        ${row("Committed roster hours", w.base.commitmentHours, w.scenario.commitmentHours, w.delta.commitmentHours, "h")}
      </tbody>
    </table>
    <p class="hint dim">${w.deltaPct.peakRequired != null ? `Peak ${w.deltaPct.peakRequired > 0 ? "up" : "down"} ${Math.abs(w.deltaPct.peakRequired)}%` : ""}${
      w.deltaPct.requiredHours != null ? ` · hours ${w.deltaPct.requiredHours > 0 ? "up" : "down"} ${Math.abs(w.deltaPct.requiredHours)}%` : ""
    }</p>`;
}

function renderForecastProjection(s) {
  const f = s.forecastProjection;
  els.forecastCard.hidden = !f;
  if (!f) return;
  els.forecastMeta.textContent = `${f.historyDays} days of history · trend ${f.trend} (${f.slopePerDay}/day)${f.loadedDays ? ` · ${f.loadedDays} projected days loaded` : ""}`;
  // Forecast accuracy, the COPC way: difference as a share of the forecast, no
  // verdict unless he supplies a target. Unavailable is said plainly, never 0%.
  const acc = f.accuracy;
  const accBlock = acc
    ? `<div class="accuracy">
        <h4 class="fill-head">Forecast accuracy</h4>
        <ul class="accuracy-lines">${(f.accuracyLines || []).map((line) => `<li>${line}</li>`).join("")}</ul>
        <p class="hint dim">Measured by backtest: the model is fitted on the history minus the last ${acc.days?.length || 0} day(s), then scored against what actually happened. Tolerance ${acc.tolerancePct}% of the forecast. No target is set here - that is the operation's call.</p>
      </div>`
    : f.accuracyNote
      ? `<p class="hint dim">Forecast accuracy: unavailable - ${f.accuracyNote}.</p>`
      : "";
  els.forecastBody.innerHTML = `
    <table>
      <thead><tr><th>Day</th><th class="num">Trend volume</th><th class="num">Weekday factor</th><th class="num">Forecast volume</th></tr></thead>
      <tbody>
        ${f.projection
          .map((p) => `<tr><td>${p.date} <span class="muted">${p.weekday}</span></td><td class="num">${p.trend}</td>
            <td class="num">${p.factor}</td><td class="num"><strong>${p.volume}</strong></td></tr>`)
          .join("")}
      </tbody>
    </table>
    <p class="hint dim">Trend fitted by least squares on daily volume; the weekday factor is the average of actual over trend for that weekday.${f.loadedIntervals ? ` Intraday shape from ${f.loadedIntervals} intervals.` : ""}</p>
    ${accBlock}`;
}

// Utilization and occupancy, side by side, from the same buckets. The card comes
// from the module that owns the definition, so the two numbers cannot drift.
function renderUtilization(s) {
  if (!els.utilizationSlot) return;
  els.utilizationSlot.innerHTML = s.utilization ? utilizationCardHtml(s.utilization) : "";
}

// Adherence at interval level, and ASA. The two numbers never print without
// their definition: adherence is minutes in the scheduled activity over minutes
// scheduled, and ASA is the wait across every contact offered. An interval with
// nothing scheduled is empty, not 0% and not 100%, and a sample day says so.
function renderAdherence(s) {
  const a = s.adherence;
  els.adherenceCard.hidden = !a;
  if (!a) return;
  const sum = a.summary || {};
  const period = a.period || "day";
  if (els.adherencePeriod) {
    for (const btn of els.adherencePeriod.querySelectorAll("[data-adh-period]")) {
      btn.classList.toggle("is-on", btn.dataset.adhPeriod === period);
    }
  }
  const spanLabel = { day: "sample day", week: "sample week", month: "sample month" }[period] || "sample day";
  const target = sum.target ?? (a.periodResult && a.periodResult.target);
  els.adherenceMeta.textContent = a.measured
    ? `${a.source ? `${a.source.filename} · ${a.source.sheet}` : "measured"} · ${period} · target ${target}%`
    : `${spanLabel} - nothing recorded has been measured yet · target ${target}%`;

  const mins = (v) => (v == null ? "-" : `${Math.round(v)}m`);
  // One decimal everywhere, so 86 reads as 86.0% beside 96.9%.
  const pctCell = (v) => (v == null ? '<span class="muted">-</span>' : `${Number(v).toFixed(1)}%`);
  // Below target reads red, at or above reads green: var-under is the red class
  // the variance grid uses for a short interval.
  const cls = (v, target) => (v == null ? "" : v < target ? "var-under" : "var-over");
  // Long headers on a wide screen, short ones on a phone, so seven columns fit
  // without clipping or a sideways scroll.
  const th = (full, short) => `<th class="num"><span class="th-full">${full}</span><span class="th-short">${short}</span></th>`;

  const intervalRows = (a.intervals || [])
    .map(
      (r) => `<tr>
        <td>${r.time}</td>
        <td class="num">${mins(r.scheduledMinutes)}</td>
        <td class="num">${mins(r.adherentMinutes)}</td>
        <td class="num ${cls(r.adherencePct, sum.target)}">${pctCell(r.adherencePct)}</td>
        <td class="num">${mins(r.absentMinutes)}</td>
        <td class="num">${mins(r.wrongActivityMinutes)}</td>
      </tr>`,
    )
    .join("");

  const agentRows = (a.agents || [])
    .map(
      (r) => `<tr>
        <td>${r.agent}</td>
        <td class="num">${mins(r.scheduledMinutes)}</td>
        <td class="num ${cls(r.adherencePct, sum.target)}">${pctCell(r.adherencePct)}</td>
        <td class="num">${mins(r.absentMinutes)}</td>
        <td class="num">${mins(r.wrongActivityMinutes)}</td>
        <td class="num">${mins(r.extraMinutes)}</td>
      </tr>`,
    )
    .join("");

  const asa = a.asa;
  const asaBlock = asa
    ? `<h4 class="fill-head">ASA</h4>
       <table>
         <thead><tr><th>Interval</th><th class="num">Load (erlangs)</th><th class="num">Agents on the phone</th><th class="num">ASA, all contacts offered</th><th class="num">Among the contacts that wait</th><th class="num">Occupancy</th></tr></thead>
         <tbody><tr>
           <td>${asa.at}</td>
           <td class="num">${asa.load}</td>
           <td class="num">${asa.agents}</td>
           <td class="num"><strong>${asa.asaAllContacts}s</strong></td>
           <td class="num">${asa.asaAmongWaiters}s</td>
           <td class="num">${Math.round(asa.occupancy * 1000) / 10}%</td>
         </tr></tbody>
       </table>
       <p class="hint dim">${a.asaSentence} Modelled with Erlang C at the peak interval's on-phone requirement, so it is the wait of a queue where nobody abandons. The two ASA figures differ by the share of contacts that have to wait, which is why the among-waiters number is never the headline.</p>`
    : `<p class="hint dim">ASA: build a plan first - it is modelled from the peak interval's load and agents.</p>`;

  // The period view: one row per day and a totals row, with the period figure
  // summed by minutes. The day view keeps its interval and agent tables.
  const pr = a.periodResult;
  const periodBlock = pr
    ? `<p class="period-headline">${a.headline || ""}</p>
    <table>
      <thead><tr><th>Day</th>${th("Scheduled", "Sched")}${th("In adherence", "In adh")}${th("Adherence", "Adh")}${th("Absent", "Absent")}${th("Wrong activity", "Wrong")}${th("Extra time", "Extra")}</tr></thead>
      <tbody>
        ${pr.days
          .map(
            (d) => `<tr>
          <td>${d.label}</td>
          <td class="num">${d.measured ? mins(d.scheduledMinutes) : '<span class="muted">-</span>'}</td>
          <td class="num">${d.measured ? mins(d.adherentMinutes) : '<span class="muted">-</span>'}</td>
          <td class="num ${cls(d.adherencePct, pr.target)}">${pctCell(d.adherencePct)}</td>
          <td class="num">${d.measured ? mins(d.absentMinutes) : '<span class="muted">-</span>'}</td>
          <td class="num">${d.measured ? mins(d.wrongActivityMinutes) : '<span class="muted">-</span>'}</td>
          <td class="num">${d.measured ? mins(d.extraMinutes) : '<span class="muted">-</span>'}</td>
        </tr>`,
          )
          .join("")}
        <tr class="total">
          <td><strong>${pr.totals.days} days, ${pr.totals.measuredDays} measured</strong></td>
          <td class="num"><strong>${mins(pr.totals.scheduledMinutes)}</strong></td>
          <td class="num"><strong>${mins(pr.totals.adherentMinutes)}</strong></td>
          <td class="num ${cls(pr.totals.adherencePct, pr.target)}"><strong>${pctCell(pr.totals.adherencePct)}</strong></td>
          <td class="num"><strong>${mins(pr.totals.absentMinutes)}</strong></td>
          <td class="num"><strong>${mins(pr.totals.wrongActivityMinutes)}</strong></td>
          <td class="num"><strong>${mins(pr.totals.extraMinutes)}</strong></td>
        </tr>
      </tbody>
    </table>
    <p class="hint dim">${a.sentence}</p>
    <p class="hint dim">${pr.totals.daysBelowTarget} of ${pr.totals.measuredDays} measured days fell below the ${pr.target}% target${pr.totals.worstDay ? `, worst ${pr.totals.worstDay}` : ""}. The period figure is minutes in adherence over minutes scheduled, summed across the days: an average of the daily percentages would read ${pr.totals.meanOfDailyPct}% and would let a two-hour day weigh as much as a nine-hour one. A day with nothing scheduled shows "-" and is left out of the average, not counted as 0% or 100%.</p>`
    : "";

  const dayBlock = pr
    ? ""
    : `<table>
      <thead><tr><th></th>${th("Scheduled", "Sched")}${th("In adherence", "In adh")}${th("Adherence", "Adh")}${th("Absent", "Absent")}${th("Wrong activity", "Wrong")}</tr></thead>
      <tbody>
        <tr><td><strong>Day, ${sum.agents} agents</strong></td><td class="num">${mins(sum.scheduledMinutes)}</td>
          <td class="num">${mins(sum.adherentMinutes)}</td>
          <td class="num ${cls(sum.adherencePct, sum.target)}"><strong>${pctCell(sum.adherencePct)}</strong></td>
          <td class="num">${mins(sum.absentMinutes)}</td><td class="num">${mins(sum.wrongActivityMinutes)}</td></tr>
      </tbody>
    </table>
    <p class="hint dim">${a.sentence} Work outside the schedule is reported apart and never counted in the numerator, so a day cannot look adherent because of overtime.</p>
    <h4 class="fill-head">By interval</h4>
    <table>
      <thead><tr><th>Interval</th>${th("Scheduled", "Sched")}${th("In adherence", "In adh")}${th("Adherence", "Adh")}${th("Absent", "Absent")}${th("Wrong activity", "Wrong")}</tr></thead>
      <tbody>${intervalRows}</tbody>
    </table>
    <h4 class="fill-head">By agent</h4>
    <table>
      <thead><tr><th>Agent</th>${th("Scheduled", "Sched")}${th("Adherence", "Adh")}${th("Absent", "Absent")}${th("Wrong activity", "Wrong")}${th("Extra time", "Extra")}</tr></thead>
      <tbody>${agentRows}</tbody>
    </table>
    <p class="hint dim">${(a.exceptions || []).length ? `${a.exceptions.length} data exception(s): ${a.exceptions.slice(0, 4).map((e) => `${e.kind} ${e.agent} at ${e.time}`).join("; ")}.` : "No overlapping rows: every agent's minutes fit inside their interval."}</p>`;

  // ASA is one interval's modelled figure, so it belongs to the day view only:
  // under a period table it would read as a period number, which it is not.
  const asaHere = period === "day" ? asaBlock : "";
  els.adherenceBody.innerHTML = `${dayBlock}${periodBlock}${a.note ? `<p class="hint dim">${a.note}.</p>` : ""}${asaHere}`;
}

// A team lead's workbook: what was read, and who is on the roster. Generic labels
// only - no sheet names, no employer or site names, nothing from his file beyond
// the people on it.
function renderTeam(team) {
  if (!els.teamCard) return;
  const s = team.summary;
  const shape = team.shape;
  els.teamCard.hidden = false;
  els.teamMeta.textContent = `team file · ${s.agents} agents · ${s.shiftRowsWithStart} shifts with a start time`;
  const row = (k, v) => `<tr><td>${k}</td><td>${v}</td></tr>`;
  const agents = (team.master?.agents || []).slice(0, 25);
  const shiftById = new Map((team.shifts?.shifts || []).map((x) => [x.id, x]));
  els.teamBody.innerHTML = `
    <table class="fill-options">
      <thead><tr><th>Sheet</th><th>What it is</th><th>Rows</th></tr></thead>
      <tbody>
        ${shape.readableLabels
          .map((r) => `<tr><td><strong>${r.label}</strong></td><td>${r.label}</td><td class="num">${r.rows ?? ""}</td></tr>`)
          .join("")}
        ${shape.viewsOnly ? `<tr><td colspan="3" class="why">${shape.viewsOnly} computed sheet${shape.viewsOnly === 1 ? "" : "s"} hold formulas with no stored results, so there is nothing to read from them.</td></tr>` : ""}
        ${shape.unused.length ? `<tr><td colspan="3" class="why">${shape.unused.length} other sheet${shape.unused.length === 1 ? "" : "s"} not used.</td></tr>` : ""}
      </tbody>
    </table>
    <h4 class="fill-head">What was read</h4>
    <table class="fill-options"><tbody>
      ${row("Agents in the register", s.agents)}
      ${row("Shift rows with a start time", `${s.shiftRowsWithStart} of ${s.shiftRows}`)}
      ${row("Shift rows that could not be used", s.shiftProblems)}
      ${row("Shifts matched to the register by ID", s.matchedToRegister)}
      ${row("Restriction entries", s.restrictionRows)}
      ${row("Register rows on the restrictions sheet", s.registerRows)}
      ${row("Peak heads on the phone", `${s.peakHeads} at ${s.peakAt ?? "-"}`)}
    </tbody></table>
    <h4 class="fill-head">Agents</h4>
    <table class="fill-weeks">
      <thead><tr><th>ID</th><th>Name</th><th>Team lead</th><th>Site</th><th>Line of business</th><th>Status</th><th>Start</th><th class="num">Shift h</th></tr></thead>
      <tbody>
        ${agents
          .map((a) => {
            const sh = shiftById.get(a.id);
            const start = sh && sh.startMin != null ? `${String(Math.floor(sh.startMin / 60)).padStart(2, "0")}:${String(sh.startMin % 60).padStart(2, "0")}` : "—";
            return `<tr><td>${a.id}</td><td>${a.name}</td><td>${a.tl}</td><td>${a.site}</td><td>${a.lob}</td><td>${a.status}</td><td>${start}</td><td class="num">${sh?.spanHours ?? sh?.hours ?? "—"}</td></tr>`;
          })
          .join("")}
      </tbody>
    </table>
    <p class="hint dim">${s.agents > 25 ? `Showing the first 25 of ${s.agents}. ` : ""}Heads are counted minute by minute, with the 1-hour break inside a 9-hour shift split 15 + 15 + 30 and left out while it runs. The file stays in this browser: nothing is uploaded.</p>`;
}

// His action plan, in his layout: the variance against the commitment grossed up
// by the shrinkage factor, intervals down, days across.
function renderVariance(s) {
  if (!els.varianceCard || !s.days?.length) return;
  const pct = Number(els.varianceFactor?.value) || 110;
  const grid = varianceGrid(s.days, { intervalMin: 30, factor: pct / 100 });
  els.varianceCard.hidden = false;
  els.varianceLegend.innerHTML = `
    <span class="key"><i class="sw sw-over"></i>above the grossed-up commitment</span>
    <span class="key"><i class="sw sw-under"></i>short of it</span>
    <span class="muted">factor ${pct}% · ${grid.columns.length} day${grid.columns.length === 1 ? "" : "s"}</span>`;
  const head = grid.columns
    .map((c) => `<th class="iv-day">${escapeHtml(String(c.label).slice(0, 14))}</th>`)
    .join("");
  const body = grid.slots
    .map((slot) => {
      const cells = grid.columns
        .map((c) => {
          const cell = c.cells[slot];
          if (!cell) return `<td class="iv-empty">·</td>`;
          const v = cell.variance;
          const cls = v >= 0 ? "iv-over" : "iv-under";
          const tip = `${fmtTime(slot)} — heads ${cell.heads} · commitment ${cell.commitment} · grossed up ${cell.grossed} · variance ${v >= 0 ? "+" : ""}${v}`;
          return `<td class="${cls}" title="${escapeHtml(tip)}">${v > 0 ? "+" : ""}${Math.round(v)}</td>`;
        })
        .join("");
      return `<tr><th class="iv-time">${fmtTime(slot)}</th>${cells}</tr>`;
    })
    .join("");
  const totals = grid.columns
    .map((c) => `<td class="num ${c.summary.varianceHours < 0 ? "bad" : "good"}">${c.summary.varianceHours >= 0 ? "+" : ""}${c.summary.varianceHours}h</td>`)
    .join("");
  const shorts = grid.columns.map((c) => `<td class="num">${c.summary.short}</td>`).join("");
  els.varianceGrid.innerHTML = `
    <div class="iv-scroll">
      <table class="iv-grid">
        <thead><tr><th class="iv-time">Interval</th>${head}</tr></thead>
        <tbody>${body}
          <tr class="total"><th class="iv-time">Variance hours</th>${totals}</tr>
          <tr class="total"><th class="iv-time">Intervals short</th>${shorts}</tr>
        </tbody>
      </table>
    </div>`;
}

function renderHiring(s) {
  const h = s.hiringPlan;
  els.hiringCard.hidden = !h;
  if (!h) return;
  els.hiringMeta.textContent = `start ${h.startFte} FTE · ${h.attritionPct}% attrition a year · ${h.growthPct}% monthly growth`;
  els.hiringBody.innerHTML = `
    <table>
      <thead><tr><th>Month</th><th class="num">Required FTE</th><th class="num">Attrition losses</th><th class="num">Hires</th><th class="num">End headcount</th></tr></thead>
      <tbody>
        ${h.rows
          .map((r) => `<tr><td>Month ${r.month}</td><td class="num">${r.requiredFte}</td><td class="num">${r.attritionLosses}</td>
            <td class="num"><strong>${r.hires}</strong></td><td class="num">${r.endHeadcount}</td></tr>`)
          .join("")}
        <tr class="total"><td>Total hires</td><td></td><td></td><td class="num">${h.totalHires}</td><td></td></tr>
      </tbody>
    </table>
    ${renderFill(h.fill)}`;
}

// When the roster is short of its commitment, the hiring card has to say how the
// gap closes - classes with a ramp, overtime, or a different pattern - and why.
function renderFill(f) {
  if (!f || !f.gap) return "";
  if (!f.gap.shortIntervals && f.recommendation.choice === "none") {
    return `<h4 class="fill-head">Filling the gap</h4>
      <p class="fill-gap">No interval is short of its commitment on this plan, so there is no gap to fill.</p>
      <table class="fill-options">
        <thead><tr><th>Option</th><th>Verdict</th><th>What it does</th><th>Why</th></tr></thead>
        <tbody>${f.options.map((o) => `<tr class="v-${o.verdict.replace(/\s+/g, "-")}"><td><strong>${o.name}</strong></td><td>${o.verdict}</td><td>${o.headline}</td><td class="why">${o.why}</td></tr>`).join("")}</tbody>
      </table>`;
  }
  const label = { classes: "Training classes", overtime: "Overtime", pattern: "A different pattern", none: "Nothing to fill" }[f.recommendation.choice];
  const weeks = f.classes.schedule
    .map(
      (w) => `<tr><td>Week ${w.week}</td><td>${w.startingClasses.length ? `class ${w.startingClasses.join(", ")}` : "—"}</td>
        <td class="num">${w.productiveHeads}</td><td class="num">${w.gapClosedPct}%</td></tr>`,
    )
    .join("");
  return `
    <h4 class="fill-head">Filling the gap</h4>
    <p class="fill-gap">${
      f.gap.worstAt
        ? `Worst shortfall <strong>${f.gap.worstHeads} heads at ${f.gap.worstAt}</strong> · ${f.gap.shortIntervals} of ${f.gap.intervals} intervals (${f.gap.sharePct}% of the day)`
        : `<strong>${f.gap.worstHeads} heads short of the ${f.gap.peakRequirement} the peak needs</strong>`
    } · ${f.gap.hoursPerDay}h a day · ${f.gap.hoursPerWeek}h a week · the day is ${f.gap.overHours}h over against ${f.gap.underHours}h short.</p>
    <p class="fill-rec"><strong>Recommendation: ${label}.</strong> ${f.recommendation.reason}</p>
    <table class="fill-options">
      <thead><tr><th>Option</th><th>Verdict</th><th>What it does</th><th>Why</th></tr></thead>
      <tbody>
        ${f.options
          .map(
            (o) => `<tr class="v-${o.verdict.replace(/\s+/g, "-")}"><td><strong>${o.name}</strong></td>
              <td>${o.verdict}</td><td>${o.headline}</td><td class="why">${o.why}</td></tr>`,
          )
          .join("")}
      </tbody>
    </table>
    ${
      f.classes.classCount
        ? `<table class="fill-weeks">
            <thead><tr><th>Week</th><th>Class starting</th><th class="num">Productive heads</th><th class="num">Gap closed</th></tr></thead>
            <tbody>${weeks}</tbody>
          </table>
          <p class="hint dim">${f.classes.classCount} × ${f.classes.classSize} = ${f.classes.hires} hires, a new class
          ${f.classes.classEveryWeeks === 1 ? "every week" : `every ${f.classes.classEveryWeeks} weeks`};
          0% while in training for 2 weeks, then 50%, 75%, 100% — fully productive week ${f.classes.fullyProductiveWeek}.</p>`
        : ""
    }`;
}

function renderSchedule(s) {
  const ev = s.evaluation;
  const m = ev.metrics;
  const st = s.staffing;
  const peakGross = Math.max(...st.perInterval.map((i) => i.grossRequired));
  const peakAt = fmtTime(st.perInterval.find((i) => i.grossRequired === peakGross)?.startMin ?? 0);

  const kpis = [
    { label: "Peak requirement", value: peakGross, sub: `agents at ${peakAt}` },
    { label: "Shifts", value: m.shiftCount, sub: `${st.summary.shrinkagePct}% shrinkage` },
    { label: "Paid hours", value: m.scheduledHours, sub: `${m.grossHours}h needed` },
    {
      label: "Coverage",
      value: `${m.coveragePct}%`,
      sub: `${m.underIntervals.length} gaps`,
      cls: m.coveragePct >= 99 ? "good" : m.coveragePct >= 95 ? "warn" : "bad",
    },
    {
      label: "Modelled SL",
      value: `${(m.estDaySL * 100).toFixed(1)}%`,
      sub: `${s.params.targetAnswerSec}s answer`,
      cls: m.estDaySL >= s.params.targetSL ? "good" : "warn",
    },
    { label: "Overstaff", value: `${m.overstaffHours}h`, sub: `${m.understaffHours}h short`, cls: m.overstaffHours > m.scheduledHours * 0.2 ? "warn" : "" },
  ];
  if (m.hourlyCost > 0) kpis.push({ label: "Cost", value: m.cost, sub: `per day at ${m.hourlyCost}/h` });
  if (s.utilization) kpis.push(utilizationKpi(s.utilization));

  els.kpis.hidden = false;
  els.kpis.innerHTML = kpis
    .map(
      (k) => `<div class="kpi ${k.cls || ""}"><div class="label">${escapeHtml(k.label)}</div>
        <div class="value">${escapeHtml(String(k.value))}</div><div class="sub">${escapeHtml(k.sub || "")}</div></div>`,
    )
    .join("");

  els.chartCard.hidden = false;
  els.chart.innerHTML = chartSvg(s);

  renderIntervalView(s);
  renderVariance(s);

  els.tableCard.hidden = false;
  const pat = s.shiftPatterns
    ? ` · ${s.shiftPatterns.shiftLengths.join("/")}h${s.shiftPatterns.startTimes?.length ? ` from ${s.shiftPatterns.startTimes.map(fmtTime).join(", ")}` : ""} (yours)`
    : ` · ${s.params.shiftLengths.join("/")}h (default)`;
  els.tableMeta.textContent = `${m.shiftCount} shifts · ${m.scheduledHours}h paid${pat}`;
  const totalHours = s.plan.shifts.reduce((acc, x) => acc + x.paidMin / 60, 0);
  els.shiftTable.innerHTML = `
    <table>
      <thead><tr><th>Shift</th><th class="num">Agents</th><th class="num">Paid each</th><th class="num">Total paid hours</th></tr></thead>
      <tbody>
        ${s.plan.lines
          .map(
            (l) => `<tr><td class="mono">${l.label}</td><td class="num">${l.count}</td>
            <td class="num">${l.paidHours}</td><td class="num">${(l.count * l.paidHours).toFixed(1)}</td></tr>`,
          )
          .join("")}
        <tr class="total"><td>Total</td><td class="num">${m.shiftCount}</td><td></td><td class="num">${totalHours.toFixed(1)}</td></tr>
      </tbody>
    </table>`;
}

function renderIntervalView(s) {
  const view = intervalView(s.staffing, s.evaluation, s.forecast);
  const sm = view.summary;
  const grid = coverageGrid(s.days, 30);
  els.intervalCard.hidden = false;
  els.intervalLegend.innerHTML = `
    <span class="key"><i class="sw sw-over"></i>heads above commitment</span>
    <span class="key"><i class="sw sw-under"></i>heads short</span>`;

  const cellFor = (cell) => {
    if (!cell) return `<td class="iv-empty">·</td>`;
    const v = cell.variance;
    const cls = v >= 0 ? "iv-over" : "iv-under";
    const tip = `${fmtTime(cell.startMin ?? 0)} — volume ${cell.volume} · AHT ${cell.aht}s · ${cell.load} erlangs · on-phone ${cell.required} + shrink ${cell.shrink} + abs ${cell.abs} = commitment ${cell.commitment} · heads ${cell.heads} · on floor ${cell.onFloor} · variance ${v >= 0 ? "+" : ""}${v}`;
    const shown = Math.round(v);
    return `<td class="${cls}" title="${escapeHtml(tip)}">${shown > 0 ? "+" : ""}${shown}</td>`;
  };

  els.intervalGrid.innerHTML = `
    <div class="iv-scroll">
      <table class="iv-grid">
        <thead>
          <tr>
            <th class="iv-time">Time</th>
            ${grid.columns
              .map(
                (c, i) => `<th class="iv-day ${i === s.selectedDay ? "iv-day-active" : ""}" data-day="${i}">${escapeHtml(String(c.label).slice(0, 12))}</th>`,
              )
              .join("")}
          </tr>
        </thead>
        <tbody>
          ${grid.slots
            .map(
              (slot) => `<tr>
            <th class="iv-time">${fmtTime(slot)}</th>
            ${grid.columns
              .map((c) => {
                const cell = c.cells[slot];
                if (!cell) return `<td class="iv-empty">·</td>`;
                const v = cell.variance;
                const cls = v >= 0 ? "iv-over" : "iv-under";
                const tip = `${fmtTime(slot)} · volume ${cell.volume} · AHT ${cell.aht}s · ${cell.load} erlangs · on-phone ${cell.required} + shrink ${cell.shrink} + abs ${cell.abs} = commitment ${cell.commitment} · heads ${cell.heads} · on floor ${cell.onFloor} · variance ${v >= 0 ? "+" : ""}${v}`;
                const shown = Math.round(v);
    return `<td class="${cls}" title="${escapeHtml(tip)}">${shown > 0 ? "+" : ""}${shown}</td>`;
              })
              .join("")}
          </tr>`,
            )
            .join("")}
        </tbody>
      </table>
    </div>
    <p class="hint dim">Every half hour of the day, one column per day. Green: heads above the commitment. Red: heads short. Hover a cell for the numbers behind it; click a day to open its detail below.</p>`;

  // Open the sheet where the day starts, not at midnight.
  const firstData = grid.slots.findIndex((slot) => grid.columns.some((c) => c.cells[slot]));
  const scroller = els.intervalGrid.querySelector(".iv-scroll");
  if (scroller && firstData > 0) scroller.scrollTop = Math.max(0, firstData * 21 - 42);

  els.intervalGrid.querySelectorAll(".iv-day").forEach((th) => {
    th.addEventListener("click", () => {
      state.selectedDay = Number(th.dataset.day);
      syncActiveForUi();
      renderWorkspace(state);
    });
  });

  els.intervalTable.innerHTML = `
    <div class="iv-detail-head"><h3>${escapeHtml(String(s.forecast.date || "day").slice(0, 24))} — every number</h3></div>
    <p class="hint">commitment = ⌈ on-phone requirement ÷ (1 − ${sm.shrinkagePct}% shrinkage) ÷ (1 − ${sm.absencePct}% absence) ⌉ · variance = heads − commitment</p>
    <table>
      <thead><tr><th>Interval</th><th class="num">Vol</th><th class="num">AHT</th><th class="num">Erlangs</th><th class="num">On-phone</th>
      <th class="num">+ shrink</th><th class="num">+ abs</th><th class="num">Commitment</th><th class="num">Heads</th>
      <th class="num">On floor</th><th class="num">Variance</th></tr></thead>
      <tbody>
        ${view.rows
          .map(
            (r) => `<tr>
          <td class="mono">${r.time}</td>
          <td class="num">${r.volume}</td>
          <td class="num">${r.ahtSec}</td>
          <td class="num">${r.load}</td>
          <td class="num">${r.required}</td>
          <td class="num">${r.shrinkageAgents}</td>
          <td class="num">${r.absenceAgents}</td>
          <td class="num">${r.commitment}</td>
          <td class="num">${r.heads}</td>
          <td class="num">${r.onFloor}</td>
          <td class="num ${r.variance >= 0 ? "var-over" : "var-under"}">${r.variance >= 0 ? "+" : ""}${r.variance}</td>
        </tr>`,
          )
          .join("")}
        <tr class="total"><td>Total</td><td></td><td></td><td></td><td></td><td></td><td></td>
          <td class="num">${sm.commitmentHours}h</td><td class="num">${sm.headsHours}h</td><td></td>
          <td class="num ${sm.varianceHours >= 0 ? "var-over" : "var-under"}">${sm.varianceHours >= 0 ? "+" : ""}${sm.varianceHours}h</td></tr>
      </tbody>
    </table>`;
}

function renderCapacity(s) {
  const cap = s.capacity;
  const sm = cap.summary;
  const kpis = [
    { label: "Peak FTE", value: sm.peakFte, sub: `busiest of ${sm.dayCount} day(s)` },
    { label: "Average FTE", value: sm.averageFte, sub: `${sm.hoursPerFte}h per FTE` },
    { label: "Paid hours", value: sm.totalPaidHours, sub: `${sm.totalWorkloadHours}h of work` },
    { label: "Volume", value: sm.totalVolume, sub: `${sm.shrinkagePct}% shrinkage` },
  ];
  if (sm.peakAgentsAtInterval) kpis.push({ label: "Peak agents", value: sm.peakAgentsAtInterval, sub: "busiest interval" });
  kpis.push({ label: "Weekly FTE", value: sm.weeklyFte, sub: "five-day week" });

  els.kpis.hidden = false;
  els.kpis.innerHTML = kpis
    .map(
      (k) => `<div class="kpi ${k.cls || ""}"><div class="label">${escapeHtml(k.label)}</div>
        <div class="value">${escapeHtml(String(k.value))}</div><div class="sub">${escapeHtml(k.sub || "")}</div></div>`,
    )
    .join("");

  els.capacityCard.hidden = false;
  els.capacityMeta.textContent = `${s.capacitySource?.filename || ""}${s.capacitySource?.sheet ? ` / ${s.capacitySource.sheet}` : ""}`;
  const showPeak = !!sm.peakAgentsAtInterval;
  els.capacityTable.innerHTML = `
    <table>
      <thead><tr><th>Day</th><th class="num">Volume</th><th class="num">AHT</th><th class="num">Workload h</th>
      <th class="num">Paid h</th><th class="num">FTE</th>${showPeak ? '<th class="num">Peak agents</th>' : ""}</tr></thead>
      <tbody>
        ${cap.days
          .slice(0, 60)
          .map(
            (d) => `<tr><td>${escapeHtml(d.label)}</td><td class="num">${d.volume}</td><td class="num">${d.ahtSec ?? "-"}</td>
            <td class="num">${d.workloadHours}</td><td class="num">${d.paidHours}</td><td class="num">${d.fte}</td>
            ${showPeak ? `<td class="num">${d.peakAgents ?? "-"}</td>` : ""}</tr>`,
          )
          .join("")}
        <tr class="total"><td>Total</td><td class="num">${sm.totalVolume}</td><td></td>
          <td class="num">${sm.totalWorkloadHours}</td><td class="num">${sm.totalPaidHours}</td>
          <td class="num">${sm.averageFte} avg</td>${showPeak ? `<td class="num">${sm.peakAgentsAtInterval}</td>` : ""}</tr>
      </tbody>
    </table>`;
}

// ----------------------------------------------------------------- chart

function chartSvg(s) {
  const f = s.forecast;
  const rows = f.intervals;
  const n = rows.length;
  const W = 760;
  const H = 250;
  const padL = 38;
  const padR = 10;
  const padT = 14;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const bandW = plotW / n;

  const gross = s.staffing ? s.staffing.perInterval.map((i) => i.grossRequired) : rows.map(() => 0);
  const staffed = s.evaluation ? s.evaluation.perInterval.map((i) => i.staffed) : null;
  const maxY = Math.max(4, ...gross, ...(staffed || [0])) * 1.12;
  const y = (v) => padT + plotH - (v / maxY) * plotH;
  const x = (i) => padL + i * bandW;

  const ticks = niceTicks(maxY, 4);
  const grid = ticks
    .map(
      (t) =>
        `<line x1="${padL}" x2="${W - padR}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" stroke="#eef2f6" />
         <text x="${padL - 7}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#94a3b8">${t}</text>`,
    )
    .join("");

  const bars = rows
    .map((r, i) => {
      const h = (gross[i] / maxY) * plotH;
      return `<rect x="${(x(i) + bandW * 0.12).toFixed(1)}" y="${(padT + plotH - h).toFixed(1)}" width="${(bandW * 0.76).toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" fill="#b6ded9" rx="2">
        <title>${fmtTime(r.startMin)} · required ${gross[i]}</title></rect>`;
    })
    .join("");

  let line = "";
  if (staffed) {
    const pts = staffed.map((v, i) => `${(x(i) + bandW / 2).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    line = `<polyline points="${pts}" fill="none" stroke="#0f766e" stroke-width="2" stroke-linejoin="round" />`;
    line += staffed
      .map((v, i) => {
        const gap = gross[i] - v > 0.34;
        return `<circle cx="${(x(i) + bandW / 2).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${gap ? 2.8 : 1.6}" fill="${gap ? "#b91c1c" : "#0f766e"}">
          <title>${fmtTime(rows[i].startMin)} · planned ${v} · required ${gross[i]}</title></circle>`;
      })
      .join("");
  }

  const labelEvery = Math.max(1, Math.round(n / 8));
  const xLabels = rows
    .map((r, i) =>
      i % labelEvery === 0
        ? `<text x="${(x(i) + bandW / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="#94a3b8">${fmtTime(r.startMin)}</text>`
        : "",
    )
    .join("");

  const vH = 46;
  const vMax = Math.max(...rows.map((r) => r.volume), 1);
  const vol = rows
    .map((r, i) => {
      const h = (r.volume / vMax) * (vH - 4);
      return `<rect x="${(x(i) + bandW * 0.12).toFixed(1)}" y="${(vH - h).toFixed(1)}" width="${(bandW * 0.76).toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" fill="#dbe3ec" rx="1.5">
        <title>${fmtTime(r.startMin)} · volume ${r.volume}</title></rect>`;
    })
    .join("");

  return `
  <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Required versus planned agents by interval">
    ${grid}${bars}${line}${xLabels}
    <text x="${padL}" y="9" font-size="10" fill="#94a3b8">agents</text>
  </svg>
  <svg viewBox="0 0 ${W} ${vH}" role="img" aria-label="Forecast volume by interval" style="margin-top:2px">
    ${vol}
    <text x="${padL - 7}" y="12" text-anchor="end" font-size="10" fill="#94a3b8">vol</text>
  </svg>`;
}

function niceTicks(max, count) {
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || mag * 10;
  const ticks = [];
  for (let v = 0; v <= max + step * 0.5; v += step) ticks.push(Math.round(v * 10) / 10);
  return ticks;
}

// -------------------------------------------------------------- markdown

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function inline(s) {
  return escapeHtml(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}

function renderMarkdown(md) {
  const lines = String(md).split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }
    if (/^\|/.test(line)) {
      const block = [];
      while (i < lines.length && /^\|/.test(lines[i])) block.push(lines[i++]);
      out.push(renderTable(block));
      continue;
    }
    if (/^###\s/.test(line)) {
      out.push(`<h3>${inline(line.replace(/^###\s+/, ""))}</h3>`);
      i++;
      continue;
    }
    if (/^##\s/.test(line)) {
      out.push(`<h2>${inline(line.replace(/^##\s+/, ""))}</h2>`);
      i++;
      continue;
    }
    if (/^#\s/.test(line)) {
      out.push(`<h1>${inline(line.replace(/^#\s+/, ""))}</h1>`);
      i++;
      continue;
    }
    if (/^[-*]\s/.test(line)) {
      const items = [];
      while (i < lines.length && /^[-*]\s/.test(lines[i])) items.push(lines[i++].replace(/^[-*]\s+/, ""));
      out.push(`<ul>${items.map((x) => `<li>${inline(x)}</li>`).join("")}</ul>`);
      continue;
    }
    if (/^\d+\.\s/.test(line)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s/.test(lines[i])) items.push(lines[i++].replace(/^\d+\.\s+/, ""));
      out.push(`<ol>${items.map((x) => `<li>${inline(x)}</li>`).join("")}</ol>`);
      continue;
    }
    const buf = [];
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#|\||[-*]\s|\d+\.\s)/.test(lines[i])) buf.push(lines[i++]);
    if (!buf.length) buf.push(lines[i++]);
    out.push(`<p>${inline(buf.join(" "))}</p>`);
  }
  return out.join("\n");
}

function renderTable(block) {
  const rows = block.map((l) =>
    l
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((c) => c.trim()),
  );
  const head = rows[0] || [];
  const body = rows.slice(1).filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c)));
  return `<table><thead><tr>${head.map((h) => `<th>${inline(h)}</th>`).join("")}</tr></thead>
    <tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

// ------------------------------------------------------------------ boot

// A one-line, human summary for the chat - the raw arguments belong in the trace.
function toolLine(tool, args, summary) {
  const s = summary || {};
  // Adherence always answers with a real sentence, never a bare "done".
  if (tool === "adherence") {
    return s.headline || s.sentence || "Adherence measured.";
  }
  if (tool === "hiring_plan") {
    const head = `Hiring plan: ${s.months || "?"} months at ${s.attritionPct}% attrition, ${s.totalHires} hires`;
    const fill = s.fill?.recommendation;
    const label = fill ? { classes: "training classes", overtime: "overtime", pattern: "a pattern change", none: "nothing to fill" }[fill.choice] : null;
    return fill && fill.choice !== "none" ? `${head}. Gap answer: ${label}.` : `${head}.`;
  }
  if (tool === "what_if") {
    const bits = [];
    if (s.ahtChangePct) bits.push(`AHT ${s.ahtChangePct > 0 ? "+" : ""}${s.ahtChangePct}%`);
    if (s.targetSL) bits.push(`service level ${Math.round(s.targetSL * 100)}%`);
    if (s.volumeChangePct) bits.push(`volume ${s.volumeChangePct > 0 ? "+" : ""}${s.volumeChangePct}%`);
    return `What-if: ${bits.join(", ") || "assumption changed"}.`;
  }
  if (tool === "forecast_forward") return `Forecast: ${s.historyDays || "?"} days of history, ${s.projection ? `${s.projection.length} days projected` : "projection built"}.`;
  if (tool === "set_shrinkage") return `Shrinkage set to ${s.shrinkagePct ?? "?"}%.`;
  if (tool === "write_report") return "Report written.";
  if (tool === "build_shifts") return `Shifts built: ${s.shifts ?? "?"}.`;
  if (tool === "evaluate_plan") return "Plan evaluated.";
  return `${tool.replace(/_/g, " ")} done.`;
}

els.exportXlsx?.addEventListener("click", () => {
  const X = globalThis.XLSX;
  if (!X || !state.days?.length) return;
  // The formula workbook comes first: real formulas in Inputs, Erlang C and Calc.
  let wb;
  try {
    wb = buildFormulaWorkbook(X, state, { fmtTime });
  } catch (err) {
    wb = X.utils.book_new();
    addMessage("note", `The formula sheets could not be built (${err.message}); the value sheets are still there.`);
  }
  const grid = coverageGrid(state.days, 30);
  const gridRows = [["Time", ...grid.columns.map((c) => c.label)]];
  for (const slot of grid.slots) {
    gridRows.push([
      fmtTime(slot),
      ...grid.columns.map((c) => {
        const cell = c.cells[slot];
        return cell ? cell.variance : null;
      }),
    ]);
  }
  X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(gridRows), "Coverage");

  const detail = intervalView(state.staffing, state.evaluation, state.forecast);
  const detailRows = [
    ["Interval", "Volume", "AHT", "Erlangs", "On-phone", "Shrink agents", "Absence agents", "Commitment", "Heads", "On floor", "Variance"],
    ...detail.rows.map((r) => [r.time, r.volume, r.ahtSec, r.load, r.required, r.shrinkageAgents, r.absenceAgents, r.commitment, r.heads, r.onFloor, r.variance]),
  ];
  X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(detailRows), "Every number");

  const shiftRows = [["Shift", "Agents", "Paid each", "Total paid hours"], ...state.plan.lines.map((l) => [l.label, l.count, l.paidHours, Math.round(l.count * l.paidHours * 100) / 100])];
  X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(shiftRows), "Shifts");

  if (state.report) {
    const reportRows = state.report.split("\n").map((line) => [line]);
    X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(reportRows), "Report");
  }
  const slug = (state.forecast?.date || "day").toString().replace(/[^\w\-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();
  X.writeFile(wb, `wfm-plan-${slug || "day"}.xlsx`);
});

els.exportPdf?.addEventListener("click", () => window.print());
els.varianceFactor?.addEventListener("input", () => renderVariance(state));

// The adherence period switch. The tool rebuilds the measurement for the chosen
// period, so the card never shows a week figure beside a day label.
els.adherencePeriod?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-adh-period]");
  if (!btn) return;
  try {
    runTool(state, "adherence", { period: btn.dataset.adhPeriod });
    renderWorkspace(state);
  } catch (err) {
    addMessage("note", err.message);
  }
});

// The reference shelf: rendered once, filtered as he types.
function paintReference(query = "") {
  if (!els.refBody) return;
  const res = filterReference(query);
  els.refBody.innerHTML = res.html;
  if (els.refCount) els.refCount.textContent = query ? `${res.count} matching` : "";
}
els.refSearch?.addEventListener("input", (e) => paintReference(e.target.value));
paintReference();

els.download.addEventListener("click", () => {
  if (!state.report) return;
  const blob = new Blob([state.report], { type: "text/markdown" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "wfm-plan.md";
  a.click();
  URL.revokeObjectURL(a.href);
});

// A small hook for tests and for anyone poking at the page from the console.
window.__wfm = {
  state: () => state,
  runTool: (name, args) => {
    const result = runTool(state, name, args);
    renderWorkspace(state);
    return result.summary;
  },
  render: () => renderWorkspace(state),
};

syncRole();
openingNote();
