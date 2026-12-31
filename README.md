# WFM Coverage Agent

A workforce-management agent you talk to. Bring a forecast or a spreadsheet, ask for a coverage plan, a
capacity plan, or a question about the numbers, and it works the answer out with real planning maths instead
of guessing in prose.

![The agent after planning a day](docs/screenshot.png)

It is a static site: no server, no build step, no database. The planning maths runs in your browser. The only
thing that leaves the page is the chat text, and only when you connect a model.

## What it does

**Coverage plan (one day, interval by interval)**

- Validates the forecast: missing intervals, missing AHT, volume spikes worth questioning.
- Erlang C requirement per interval at your service-level target, with an occupancy cap.
- Shrinkage uplift from productive requirement to paid headcount.
- Shift construction on the line of business's own pattern: the agent asks for the operating hours and the shift
  lengths and start times the LOB actually runs, records them, and builds only on those. A 9-hour shift is
  9 hours at work: 8 hours on the phone plus a 1-hour break split 15 + 15 + 30, with the half hour unpaid, so
  8.5 paid hours.
- Evaluation: coverage, gaps, surplus, occupancy, modelled service level, paid hours, cost.
- A written report you can download as Markdown.

**Capacity plan (a week or a month)**

From a file with a date column and a volume column: workload hours, paid hours and FTE per day, peak FTE,
average FTE, weekly FTE, and peak concurrent agents when the file has an intraday profile.

**Questions about the file**

Ask about the sheet in your own words, in English or Arabic, and the answer is computed from it - not written
from a summary the model half-read:

- Where the shortfall is, and how much the plan misses by (the blocks, the worst interval, the agent-hours).
- The peak interval, and the busiest day when the file holds several.
- The requirement at a given time: "what is the requirement at 15:00", "محتاج كام واحد الساعة 3".
- What changes if AHT or the service level moves: "what if AHT goes up 10%".
- Which shifts are missing, and which fix the shape of the day.
- Totals, the window the file covers, and any column's statistics.

Every figure comes from `js/data-answers.js`, which calls the same engine functions the planner uses; the
model is handed the computed result and is not allowed to do its own arithmetic on the series. An answer about
the file is labelled **Answered from your file** under the reply, with the file, the sheet and the figures it
rested on - a different label from **Answered from the knowledge base**, so a measurement of your numbers never
reads like a document. When the file does not hold what was asked (an interval outside its window, a column it
does not have), the reply says so and names what the file does hold instead of inventing a number.

## Roles

The agent takes the role the request calls for instead of holding one persona. It switches when the ask
changes, and the page shows the current role next to the chat: WFM analyst, Scheduling, Capacity planner, and
Tutor for the exercise-solving case.

| Role | What it does |
| --- | --- |
| WFM analyst | The default: coverage plan for a day, forecast judgement, the file's numbers, and what they imply |
| Scheduling | The roster: patterns, starts, breaks, coverage and gaps |
| Capacity planner | FTE and paid hours over a week, a month or a quarter, from the file's own volumes |
| Tutor | Solves an exercise and shows the working |

It also takes his facts over its defaults: if he says the data covers a month, or that a named sheet holds the
numbers, it works from that sheet and that grain and says what it took.

## Learning from your data (no server)

Three steps, all free, nothing hosted, nothing uploaded:

1. **Export the training table.** The *Learning* card writes a CSV: one row per interval with the date, day of week,
   interval time, volume, AHT, heads, shrinkage and absence. It is built from the plan loaded in the page, or from
   the built-in synthetic sample when nothing is loaded.
2. **Train in Colab.** `colab/train_volume_model.ipynb` takes that CSV, holds out the last 20% of days, trains a
   16-input, 12-unit model on log volume, prints MAE, WAPE, R squared and the bias, and downloads `model.json`
   (~5 KB). Numpy only, CPU, a few seconds. The same trainer runs from the command line:
   `python3 scripts/train_model.py --csv training-table.csv --out model.json`.
3. **Load the model back.** Press *Load model.json* on the card. It runs in the tab: it scores itself on the plan in
   the page, draws actual against predicted for a day, and lists the intervals where it is furthest off.

The model predicts interval volume from day of week, time of day, AHT and the two shrinkage parts. Planned heads are
exported in the table but are not an input: in a plan they are derived from the volume, so using them would leak the
answer and make the score look far better than it is.

On the committed synthetic sample (four weeks of made-up 30-minute intervals) it scores **3.4% WAPE** on the six
days it never trained on, MAE 4.4 calls per interval, R squared 0.993. That number describes the sample, not your
operation: run it on your own export and read the number it gives you.

