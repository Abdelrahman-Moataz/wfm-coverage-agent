// Variant B shell: three panes behind a bottom bar, one tap each.
const $ = (id) => document.getElementById(id);

const tabs = [...document.querySelectorAll(".tab[data-tab]")];
const panels = { reference: $("panel-reference"), kb: $("panel-kb"), learn: $("panel-learn") };
const TAB_OF_CARD = { "reference-card": "reference", "kb-card": "kb", "learn-card": "learn" };
function openTab(name) {
  const open = Boolean(name && panels[name]);
  for (const [k, p] of Object.entries(panels)) if (p) p.hidden = !(open && k === name);
  for (const t of tabs) {
    const on = open && t.dataset.tab === name;
    t.setAttribute("aria-selected", String(on));
    t.classList.toggle("is-on", on);
  }
}
for (const tab of tabs) tab.addEventListener("click", () => openTab(tab.getAttribute("aria-selected") === "true" ? "" : tab.dataset.tab));
document.addEventListener("click", (e) => {
  const chip = e.target.closest?.("[data-scroll]");
  if (!chip) return;
  const name = TAB_OF_CARD[chip.dataset.scroll];
  if (name) { showPane("know"); openTab(name); }
}, true);

// the bottom bar
const composer = $("composer");
function showPane(name) {
  for (const p of ["ask", "plan", "know"]) {
    const el = $("pane-" + p);
    if (el) el.hidden = p !== name;
  }
  for (const b of document.querySelectorAll(".tabbar-btn")) b.classList.toggle("is-on", b.dataset.pane === name);
  if (composer) composer.hidden = name !== "ask";
  // the shelf needs a panel open: land on the knowledge base itself
  if (name === "know" && !tabs.some((t) => t.getAttribute("aria-selected") === "true")) openTab("kb");
}
for (const b of document.querySelectorAll(".tabbar-btn")) b.addEventListener("click", () => showPane(b.dataset.pane));
showPane("ask");

// the parameters line
const PARAMS = [["sl", (v) => `SL ${v}%`], ["answer", (v) => `${v}s`], ["occ", (v) => `occ ${v}%`], ["shrink", (v) => `shrink ${v}%`]];
function paramsLine() {
  const el = $("params-line");
  if (!el) return;
  el.textContent = PARAMS.map(([id, say]) => { const v = $(id)?.value?.trim(); return v ? say(v) : ""; }).filter(Boolean).join(" · ");
}
paramsLine();
document.addEventListener("input", (e) => { if (PARAMS.some(([id]) => id === e.target?.id)) paramsLine(); });

// follow the conversation
const pane = $("pane-ask");
const messages = $("messages");
let seen = 0;
new MutationObserver(() => {
  if (!pane || !messages) return;
  const n = messages.children.length;
  if (n === seen) return;
  seen = n;
  pane.scrollTop = pane.scrollHeight;
}).observe(messages, { childList: true });
