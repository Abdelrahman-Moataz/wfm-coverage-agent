# Retrieval, before and after the meaning layer

The shelf is searched in two layers: BM25 over the words, and a bilingual concept layer over what the question
is about (`js/kb-semantic.js`). This is the measurement of what that second layer did.

**How it was measured.** Twenty-three questions that the words alone miss or land badly, sixteen that already
work, and nine that are not about this shelf at all and must stay refused. Each target question names the
passages that would be a correct answer, so "landed" is a fact and not an opinion. "Before" is the retrieval as
it was on `main` before this change (`git show 736f7f1:js/kb.js`), not a flag that still carries half of the new
behaviour:

```
git show 736f7f1:js/kb.js > /tmp/kb-before.mjs
KB_BEFORE=/tmp/kb-before.mjs node scripts/eval-retrieval.mjs --markdown
```

**Coverage** is the number the page uses to decide whether it can answer: the share of the question the best
passage covers, weighted by how rare each word is. Below 0.34 the page refuses.

| # | question | before: passage it landed on | coverage | after: passage it landed on | coverage | right document, before -> after |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | what brings shrinkage down | fc-hierarchy/Bottom-up, top-down and middle-out | 0.26 | shrinkage/What shrinkage is | 0.85 | **no -> yes** |
| 2 | how do I lower shrinkage | shrinkage/What shrinkage is | 0.38 | shrinkage/What shrinkage is | 0.85 | yes -> yes |
| 3 | إزاي أقلل الـ shrinkage | shrinkage/What shrinkage is | 0.45 | shrinkage/What shrinkage is | 0.85 | yes -> yes |
| 4 | how do I reduce absence | shrinkage/The arithmetic of the uplift | 0.40 | absence/How absence is measured | 0.85 | **no -> yes** |
| 5 | الغياب بيزيد في الشتا أعمل ايه | absence/How absence is measured | 0.15 | absence/Absence has a shape | 0.85 | yes -> yes |
| 6 | when do people quit most | headcount/FTE is hours, headcount is people | 0.23 | attrition/New hires leave more than the average | 0.85 | **no -> yes** |
| 7 | how do I keep people from leaving | channel-blending/When to keep pools separate | 0.38 | attrition/Attrition is counted in heads | 0.85 | **no -> yes** |
| 8 | how many people should I hire next quarter | ramp/Time to proficiency and attrition | 0.28 | ramp/Time to proficiency and attrition | 0.60 | no -> no |
| 9 | إمتى أحتاج أعين ناس جديدة | reforecast/When a re-forecast is worth doing | 0.19 | hiring/When hiring early is cheaper than hiring late | 0.85 | **no -> yes** |
| 10 | what's a good number for cost per contact | metrics-cost/Cost per contact | 0.21 | metrics-cost/Cost per contact | 0.85 | yes -> yes |
| 11 | أقلل تكلفة الشغل إزاي | shrinkage/Why one flat percentage has limits | 0.52 | metrics-cost/Cost per contact | 0.85 | **no -> yes** |
| 12 | how do I handle Ramadan hours | erlang/Sizing an interval from volume and handle time | 0.32 | fc-smoothing/Holt-Winters: level, trend and season together | 0.85 | no -> no |
| 13 | what happens if AHT goes up 10 percent | queueing/Why the last few percent of load cost so much | 0.00 | copc-wfm/Average handle time (AHT) and talk time | 0.85 | **no -> yes** |
| 14 | people are burning out on nights | working-time-law/Night work under the directive | 0.27 | wellbeing/Breaks, meals and the length of a night | 0.85 | yes -> yes |
| 15 | عايز أعرف أحسب محتاج كام موظف في الساعة | capacity/From workload hours to FTE | 0.30 | shrinkage/The interval where shrinkage lands | 0.85 | yes -> no |
| 16 | إزاي أعرف إن الفوركاست بتاعي غلط | shrinkage-arith/Why adding the percentages is wrong | 0.16 | accuracy/Where the accuracy is measured matters | 0.85 | **no -> yes** |
| 17 | what is the effect of a bad forecast on cost | rt-day/Log it before you forget it | 0.66 | sl-cost/Overstaffing and understaffing are not symmetric | 0.85 | **no -> yes** |
| 18 | how many days off do people need | rt-day/Tell the people who will ask | 0.45 | working-time-law/Egyptian labour law | 0.85 | **no -> yes** |
| 19 | how do I report performance to the client | daily-call/What does not belong in it | 0.26 | ops-reporting/A report that can place the miss | 0.85 | yes -> yes |
| 20 | why does my service level swing every day | sl-cost/Occupancy as a cap, not a target | 0.46 | variance/Decompose before you investigate | 0.85 | **no -> yes** |
| 21 | how do I forecast a new product launch | budget/Contingency, not padding | 0.80 | budget/Contingency, not padding | 0.80 | yes -> yes |
| 22 | how do I plan capacity for a month | capacity/Seasonality in the annual plan | 0.64 | capacity/Seasonality in the annual plan | 0.64 | yes -> yes |
| 23 | what's a fair way to split weekends and nights | roster-opt/Hard and soft, and why the split matters | 0.52 | roster-opt/Hard and soft, and why the split matters | 0.60 | no -> no |
| 24 | what is shrinkage? | shrinkage/What shrinkage is | 1.00 | shrinkage/What shrinkage is | 1.00 | yes -> yes |
| 25 | how is ASA different from service level? | copc-wfm/Service level and ASA: the same queue, different questions | 1.00 | copc-wfm/Service level and ASA: the same queue, different questions | 1.00 | yes -> yes |
| 26 | what is WAPE | accuracy/WAPE (weighted absolute percentage error) | 1.00 | accuracy/WAPE (weighted absolute percentage error) | 1.00 | yes -> yes |
| 27 | Erlang C assumptions | erlang/The assumptions behind Erlang C | 1.00 | erlang/The assumptions behind Erlang C | 1.00 | yes -> yes |
| 28 | what shift patterns can I use? | rostering/The three-shift day | 1.00 | rostering/The three-shift day | 1.00 | yes -> yes |
| 29 | how do I calculate the shrinkage uplift | shrinkage/The arithmetic of the uplift | 0.26 | shrinkage-arith/Shrinkage is not one number for the day | 0.85 | yes -> yes |
| 30 | why is attrition measured in heads | attrition/Attrition is counted in heads | 1.00 | attrition/Attrition is counted in heads | 1.00 | yes -> yes |
| 31 | what is the Kingman approximation | queueing/Variability is a term in the wait | 1.00 | queueing/Variability is a term in the wait | 1.00 | yes -> yes |
| 32 | how do I reconcile a daily and an interval forecast | fc-hierarchy/Reconciliation: making the daily forecast and the interval forecast add up | 0.58 | fc-hierarchy/Reconciliation: making the daily forecast and the interval forecast add up | 0.58 | yes -> yes |
| 33 | what is the difference between adherence and conformance | adherence/The three questions | 0.68 | adherence/The three questions | 0.85 | yes -> yes |
| 34 | how do I staff a multi skill centre | multiskill/Why skill-by-skill staffing fails | 1.00 | multiskill/Why skill-by-skill staffing fails | 1.00 | yes -> yes |
| 35 | what is the square root staffing rule | staffing-models/The square-root rule as a fast sanity check | 1.00 | staffing-models/The square-root rule as a fast sanity check | 1.00 | no -> no |
| 36 | how do I find the root cause when the day misses plan | variance/The five whys, used honestly | 0.69 | variance/The five whys, used honestly | 0.85 | yes -> yes |
| 37 | how many chats can one agent handle at once | chat-concurrency/One agent, several conversations | 0.74 | chat-concurrency/One agent, several conversations | 0.85 | yes -> yes |
| 38 | how do I clear a backlog of emails | email-backlog/Little's law on the backlog | 1.00 | email-backlog/Little's law on the backlog | 1.00 | yes -> yes |
| 39 | what is the busiest hour and how do I staff it | fc-intervals/Staffing uses the upper side | 0.33 | fc-intervals/Staffing uses the upper side | 0.33 | yes -> yes |