Everything in `samples/` and `models/` is synthetic. Real workbooks stay on the machine they came from, and
`.gitignore` keeps spreadsheets and exported CSVs out of the repository.

## Ask it anything about the work (the knowledge base)

The page ships a knowledge base of real workforce-management material, and the assistant answers from it
before it answers from anything else:

| Document | What it carries |
| --- | --- |
| COPC CX Standard for Customer Operations, Release 7.0 | Forecasting and capacity planning (2.4), scheduling and real-time management (2.5), and the metric definitions: service level, ASA, abandonment, AHT, occupancy, utilization, shrinkage, adherence, attainment, forecast accuracy, interval, lag time |
| Erlang traffic theory (Erlang B and C) | Offered load, both models, the waiting probability, service level and ASA from Erlang C, the assumptions, where the model misleads, sizing an interval from volume and handle time |
| Erlang C in detail | Sensitivity around the target, why the last agents carry the service level, the occupancy it implies, what a handle-time error does, how to read a table |
| Choosing the staffing model | When Erlang C, when Erlang B, when simulation, why deferred channels are not an Erlang queue, and the checks that say a formula answer is wrong |
| The square-root staffing rule | Load plus beta times the square root of load, the quality-efficiency regime, and where the rule stops being safe |
| Abandonment and patience | Patience as a distribution, why abandonment lowers the requirement, why planning on it is a trap, callbacks and virtual queues |
| Multi-skill staffing and routing | Why skill-by-skill staffing fails, how the routing decides the pooling, the returns on cross-training, the planner's shortcut, the published algorithms |
| Queueing theory and Little's law | What a queueing model computes, M/M/c, workload as arrivals x handle time, variability and the wait, pooling, and why waiting explodes near full utilisation |
| Forecasting: patterns, benchmarks, decomposition | Trend, seasonality and cycles, the benchmark methods, decomposition, calendar adjustments, training and test sets, the forecast each plan level needs |
| Decomposition | Additive against multiplicative, moving averages, seasonal strength, calendar adjustment, what decomposition cannot tell you |
| Exponential smoothing | Simple, Holt, damped trend, Holt-Winters, the ETS taxonomy, how models are chosen, double seasonality, where smoothing fails |
| Regression, special days and events | Dummy variables, holiday and event flags, dynamic regression, distributed lags, trend-season-holiday models, change points, when regression beats smoothing |
| Forecast intervals and residual checks | What a prediction interval means, why it widens with the horizon, why staffing uses the upper side, residual checks, rolling-origin backtesting |
| Forecast levels and reconciliation | Day, week, interval and skill, bottom-up and top-down, reconciliation, temporal hierarchies, why coherence matters |
| Intraday arrivals: the shape of the day | The interval as the unit of planning, overdispersion, correlated arrival rates, the method comparison, the profile, updating with actuals |
| Forecast accuracy measures | MAE, RMSE, MAPE and its traps, WAPE, MASE, bias, and why the interval matters as well as the day |
| Forecast accuracy in management | Targets that follow volatility, interval-level accuracy for a schedule, peak and run-rate accuracy, accuracy by horizon, forecast value added |
| Shrinkage and absence | What shrinkage is, what belongs in it, why absence is a separate input, the uplift arithmetic, how absence is measured |
| The shrinkage uplift | Paid equals productive divided by one minus shrinkage, why the losses compound rather than add, the rounding, and shrinkage per interval |
| Absence | Unplanned against planned, the denominator that flatters, the shape of absence, the Bradford factor and its limits, planning with absence |
| Attrition | Heads not FTE, the standard's definition, new-hire risk, cohort survival, attrition in the capacity plan, the cost of replacing someone, the levers |
| From paid hours to heads | FTE against headcount, paid hours in a year, public holidays, what part-time buys, seats and concurrency |
| Occupancy and utilization | The two formulas, the difference between them, why occupancy is not a target on its own, the planning cap, the interval view |
| Adherence, conformance and attainment | The three questions, the standard's worked example, interval-level measurement, why adherence is the supply side, tolerance and grain |
| Service level, ASA and abandonment | One queue and two questions, the tail, deferred channels and cycle time, reporting that survives a review, targets that pull against each other |
| Measuring delivery | Adherence, conformance and attainment computed, forecast accuracy as a delivery measure, and the four questions a dashboard should answer |
| Metric definitions and where sources differ | Offered against answered, the choices inside ASA and abandonment, what handle time includes, occupancy against utilization, the adherence family, attrition and shrinkage as the standard defines them |
| Cost and productivity metrics | Cost per paid hour and per productive hour, cost per contact, the utilization benchmark, handle time as a quality measure, the price of a point of service level |
| Shift patterns and rostering | Three-shift, four-on/three-off, twelve-hour plans, continental and 24/7, split shifts, earlies and lates, rotation and notice, hard and soft constraints, compressed weeks |
| Designing shifts | The roster as a set-covering problem, start times as the main lever, shift length, split shifts, flexibility inside the shift |
| Break placement | A break as shrinkage at a point in time, the legal floor in the EU, the UK and Egypt, staggering across a team, paid and unpaid, when to move one |
| Roster optimisation | Hard and soft constraints, the objective as a choice, why the problem is hard, stability and the cost of change, what a solver cannot decide |
| Fairness and preferences | Fairness as a distribution, collecting and honouring preferences, seniority and bidding, notice and swapping, the link to attrition |
| Working time law | The EU working time directive article by article, the UK regulations, ILO C1 and C14, Egypt's Law 12 of 2003, and how the limits enter a roster |
| Fatigue and roster design | The circadian low, cumulative sleep debt, forward rotation and quick returns, breaks on nights, recovery, the trade stated honestly |
| Intraday and real-time management | What the day's control function does, the levers inside the day, reforecasting, escalation thresholds, the loop and its thresholds |
| Re-forecasting | When it is worth doing, blending actuals with the original, correlated arrivals, what it does to the roster, the weekly cycle, keeping the original |
| Capacity planning and hiring | Workload hours to FTE, average against peak, lag time, attrition in the hiring plan, seasonality, the grain of the plan |
| The hiring plan | FTE to requisitions, the funnel rates, training classes as steps, nesting, and the price of hiring early against late |
| Ramp | The learning curve, expressing ramp in the plan, the coaching cost, time to proficiency, why ramp dominates a growth plan |
| Budgeting the plan | Building the budget from the requirement, what the cost includes, variance in three parts, the price of a service level, contingency against padding |
| The first hour of a bad day | Size the gap, find which input moved, the levers in order of cost, who to tell, what not to do, and the log that makes it data |
| The daily performance call | Twenty minutes on one page, the five numbers, variance with a cause, actions with names and times, what does not belong |
| Presenting a plan | Lead with the decision, one block of assumptions, the shape not the total, options with their prices, risks with triggers |
| Finding the cause | Decompose the variance first, the five whys used honestly, cause categories, normal variation against a signal, fixing the input |
| Worked examples | Volume to load, load to headcount, the shrinkage uplift, workload hours to FTE, ASA from the queue, reading a coverage gap, the square-root check, the price of a point of service level |
| Glossary (English and Arabic) | 25 terms with a one-line definition, a practical line and a worked example each, and six contrasts (ASA against service level, shrinkage against absence, occupancy against utilization, adherence against attainment, Erlang C against Erlang B, shrinkage against attrition), every entry naming the passage it comes from |
| The contact centre | What the operation is, what the channels change for planning, how automation is moving the work |

