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
      "chunks": [{ "section": "What shrinkage is", "text": "..." }]
    }
  ]
}
```

A chunk is one idea, 300-900 characters. The section heading is what the page prints as the citation, so keep it
short and specific ("Shrinkage (lost time)", not "Section 3").

## Sources and how they were used

| Document | Source | Used as |
| --- | --- | --- |
| COPC CX Standard for Customer Operations, Release 7.0 | `cx.copc.com/hubfs/PDF/COPC_2021_CX_Standard_for_Customer_Operations_Release_7.0.pdf` | **Paraphrased.** The PDF is publicly downloadable but it is marked confidential and proprietary to COPC Inc., so its text is summarised with the item numbers, not copied. Read the standard itself for the exact wording. |
| Erlang (unit), incl. Erlang B and Erlang C | Wikipedia, CC BY-SA 4.0 | Facts and the standard formulas, restated in plain text. |
| Queueing theory, Little's law | Wikipedia, CC BY-SA 4.0 | Facts and the standard relations. |
| Forecasting: Principles and Practice, 3rd edition | OTexts, Hyndman and Athanasopoulos, CC BY-NC-ND 4.0 | Facts and definitions, paraphrased and condensed, with the section named. |
| Mean absolute percentage error | Wikipedia, CC BY-SA 4.0 | The formula and its documented pitfalls. |
| Absenteeism | Wikipedia, CC BY-SA 4.0 | Absence measurement and the Bradford factor. |
| Shift plan, Shift work, Nurse scheduling problem | Wikipedia, CC BY-SA 4.0 | Patterns, rotation practice, hard and soft constraints. |
| Call centre | Wikipedia, CC BY-SA 4.0 | Background on the operation. |
| Worked examples | This repository | Arithmetic computed with the page's own functions, labelled as worked examples rather than as sources. |

No commercial WFM software vendor, employer or client is named anywhere in the shelf.

## Rules for adding to it

1. A public, citable source, with its title and URL kept on the document.
2. Paraphrase unless the licence allows quotation (Wikipedia and OTexts allow short quotation with attribution;
   the COPC standard does not).
3. No invented benchmarks. If a number is not in the source, it does not go in the shelf.
4. Keep the total weight sane: the whole file should stay well under 200 KB, because it is fetched on a phone.
5. Run `node tests/kb.test.mjs` afterwards: it checks every passage has a document, a section and a source, and
   that the questions the page suggests still retrieve what they should.