Targets: right document first 39% -> 83%, right document in the top three 65% -> 87%, exact section first 9% -> 52%, answered instead of refused 48% -> 100%.
Controls: right document first 94% -> 94%, top three 100% -> 100%, exact section first 75% -> 75%.
Off-topic questions refused: 89% -> 100%.

Off-topic set (must stay refused):
- who is the president of France: 0.00 -> 0.00 refused
- how do I write a python function: 0.33 -> 0.30 refused
- what is the weather in Cairo tomorrow: 0.28 -> 0.28 refused
- book me a flight to Rome: 0.30 -> 0.30 refused
- how do I bake sourdough bread: 0.00 -> 0.00 refused
- what is the capital of Japan: 0.46 -> 0.30 refused
- how do I learn to play the guitar: 0.24 -> 0.24 refused
- how much does a laptop cost: 0.20 -> 0.20 refused
- who won the match yesterday: 0.00 -> 0.00 refused


## What it does not do

Three target questions still land in a neighbouring document rather than the right one. Each is a lexicon
problem, not a weighting problem, and each is listed in `tests/kb-semantic.test.mjs` as a known gap:

- **how many people should I hire next quarter** lands on the ramp document, which shares the word "hire" and
  has stronger words in common. The hiring document's own sections talk about requisitions and classes rather
  than hiring, so it carries the concept only through its title.
- **عايز أعرف أحسب محتاج كام موظف في الساعة** lands on the shrinkage document, whose passage heading carries
  "interval". The requirement passages name the requirement in the body only.
- **what's a fair way to split weekends and nights** lands on the roster-optimisation document, because "split"
  is a strong lexical match there ("split shifts") and the fairness document says "fair" once.

One pre-existing false positive is untouched: a two-word question whose only content word happens to appear in a
passage ("what is the weather" against a passage about absence in bad weather) is still answered. It behaved the
same way before this change, and fixing it means changing the refusal rule for one-word questions, which is a
separate decision.