Forty-eight documents, three hundred and seven passages and a bilingual glossary: about 217 KB of JSON,
about 69 KB compressed, fetched once and lazily the first time a question needs it, so the page still opens
fast on a phone.

**How an answer is found.** `js/kb.js` builds a BM25 index over the passages in the browser (a light stemmer, a
title and section boost, a phrase bonus, and a bonus for a short section heading whose words are all in the
question). It is lexical on purpose: at this size it puts the right passage first, and the ranking can be
explained to the person reading the answer. No server, no embedding model, no upload.

Arabic works through the same index. The query side is normalised (diacritics and tatweel dropped, alef and ya
and ta-marbuta folded, the article and the plural suffix stripped, question words ignored), and the passages
that define something carry two or three Arabic keywords in an `ar` field. An Egyptian Arabic question reaches
the same passage an English one does, and the glossary answers it in Arabic.

**How an answer is cited.** Every passage carries its document, its section and its URL. Each answer prints the
passages it was given under the reply, and the model is told to name the document and the section it answered
from. The list under the reply is built from what was actually retrieved, not from what the model claimed.

**When it does not know.** If the question's terms are not covered by the best passage it found, the page says
so - "that is not in the knowledge base" - and answers only what the passages do support. A confident wrong answer about
staffing maths or a published metric definition is worse than an honest gap, so the retrieval reports how much
of the question it covered, and below that line the page refuses rather than hands over the nearest passage.

**With no key.** The shelf answers on its own: it returns the passage itself, in its own words, with its
document and section, and says that is what it is. Everything else on the page keeps working as before.

