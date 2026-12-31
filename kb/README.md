# The knowledge base

`kb.json` is the shelf the assistant answers from. It is shipped with the page, fetched once and indexed in the
browser. Every passage keeps the document, the publisher, the section and the URL it came from, so an answer can
be traced back to what was actually written.

## Shape

```json
{
  "built": "2026-12-31",
  "documents": [
    {
      "id": "shrinkage",
      "title": "Shrinkage and absence: what comes off the paid hour",
      "publisher": "COPC CX Standard Release 7.0 (paraphrased); Wikipedia, Absenteeism, CC BY-SA 4.0",
      "url": "https://cx.copc.com/hubfs/PDF/...",
      "note": "what this document is and how it was used",
      "chunks": [{ "section": "What shrinkage is", "text": "...", "ar": "نقص الوقت المجدول" }]
    }
  ],
  "glossary": { "terms": [], "contrasts": [] }
}
```

A chunk is one idea, 300-900 characters. The section heading is what the page prints as the citation, so keep it
short and specific ("Shrinkage (lost time)", not "Section 3").

`ar` is optional: two or three Arabic keywords for a passage that defines something. Arabic questions are matched
against it, because the passages themselves are written in English. Without it, an Arabic question reaches the
passage only through the glossary.

## Size

The shelf is fetched on a phone, so the budget is on the compressed weight, which is what actually crosses the
network. As of 2026-12-31: 48 documents, 307 passages, 217 KB of JSON, 69 KB gzipped. Keep the gzipped file under
about 80 KB: check it with `gzip -9 -c kb/kb.json | wc -c` after adding anything. A passage that is not carrying a
distinct idea is the thing to cut, not the depth of the document it belongs to.

## Sources and how they were used

| Document | Source | Used as |
| --- | --- | --- |
| COPC CX Standard for Customer Operations, Release 7.0 | `cx.copc.com/hubfs/PDF/COPC_2021_CX_Standard_for_Customer_Operations_Release_7.0.pdf` | **Paraphrased.** The PDF is publicly downloadable but it is marked confidential and proprietary to COPC Inc., so its text is summarised with the item numbers, not copied. Read the standard itself for the exact wording. |
| Erlang (unit), Queueing theory, Workforce management, Call centre, Shift work, Nurse scheduling problem, Learning curve, Employee turnover, Absenteeism, Root cause analysis, Five whys, Ishikawa diagram, Control chart | Wikipedia, CC BY-SA 4.0 | Facts and the standard formulas and definitions, restated in plain text. |
| Forecasting: Principles and Practice, 3rd edition | OTexts, Hyndman and Athanasopoulos, CC BY-NC-ND 4.0 | Facts and definitions, paraphrased and condensed, with the section named. |
| Forecasting at Scale | Taylor and Letham, PeerJ Preprints 5:e3190 | The trend-season-holiday structure and change points, paraphrased. |
| The Modern Call Center: A Multi-Disciplinary Perspective on Operations Management Research | Aksin, Armony and Mehrotra, Production and Operations Management 16(6), 2007 | Staffing as the largest cost line, forecasting and arrival-rate uncertainty, capacity and skills, paraphrased. |
| Heavy-Traffic Limits for Queues with Many Exponential Servers | Halfin and Whitt, Operations Research 29(3), 1981 | The square-root staffing rule and the quality-efficiency regime, paraphrased. |
| Designing a Call Center with Impatient Customers | Garnett, Mandelbaum and Reiman, MSOM 4(3), 2002 | Patience, abandonment and its effect on the optimal staffing, paraphrased. |
| A Staffing Algorithm for Call Centers with Skill-Based Routing | Wallace and Whitt, MSOM 7(4), 2005 | Routing, pooling and multi-skill staffing, paraphrased. |
| Staffing Multiskill Call Centers via Linear Programming and Simulation | Cezik and L'Ecuyer, Management Science 54(1), 2008 | The two families of multi-skill staffing algorithms, paraphrased. |
| A Comparison of Univariate Time Series Methods for Forecasting Intraday Arrivals at a Call Center | Taylor, Management Science 54(2), 2008 | The intraday method comparison, paraphrased. |
| Statistical Analysis of a Telephone Call Center | Brown, Gans and Mandelbaum, JASA 100(469), 2005 | Overdispersion and correlation of arrival rates, paraphrased. |
| The State of the Art of Nurse Rostering | Burke, De Causmaecker, Vanden Berghe and Van Landeghem, Journal of Scheduling 7, 2004 | Constraints, objectives and heuristics in rostering, paraphrased. |
| There Are Significant Business Costs to Replacing Employees | Boushey and Glynn, Center for American Progress, 2012 | The order of magnitude of replacement cost, quoted as their estimate for the roles they studied. |
| Directive 2003/88/EC on the organisation of working time | EUR-Lex | Daily and weekly rest, the 48-hour average, annual leave, breaks, night work, with the article numbers. |
| The Working Time Regulations 1998 | legislation.gov.uk | The UK numbers: 48 hours, 11 hours daily rest, 24 hours weekly rest, the 20-minute break, 5.6 weeks of leave, night work. |
| Hours of Work (Industry) Convention, 1919 (No. 1); Weekly Rest (Industry) Convention, 1921 (No. 14) | International Labour Organization | The 8-hour day, 48-hour week and 24-hour weekly rest baseline. |
| Labour Law No. 12 of 2003 | Arab Republic of Egypt | Articles 80, 81, 82, 85 and 47: hours, breaks, span of the day, overtime premiums, annual leave. |
| Managing shift work: health and safety guidance (HSG256) | UK Health and Safety Executive | Rotation, minimum rest between shifts, night work, breaks and fatigue, as guidance rather than law. |
| The effects of shift work on health | EU-OSHA OSHwiki | Sleep, the body clock and the long-term health findings, paraphrased. |
| The cumulative cost of additional wakefulness | Van Dongen et al., Sleep 26(2), 2003 | The dose-response result on restricted sleep and performance. |
| Worked examples | This repository | Arithmetic computed with the page's own functions, labelled as worked examples rather than as sources. |

No commercial WFM software vendor, employer or client is named anywhere in the shelf.

## Rules for adding to it

1. A public, citable source, with its title and URL kept on the document.
2. Paraphrase unless the licence allows quotation (Wikipedia and OTexts allow short quotation with attribution;
   the COPC standard does not).
3. No invented benchmarks. If a number is not in the source, it does not go in the shelf. Arithmetic this
   repository computes itself goes in a worked example, and says so.
4. Keep the gzipped weight sane (see Size above), because it is fetched on a phone.
5. Run `node tests/kb.test.mjs` and `node tests/kb-answer.test.mjs` afterwards: they check that every passage has
   a document, a section and a source, that the questions the page suggests still retrieve what they should, that
   Arabic questions reach the same passages as their English versions, and that an off-topic question is still
   refused.
