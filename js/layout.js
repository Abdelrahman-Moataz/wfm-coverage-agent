// The page's own layout: the shelf tabs, the "More" chips, the parameters line
// and following the conversation. It touches no planning code and no element
// the agent reads its inputs from - it only opens and closes what is already
// on the page, so the answer stays the loudest thing on a phone.

const $ = (id) => document.getElementById(id);

// --------------------------------------------------------------- the shelf

const TAB_OF_CARD = {
  "reference-card": "reference",
  "kb-card": "kb",
  "learn-card": "learn",
};

const tabs = [...document.querySelectorAll(".tab[data-tab]")];
const panels = {
  reference: $("panel-reference"),
  kb: $("panel-kb"),
  learn: $("panel-learn"),
};

function openTab(name) {
  const open = Boolean(name && panels[name]);
  for (const [key, panel] of Object.entries(panels)) {
    if (!panel) continue;
    panel.hidden = !(open && key === name);
  }
  for (const tab of tabs) {
    const on = open && tab.dataset.tab === name;
    tab.setAttribute("aria-selected", String(on));
    tab.classList.toggle("is-on", on);
  }
  if (open) $("shelf").classList.add("is-open");
  else $("shelf").classList.remove("is-open");
}

function currentTab() {
  const on = tabs.find((t) => t.getAttribute("aria-selected") === "true");
  return on ? on.dataset.tab : "";
}

for (const tab of tabs) {
  tab.addEventListener("click", () => {
    // Tapping the open tab closes it again: the page goes back to the answer.
    openTab(currentTab() === tab.dataset.tab ? "" : tab.dataset.tab);
  });
  tab.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const i = tabs.indexOf(tab);
    const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
    next.focus();
    openTab(next.dataset.tab);
  });
}

// A chip that says "Knowledge" or "Reference" has to open the shelf before the
// page can scroll to it. Capture runs before the chat's own click handler.
document.addEventListener(
  "click",
  (e) => {
    const chip = e.target.closest?.("[data-scroll]");
    if (!chip) return;
    const name = TAB_OF_CARD[chip.dataset.scroll];
    if (name && currentTab() !== name) openTab(name);
  },
  true,
);

// ------------------------------------------------------------- more chips

const extra = $("chips-extra");
const more = $("more-chips");
more?.addEventListener("click", () => {
  const open = extra.hidden;
  extra.hidden = !open;
  more.setAttribute("aria-expanded", String(open));
  more.textContent = open ? "Fewer" : "More";
});

// ------------------------------------------------------- the parameters line

const PARAMS = [
  ["sl", (v) => `Service level ${v}%`],
  ["answer", (v) => `answer in ${v}s`],
  ["occ", (v) => `occupancy cap ${v}%`],
  ["shrink", (v) => `shrinkage ${v}%`],
];

function renderParamsLine() {
  const line = $("params-line");
  if (!line) return;
  const parts = PARAMS.map(([id, say]) => {
    const el = $(id);
    const v = el ? String(el.value).trim() : "";
    return v === "" ? "" : say(v);
  }).filter(Boolean);
  line.textContent = parts.length ? parts.join(" · ") : "Set the service level and the shrinkage";
}

renderParamsLine();
document.addEventListener("input", (e) => {
  if (e.target?.id && PARAMS.some(([id]) => id === e.target.id)) renderParamsLine();
});
$("params-line")?.addEventListener("click", () => {
  const settings = $("settings");
  const toggle = $("settings-toggle");
  if (settings?.hidden && toggle) toggle.click();
  $("sl")?.focus({ preventScroll: true });
  settings?.scrollIntoView({ behavior: "smooth", block: "nearest" });
});

// ------------------------------------------------------------ the ask box

const box = $("message");
function grow() {
  if (!box) return;
  box.style.height = "auto";
  const h = Math.min(box.scrollHeight, 200);
  box.style.height = `${Math.max(h, 46)}px`;
}
box?.addEventListener("input", grow);

// -------------------------------------------------- follow the conversation

// The answer is added at the end of the transcript. If it lands off screen,
// bring it in; if the reader is already looking at it, leave the page alone.
const messages = $("messages");
let seen = messages ? messages.children.length : 0;

function follow() {
  if (!messages || document.hidden) return;
  const count = messages.children.length;
  if (count <= seen) {
    seen = count;
    return;
  }
  seen = count;
  const last = messages.lastElementChild;
  if (!last) return;
  const r = last.getBoundingClientRect();
  const off = r.top > window.innerHeight - 80 || r.bottom < 0;
  if (off) last.scrollIntoView({ behavior: "smooth", block: "center" });
}

if (messages) new MutationObserver(follow).observe(messages, { childList: true });