**Search by meaning, not only by word.** A question rarely uses the passage's words: "what brings shrinkage
down" shares one word with the passage that explains it, and "إزاي أقلل الـ shrinkage" shares none with an
English one. So retrieval has two layers. The lexical layer is BM25 over the passage text, with a heading boost
and a phrase bonus. The meaning layer (`js/kb-semantic.js`) is a small bilingual lexicon of concept groups - the
things the shelf is about (shrinkage, absence, attrition, roster, holidays, backlog, escalation...) and the few
things a planner does to them (reduce it, raise it, measure it, find out why, work out how many, compare two) -
with the surface forms that mean each one, in English and in Egyptian Arabic. A question and a passage are
folded to the same concepts, and the two scores are added. A question that names the right concept and none of
the passage's words counts as covered, so it is answered rather than refused; a question that matches no
specific concept is still refused, on the words alone. No model runs at question time, nothing is fetched, and
the whole layer is one file: 10 KB gzipped.

`scripts/eval-retrieval.mjs` measures it: twenty-odd questions the words alone miss, sixteen that already
work, and nine that are not about this shelf at all. `docs/retrieval-before-after.md` is the last run.

**Adding a document.** Append it to `kb/kb.json` as `{id, title, publisher, url, note, chunks:[{section, text, ar?}]}`.
Keep a chunk to one idea, 300-900 characters, paraphrase rather than copy, and keep the title, the publisher and
the URL with it. The optional `ar` field holds two or three Arabic keywords for a passage that defines something.
`kb/README.md` lists the sources, the rule for quoting them, and the weight budget.

## How the agent works

It is a tool loop, not a prompt. Each turn the model replies with one JSON object:

```json
{"thought": "coverage was 91% with 380h overstaffed, so widen the shift mix", "tool": "build_shifts", "args": {"shiftLengths": [4, 6, 8]}}
```

The app runs that tool against the engine, feeds the result back, and asks again. The loop ends when the model
calls `answer`. Every step, its arguments and its result are visible in the trace panel, so you can check the
work rather than trust it.

| Tool | What it does |
| --- | --- |
| `list_files` | The attached files, their sheets, rows and columns |
| `read_table` | One sheet: column types, row count, first rows, guessed mapping |
| `table_stats` | Sum, mean, min, max, distinct counts, date range per column |
| `table_query` | Filter, group by, aggregate, sort, select |
| `load_forecast_from_file` | Load a sheet as the day's forecast and validate it |
| `capacity_plan` | FTE per day from the file's own volumes and AHT |
| `inspect_forecast` | Forecast shape, peaks and data problems |
| `compute_requirements` | Erlang C per interval at the run settings |
| `set_shrinkage` | Productive requirement to paid headcount |
| `set_shift_patterns` | Records the LOB's shift lengths and start times, and the operating hours |
| `set_operating_hours` | Records when the line of business is open |
| `build_shifts` | Shift plan covering the requirement, on the recorded pattern |
| `evaluate_plan` | Coverage, gaps, surplus, occupancy, service level, cost |
| `interval_detail` | One interval, with its neighbours |
| `ask_data` | A question about the loaded file, computed with the page's own functions: peak, requirement at a time, shortfall, what-if, missing shifts, column statistics |
| `search_knowledge` | The knowledge base: the passages that match a question, with their document and section |
| `write_report` | The report in the workspace panel |
| `answer` | Reply in chat and end the turn |

**No model key?** A rule-based planner drives the same tools in a fixed order and reports the same numbers. The
chat reasoning needs a model; the plans do not, the file questions do not - they are computed on the page - and
neither does the knowledge base: with no key it answers a question with the passage and its source.

## The maths, and its limits

- **Erlang C**, not Erlang A: no abandonment and no retrials. On a queue where customers hang up, Erlang C
  understates the headcount needed.
- One skill group. Real routing across skills, priorities and channels changes the requirement.
- Volume and AHT are interval averages, taken as given. A real forecast carries a variance band, and staffing to
  the mean is not the same as staffing to a service-level risk.
- Shrinkage is applied as a flat percentage on the productive requirement. A per-activity shrinkage model
  (breaks, meetings, absence, training) is more precise.
- The shift builder is a greedy cost-per-hour search with a pruning pass, not an integer programme. It gets
  close on a single day; a real schedule also carries weekly hours, days off, fairness and contract rules.
- Staffed counts are fractional where a 15-minute break splits a 30-minute interval.

## Reading files

