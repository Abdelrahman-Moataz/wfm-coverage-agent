// The Excel workbook, with real formulas in the cells.
//
// A planner opens this and sees the arithmetic, not a pasted number: change the
// AHT, the shrinkage or the heads in Inputs and every dependent cell moves, the
// way it would if he had typed the formulas himself. Erlang C is rebuilt in the
// sheet too, as a chain of Erlang B values across agent counts, so the required
// agents recompute from the inputs rather than sitting there as a constant.

const MAX_AGENTS = 60;

const col = (i) => {
  // 1 -> A, 27 -> AA
  let s = "";
  let n = i;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

// Write a formula cell (or a plain value) at row/col.
function set(ws, r, c, value, opts = {}) {
  const addr = `${col(c)}${r}`;
  if (value && typeof value === "object" && value.f) {
    ws[addr] = { t: opts.t || "n", f: value.f };
  } else {
    ws[addr] = { t: typeof value === "string" ? "s" : "n", v: value };
  }
}

export function buildFormulaWorkbook(X, state, helpers) {
  const { fmtTime } = helpers;
  const forecast = state.forecast;
  const staffing = state.staffing;
  const evaluation = state.evaluation;
  const params = state.params;
  const step = forecast.intervalMin;
  const intervalSec = step * 60;
  const intervalHours = step / 60;

  const wb = X.utils.book_new();
  // Recalculate everything when the file opens, so the numbers are live.
  wb.Workbook = { CalcPr: { fullCalcOnLoad: true } };

  // ---------------------------------------------------------------- Inputs
  // The levers, all in one place, all editable.
  const inputRows = staffing.perInterval.map((i, idx) => ({
    time: fmtTime(i.startMin),
    volume: Math.round(i.volume),
    aht: Math.round(i.ahtSec),
    heads: Math.round(evaluation.perInterval[idx].staffed),
    shrink: params.shrinkagePct,
    absence: params.absencePct,
  }));

  const inputs = [];
  inputs.push(["Interval", "Volume", "AHT (s)", "Heads on roster", "Shrinkage %", "Absence %"]);
  for (const r of inputRows) inputs.push([r.time, r.volume, r.aht, r.heads, r.shrink, r.absence]);
  const wsIn = X.utils.aoa_to_sheet(inputs);

  // Settings block, to the right, named by address in the formulas below.
  const S = { intervalSec: 1, targetSL: 2, answerSec: 3, occCap: 4, hourlyCost: 5 };
  set(wsIn, 1, 8, "Setting");
  set(wsIn, 1, 9, "Value");
  set(wsIn, S.intervalSec, 8, "Interval seconds");
  set(wsIn, S.intervalSec, 9, intervalSec);
  set(wsIn, S.targetSL, 8, "Target service level");
  set(wsIn, S.targetSL, 9, params.targetSL);
  set(wsIn, S.answerSec, 8, "Answer target (s)");
  set(wsIn, S.answerSec, 9, params.targetAnswerSec);
  set(wsIn, S.occCap, 8, "Occupancy cap");
  set(wsIn, S.occCap, 9, params.maxOccupancy);
  set(wsIn, S.hourlyCost, 8, "Hourly cost");
  set(wsIn, S.hourlyCost, 9, params.hourlyCost || 0);
  wsIn["!ref"] = `A1:J${Math.max(inputs.length, 6)}`;
  wsIn["!cols"] = [{ wch: 9 }, { wch: 9 }, { wch: 9 }, { wch: 15 }, { wch: 12 }, { wch: 11 }, { wch: 2 }, { wch: 20 }, { wch: 10 }];
  X.utils.book_append_sheet(wb, wsIn, "Inputs");

  const n = inputRows.length;
  const firstDataRow = 2;
  const lastDataRow = firstDataRow + n - 1;
  const inRange = (c) => `Inputs!$${c}$${firstDataRow}:$${c}$${lastDataRow}`;

  // ---------------------------------------------------------------- Erlang C
  // One row per interval: Erlang B across agent counts 1..60, then the service
  // level each of those counts delivers. Nothing here is pasted.
  const erl = [];
  const head = ["Interval", "Load"];
  for (let a = 1; a <= MAX_AGENTS; a++) head.push(`B n=${a}`);
  for (let a = 1; a <= MAX_AGENTS; a++) head.push(`SL n=${a}`);
  for (let a = 1; a <= MAX_AGENTS; a++) head.push(`Meets target n=${a}`);
  erl.push(head);
  const wsErl = X.utils.aoa_to_sheet(erl);
  for (let i = 0; i < n; i++) {
    const row = firstDataRow + i;
    const er = i + 2; // row in the Erlang sheet
    set(wsErl, er, 2, { f: `Inputs!B${row}*Inputs!C${row}/Inputs!$I$${S.intervalSec}` });
    for (let a = 1; a <= MAX_AGENTS; a++) {
      const bCol = 2 + a; // B column
      const slCol = 2 + MAX_AGENTS + a;
      const load = `$B${er}`;
      const prev = `${col(bCol - 1)}${er}`;
      const b = a === 1 ? { f: `${load}/(1+${load})` } : { f: `(${load}*${prev})/(${a}+${load}*${prev})` };
      set(wsErl, er, bCol, b);
      // Erlang C from B, then the service level that count delivers.
      const cFormula = `(${col(bCol)}${er}/(1-(${load}/${a})*(1-${col(bCol)}${er})))`;
      set(wsErl, er, slCol, {
        f: `IF(${a}<=${load},0,1-MIN(1,${cFormula})*EXP(-(${a}-${load})*Inputs!$I$${S.answerSec}/Inputs!C${row}))`,
      });
      set(wsErl, er, slCol + MAX_AGENTS, { f: `IF(${col(slCol)}${er}>=Inputs!$I$${S.targetSL},1,0)` });
    }
  }
  wsErl["!ref"] = `A1:${col(2 + 3 * MAX_AGENTS)}${n + 1}`;
  X.utils.book_append_sheet(wb, wsErl, "Erlang C");

  // ---------------------------------------------------------------- Calc
  // Every number the plan uses, each one a formula over Inputs and Erlang C.
  const calc = [
    [
      "Interval",
      "Volume",
      "AHT",
      "Erlangs (load)",
      "Required agents (Erlang C + occupancy cap)",
      "Shrinkage %",
      "Absence %",
      "Commitment",
      "Heads",
      "On floor",
      "Variance",
      "Status",
      "Paid hours",
    ],
  ];
  for (let i = 0; i < n; i++) calc.push([]);
  const wsCalc = X.utils.aoa_to_sheet(calc);
  for (let i = 0; i < n; i++) {
    const r = i + 2;
    const inRow = firstDataRow + i;
    const er = i + 2;
    const flagRange = `${col(2 + 2 * MAX_AGENTS + 1)}${er}:${col(2 + 3 * MAX_AGENTS)}${er}`;
    set(wsCalc, r, 1, { f: `Inputs!A${inRow}` }, { t: "s" });
    set(wsCalc, r, 2, { f: `Inputs!B${inRow}` });
    set(wsCalc, r, 3, { f: `Inputs!C${inRow}` });
    set(wsCalc, r, 4, { f: `B${r}*C${r}/Inputs!$I$${S.intervalSec}` });
    // First agent count whose service level meets the target, then the occupancy cap.
    set(wsCalc, r, 5, {
      f: `MAX(ROUNDUP(D${r}/Inputs!$I$${S.occCap},0),IFERROR(MATCH(1,'Erlang C'!${flagRange},0),${MAX_AGENTS}))`,
    });
    set(wsCalc, r, 6, { f: `Inputs!E${inRow}/100` });
    set(wsCalc, r, 7, { f: `Inputs!F${inRow}/100` });
    set(wsCalc, r, 8, { f: `ROUNDUP(E${r}/(1-F${r})/(1-G${r}),0)` });
    set(wsCalc, r, 9, { f: `Inputs!D${inRow}` });
    set(wsCalc, r, 10, { f: `I${r}*(1-G${r})` });
    set(wsCalc, r, 11, { f: `I${r}-H${r}` });
    set(wsCalc, r, 12, { f: `IF(K${r}>=0,"over","short")` }, { t: "s" });
    set(wsCalc, r, 13, { f: `I${r}*${intervalHours}` });
  }
  // Totals and the coverage measure.
  const totRow = n + 3;
  set(wsCalc, totRow, 1, "Totals");
  set(wsCalc, totRow, 9, { f: `SUM(I2:I${n + 1})` });
  set(wsCalc, totRow, 10, { f: `SUM(J2:J${n + 1})` });
  set(wsCalc, totRow, 11, { f: `SUM(K2:K${n + 1})` });
  set(wsCalc, totRow, 13, { f: `SUM(M2:M${n + 1})` });
  set(wsCalc, totRow + 1, 1, "Coverage %");
  set(wsCalc, totRow + 1, 2, { f: `COUNTIF(L2:L${n + 1},"over")/COUNT(L2:L${n + 1})` });
  set(wsCalc, totRow + 2, 1, "Overstaff hours");
  set(wsCalc, totRow + 2, 2, { f: `SUMPRODUCT((K2:K${n + 1}>0)*K2:K${n + 1})*${intervalHours}` });
  set(wsCalc, totRow + 3, 1, "Understaff hours");
  set(wsCalc, totRow + 3, 2, { f: `-SUMIF(K2:K${n + 1},"<0")*${intervalHours}` });
  set(wsCalc, totRow + 4, 1, "Paid hours cost");
  set(wsCalc, totRow + 4, 2, { f: `M${totRow}*Inputs!$I$${S.hourlyCost}` });
  wsCalc["!ref"] = `A1:M${totRow + 4}`;
  wsCalc["!cols"] = [{ wch: 9 }, { wch: 9 }, { wch: 7 }, { wch: 13 }, { wch: 30 }, { wch: 11 }, { wch: 9 }, { wch: 12 }, { wch: 8 }, { wch: 9 }, { wch: 9 }, { wch: 8 }, { wch: 11 }];
  X.utils.book_append_sheet(wb, wsCalc, "Calc");

  return wb;
}

export const FORMULA_SHEETS = ["Inputs", "Erlang C", "Calc"];
