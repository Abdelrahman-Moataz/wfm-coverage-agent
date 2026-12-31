// The knowledge card: the shelf itself, browsable and searchable, so the sources
// behind an answer can be read without asking a question first.
//
// Self-contained like the Learning card: it loads the same kb/kb.json the agent
// retrieves from (one fetch, shared cache) and never touches the chat code.

import { loadKnowledgeBase, search, shelfSummary } from "./kb.js";

const card = document.getElementById("kb-card");
const body = document.getElementById("kb-body");
const meta = document.getElementById("kb-meta");
const input = document.getElementById("kb-search");
const results = document.getElementById("kb-results");
const docsBox = document.getElementById("kb-docs");

const escapeHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const EXAMPLES = [
  "What is shrinkage?",
  "Occupancy vs utilization",
  "How is forecast accuracy measured?",
  "What is ASA?",
  "Which shift patterns exist?",
  "Why does Erlang C overstate headcount?",
];

let index = null;
let failed = "";

function shortTitle(title) {
  // The document titles carry the publisher; the list reads better with the subject first.
  return title.replace(/:.*$/, "").replace(/^COPC CX Standard for Customer Operations, Release 7\.0$/, "COPC CX Standard 7.0");
}

function renderDocs() {
  if (!docsBox) return;
  if (!index) return;
  docsBox.innerHTML = index.documents
    .map(
      (d) => `<details class="kb-doc">
        <summary><strong>${escapeHtml(shortTitle(d.title))}</strong> <span class="kb-count">${d.sections.length} passage${d.sections.length === 1 ? "" : "s"}</span></summary>
        <p class="kb-pub">${escapeHtml(d.publisher || "")}${d.url ? ` · <a href="${escapeHtml(d.url)}" target="_blank" rel="noopener">source</a>` : ""}</p>
        <ul class="kb-sections">${d.sections.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>
      </details>`,
    )
    .join("");
}

function renderResults(query) {
  if (!results) return;
  const q = String(query || "").trim();
  if (!q) {
    results.innerHTML = "";
    return;
  }
  if (!index) {
    results.innerHTML = `<p class="hint dim">${escapeHtml(failed || "The knowledge base did not load.")}</p>`;
    return;
  }
  const res = search(index, q, { k: 5 });
  if (!res.hits.length || res.match < 0.2) {
    results.innerHTML = `<p class="hint">Nothing in the shelf matches that closely. It covers workforce-management practice - the terms and the maths - not general questions.</p>`;
    return;
  }
  results.innerHTML =
    res.hits
      .map(
        (h) => `<article class="kb-hit">
        <h4>${escapeHtml(h.chunk.section)}</h4>
        <p class="kb-from">${escapeHtml(shortTitle(h.chunk.docTitle))}${h.chunk.url ? ` · <a href="${escapeHtml(h.chunk.url)}" target="_blank" rel="noopener">source</a>` : ""}</p>
        <p>${escapeHtml(h.chunk.text)}</p>
      </article>`,
      )
      .join("") + `<p class="hint dim">Coverage of the question: ${Math.round(res.match * 100)}% of its terms appear in these passages.</p>`;
}

function renderExamples() {
  const box = document.getElementById("kb-examples");
  if (!box) return;
  box.innerHTML = EXAMPLES.map((q) => `<button class="chip chip-sm" type="button" data-kb-ask="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join("");
}

// Loaded lazily: the page has to open fast on a phone, so the shelf is fetched
// when the card is scrolled into view or searched, not on first paint.
let loading = null;
async function load() {
  if (index) return index;
  if (loading) return loading;
  loading = (async () => {
    try {
      index = await loadKnowledgeBase();
      const shelf = shelfSummary(index);
      if (meta) meta.textContent = `${shelf.documents} documents · ${shelf.passages} passages · shipped with the page`;
      renderDocs();
      if (input && input.value.trim()) renderResults(input.value);
    } catch (err) {
      failed = err.message || "the knowledge base did not load";
      if (meta) meta.textContent = "not loaded";
      if (results) results.innerHTML = `<p class="hint dim">${escapeHtml(failed)}</p>`;
    }
    return index;
  })();
  return loading;
}

function boot() {
  if (!card) return;
  renderExamples();
  if (meta) meta.textContent = "shipped with the page";
  if (input) input.addEventListener("focus", () => load());
  // The card sits behind a tab now: opening the tab is as good a signal as
  // scrolling it into view, and it works even when the panel is off screen.
  document.getElementById("tab-kb")?.addEventListener("click", () => load());
  if (typeof IntersectionObserver === "function") {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect();
        load();
      }
    }, { rootMargin: "300px" });
    io.observe(card);
  }
}

if (input) {
  let timer = null;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => load().then(() => renderResults(input.value)), 120);
  });
}

if (card) {
  card.addEventListener("click", (e) => {
    const ask = e.target.closest("[data-kb-ask]");
    if (!ask) return;
    const box = document.getElementById("message");
    if (box) {
      box.value = ask.dataset.kbAsk;
      box.focus();
      box.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  });
}

boot();