`.xlsx`, `.xls` and `.csv` (also `.tsv`, `.txt`). Column names are matched by type and by name: a time column,
a volume column, an AHT column, and a date column for multi-day files. If the guess is wrong, the agent can be
told which column to use, or you can rename the header.

A forecast sheet wants one row per interval:

```
Date,Time,Volume,AHT
2026-12-30,08:00,45,310
2026-12-30,08:30,60,315
```

## Run it

```bash
git clone https://github.com/Abdelrahman-Moataz/wfm-coverage-agent
cd wfm-coverage-agent
python3 -m http.server 8000
# open http://localhost:8000
```

Any static host works (GitHub Pages, Netlify, Vercel, S3).

## The Excel export carries formulas, not values

"Download Excel" writes a workbook whose cells hold the arithmetic, so it behaves the way it would if you had typed it:

- **Inputs** - the levers: volume, AHT, heads on roster, shrinkage %, absence %, and a settings block (interval seconds, target service level, answer target, occupancy cap, hourly cost). Change any of them.
- **Erlang C** - the model rebuilt in the sheet: a chain of Erlang B values across agent counts 1-60 for every interval, the Erlang C and service level each count delivers, and a 1/0 flag for meeting the target.
- **Calc** - every plan number as a formula over the two sheets above: erlangs, required agents (first count that meets the service level, floored by the occupancy cap), commitment, on floor, variance, status, paid hours, and the day totals with coverage %, overstaff and understaff hours and cost.

The workbook is set to recalculate on open. Verified by editing one input: shrinkage 18.72% -> 30% moved commitment from 15 to 17, variance from +1 to -1 and overstaff hours from 733 to 554 without touching anything else.

The other sheets (Coverage grid, Every number, Shifts, Report) stay as the printed record of what the app planned.

## Reference shelf

The page ends with a Reference card: 38 entries in six groups, each with the term, a plain definition, the formula, the steps of how the number is worked out, and where in the tool you see it. The COPC group uses COPC Inc.'s workforce-management metric set from their Global Benchmarking Series on Contact Center WFM (2023) and links the source.

## Models and keys

Settings in the page, stored in that browser's `localStorage` only:

| Provider | Key | Note |
| --- | --- | --- |
| Gemini | Google AI Studio key | Free tier is enough. Default model `gemini-flash-latest`; the app discovers a working model if the name has moved on. |
| Groq | Groq console key | Free tier, fast. Default `llama-3.3-70b-versatile`. |
| No model | none | Rule-based planner, offline, always works. |

Nothing is embedded in this repository: a public page cannot hold a private key, so you paste your own. It never
leaves the browser except in the request to the provider you picked.

There is no keyless model option: public keyless endpoints either need an account or refuse browser requests
(one of them answers a browser page with "Missing Turnstile token"). The plan tools do not need a model at all;
the chat does.

## Tests

```bash
node tests/engine.test.mjs   # Erlang C, shrinkage, shift construction, evaluation
node tests/files.test.mjs    # workbook and CSV parsing, column detection, capacity plan
node tests/agent.test.mjs    # tool loop, tool guards, reports
node tests/providers.test.mjs # provider request shapes, missing-key guard
node tests/kb.test.mjs        # the shelf: retrieval, citations, and the refusal
node tests/kb-answer.test.mjs # the written answer: shape, both languages, the refusals
node tests/data-answers.test.mjs # questions about the loaded file: peak, requirement, gap, what-if, refusals
```

`tests/files.test.mjs` and `tests/agent.test.mjs` build their sample workbooks with the vendored reader, so they
need no fixtures.

## Layout

```
index.html          the page
styles.css
js/erlang.js        Erlang B/C, service level, required agents
js/engine.js        forecast validation, requirements, shrinkage, shifts, evaluation, report
js/files.js         workbook parsing, column typing, table queries, capacity plan
js/agent.js         tool registry and the loop (model-driven and rule-based)
js/kb.js            the knowledge base: index, retrieval, citation
js/kb-semantic.js   the meaning layer: bilingual concepts, folded on both sides of a question
js/kb-answer.js     the written answer with no model: lead, detail, example, source
js/kb-ui.js         the knowledge card: search the shelf, browse the documents
kb/kb.json          the shelf itself, chunked, with every source named
js/providers.js     Gemini and Groq calls
js/ui.js            chat, trace, chart, tables
vendor/             SheetJS 0.20.3 (Apache-2.0), vendored so the page needs no CDN
```

## Third party

[SheetJS](https://sheetjs.com) community edition, Apache-2.0, vendored in `vendor/xlsx.full.min.js`.
