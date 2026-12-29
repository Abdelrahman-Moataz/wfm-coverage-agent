// Planning engine: forecast validation, Erlang C requirements, shrinkage,
// shift construction and plan evaluation. Pure functions, no DOM, no network.

import { requiredAgents, serviceLevel, occupancy } from "./erlang.js";

export const fmtTime = (minutes) => {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
};

export const parseTime = (value) => {
  const m = String(value).trim().match(/^(\d{1,2}):?(\d{2})?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const mm = Number(m[2] || 0);
  if (h > 24 || mm > 59) return null;
  return h * 60 + mm;
};

export const DEFAULT_PARAMS = {
  targetSL: 0.8,
  targetAnswerSec: 20,
  maxOccupancy: 0.85,
  shrinkagePct: 30,
  absencePct: 5,
  // Shrinkage broken into the parts a planner actually argues about.
  shrinkParts: { breaks: 10, meetings: 5, training: 3, coaching: 2 },
  hourlyCost: 0,
  minAgents: 1,
  shiftLengths: [9, 8, 10, 11],
  shiftOverheadHours: 0,
  startTimes: null,
  startStepMin: 30,
  maxShifts: 120,
};

// ---------------------------------------------------------------- forecast

// rows: [{ startMin, volume, ahtSec }] already aligned to intervalMin.
export function normalizeForecast({ openMin, closeMin, intervalMin, rows, date }) {
  const notes = [];
  const intervals = [];
  const byStart = new Map();
  for (const r of rows || []) {
    const start = Number(r.startMin);
    const volume = Number(r.volume);
    const aht = Number(r.ahtSec);
    if (!Number.isFinite(start) || start < 0 || start >= 1440) continue;
    byStart.set(Math.round(start / intervalMin) * intervalMin, {
      volume: Number.isFinite(volume) && volume > 0 ? volume : 0,
      ahtSec: Number.isFinite(aht) && aht > 0 ? aht : 0,
    });
  }

  const open = openMin ?? Math.min(...byStart.keys());
  const close = closeMin ?? Math.max(...byStart.keys()) + intervalMin;
  const positiveAht = [...byStart.values()].map((v) => v.ahtSec).filter((a) => a > 0);
  positiveAht.sort((a, b) => a - b);
  const medianAht = positiveAht.length ? positiveAht[Math.floor(positiveAht.length / 2)] : 300;

  let missing = 0;
  let zeroAht = 0;
  for (let s = open; s + intervalMin <= close; s += intervalMin) {
    const row = byStart.get(s);
    if (!row) {
      missing++;
      intervals.push({ startMin: s, endMin: s + intervalMin, volume: 0, ahtSec: medianAht });
      continue;
    }
    if (!row.ahtSec) {
      zeroAht++;
      row.ahtSec = medianAht;
    }
    intervals.push({ startMin: s, endMin: s + intervalMin, volume: row.volume, ahtSec: row.ahtSec });
  }

  if (missing) notes.push(`${missing} interval(s) had no forecast and were treated as zero volume.`);
  if (zeroAht) notes.push(`${zeroAht} interval(s) had no AHT; the median AHT of ${medianAht}s was used.`);

  // Spike detection: an interval above 2.5x the average of its neighbours.
  const spikes = [];
  for (let i = 1; i < intervals.length - 1; i++) {
    const neighbours = (intervals[i - 1].volume + intervals[i + 1].volume) / 2;
    if (neighbours > 0 && intervals[i].volume > neighbours * 2.5 && intervals[i].volume > 5) {
      spikes.push(fmtTime(intervals[i].startMin));
    }
  }
  if (spikes.length) {
    notes.push(
      `Volume spikes well above both neighbours at ${spikes.join(", ")} - worth confirming those are real before staffing to them.`,
    );
  }

  const totalVolume = intervals.reduce((s, i) => s + i.volume, 0);
  const workloadHours = intervals.reduce((s, i) => s + (i.volume * i.ahtSec) / 3600, 0);
  const peak = intervals.reduce((a, b) => (b.volume > a.volume ? b : a), intervals[0] || { volume: 0 });

  return {
    date: date || "",
    openMin: open,
    closeMin: close,
    intervalMin,
    intervals,
    notes,
    summary: {
      intervalCount: intervals.length,
      openClose: `${fmtTime(open)}-${fmtTime(close)}`,
      intervalMin,
      totalVolume: Math.round(totalVolume),
      workloadHours: round(workloadHours, 2),
      avgAhtSec: Math.round(weightedAht(intervals)),
      peakVolume: Math.round(peak.volume || 0),
      peakTime: peak.startMin != null ? fmtTime(peak.startMin) : "-",
    },
  };
}

function weightedAht(intervals) {
  const vol = intervals.reduce((s, i) => s + i.volume, 0);
  if (!vol) return 0;
  return intervals.reduce((s, i) => s + i.volume * i.ahtSec, 0) / vol;
}

export const round = (v, d = 1) => {
  const f = 10 ** d;
  return Math.round(v * f) / f;
};

// ------------------------------------------------------------ requirements

export function computeRequirements(forecast, params) {
  const intervalSec = forecast.intervalMin * 60;
  const perInterval = forecast.intervals.map((iv) => {
    const load = (iv.volume * iv.ahtSec) / intervalSec;
    const r = requiredAgents({
      load,
      ahtSec: iv.ahtSec,
      targetSec: params.targetAnswerSec,
      targetSL: params.targetSL,
      maxOccupancy: params.maxOccupancy,
      minAgents: params.minAgents,
    });
    return {
      startMin: iv.startMin,
      endMin: iv.endMin,
      volume: iv.volume,
      ahtSec: iv.ahtSec,
      load: round(load, 2),
      required: r.agents,
      requiredBinding: r.binding,
      capped: r.capped,
      slAtRequired: round(r.sl, 4),
      occupancyAtRequired: round(occupancy(load, r.agents), 3),
    };
  });

  const capped = perInterval.filter((i) => i.capped);
  const bindingCounts = perInterval.reduce((acc, i) => {
    acc[i.requiredBinding] = (acc[i.requiredBinding] || 0) + 1;
    return acc;
  }, {});
  const peak = perInterval.reduce((a, b) => (b.required > a.required ? b : a), perInterval[0] || { required: 0 });
  const requiredHours = perInterval.reduce((s, i) => s + (i.required * forecast.intervalMin) / 60, 0);

  return {
    params: { ...params },
    perInterval,
    summary: {
      peakRequired: peak.required,
      peakTime: peak.startMin != null ? fmtTime(peak.startMin) : "-",
      requiredHours: round(requiredHours, 1),
      avgRequired: round(perInterval.reduce((s, i) => s + i.required, 0) / (perInterval.length || 1), 1),
      bindingCounts,
      cappedIntervals: capped.map((i) => fmtTime(i.startMin)),
    },
  };
}

// Several shrinkage drivers compound: what is left of an hour after each of
// them, not the sum of the percentages.
export function combinedShrinkage(parts = {}) {
  // Each part is a share of scheduled time - breaks 10%, meetings 5%, training 3%
  // - so they add. Compounding them would understate the time off the phone.
  let total = 0;
  for (const v of Object.values(parts)) total += Math.min(95, Math.max(0, Number(v) || 0));
  return round(Math.min(95, total), 2);
}

// How many hours each driver costs, measured by taking it out and re-running.
export function shrinkageEffects(requirements, parts = {}, absencePct = 0) {
  const total = combinedShrinkage(parts);
  const grossHours = (pct) => {
    const st = applyShrinkage(requirements, pct, absencePct);
    return st.summary.grossHours;
  };
  const full = grossHours(total);
  return Object.entries(parts).map(([name, pct]) => {
    const without = { ...parts };
    delete without[name];
    const reduced = grossHours(combinedShrinkage(without));
    return { part: name, pct: Number(pct) || 0, hours: round(full - reduced, 1), combinedPct: total };
  });
}

// Shrinkage (breaks, meetings, training) and absence (sick, no-show) are
// separate deductions. Together they turn the productive requirement into the
// headcount we commit to put on the roster for that interval.
export function applyShrinkage(requirements, shrinkagePct, absencePct = 0) {
  const shrink = 1 - Math.min(95, Math.max(0, shrinkagePct)) / 100;
  const present = 1 - Math.min(95, Math.max(0, absencePct)) / 100;
  const factor = shrink * present;
  const perInterval = requirements.perInterval.map((i) => {
    const afterShrink = i.required / shrink;
    const commitment = Math.ceil(afterShrink / present);
    return {
      ...i,
      grossRequired: commitment,
      commitment,
      afterShrink: round(afterShrink, 2),
      shrinkageAgents: round(afterShrink - i.required, 2),
      absenceAgents: round(commitment - afterShrink, 2),
    };
  });
  const grossHours = perInterval.reduce((s, i) => s + (i.grossRequired * (i.endMin - i.startMin)) / 60, 0);
  const shrinkHours = perInterval.reduce((s, i) => s + (i.shrinkageAgents * (i.endMin - i.startMin)) / 60, 0);
  const absHours = perInterval.reduce((s, i) => s + (i.absenceAgents * (i.endMin - i.startMin)) / 60, 0);
  const peak = perInterval.reduce((a, b) => (b.grossRequired > a.grossRequired ? b : a), perInterval[0] || {});
  void factor;
  return {
    shrinkagePct,
    absencePct,
    perInterval,
    summary: {
      shrinkagePct,
      absencePct,
      peakGross: peak.grossRequired || 0,
      peakGrossTime: peak.startMin != null ? fmtTime(peak.startMin) : "-",
      grossHours: round(grossHours, 1),
      productiveHours: requirements.summary.requiredHours,
      shrinkageHours: round(shrinkHours, 1),
      absenceHours: round(absHours, 1),
      shrinkagePlusAbsenceHours: round(grossHours - requirements.summary.requiredHours, 1),
      bindingCounts: requirements.summary.bindingCounts,
      cappedIntervals: requirements.summary.cappedIntervals,
    },
  };
}

// The interval view a planner reads at a glance: what we committed to, what we
// put on the roster, and where the two disagree.
export function intervalView(staffing, evaluation, forecast) {
  const rows = staffing.perInterval.map((i, idx) => {
    const heads = evaluation ? evaluation.perInterval[idx].staffed : 0;
    const variance = round(heads - i.commitment, 2);
    return {
      time: fmtTime(i.startMin),
      endTime: fmtTime(i.endMin),
      volume: i.volume,
      ahtSec: i.ahtSec,
      load: i.load,
      required: i.required,
      shrinkageAgents: i.shrinkageAgents,
      absenceAgents: i.absenceAgents,
      commitment: i.commitment,
      heads,
      onFloor: round(heads * (1 - staffing.absencePct / 100), 2),
      variance,
      status: variance >= 0 ? "over" : "under",
    };
  });
  const committed = rows.reduce((s, r) => s + r.commitment, 0);
  const headsTotal = rows.reduce((s, r) => s + r.heads, 0);
  const varianceTotal = rows.reduce((s, r) => s + r.variance, 0);
  const under = rows.filter((r) => r.variance < 0);
  return {
    rows,
    summary: {
      intervals: rows.length,
      underIntervals: under.length,
      overIntervals: rows.length - under.length,
      commitmentHours: round((committed * forecast.intervalMin) / 60, 1),
      headsHours: round((headsTotal * forecast.intervalMin) / 60, 1),
      varianceHours: round((varianceTotal * forecast.intervalMin) / 60, 1),
      worst: under.length ? under.reduce((a, b) => (b.variance < a.variance ? b : a)) : null,
      greenPct: round(((rows.length - under.length) / rows.length) * 100, 1),
      shrinkagePct: staffing.shrinkagePct,
      absencePct: staffing.absencePct,
    },
  };
}

// ------------------------------------------------------------------ shifts

// A template is the shape of one shift. A 9-hour shift is 9 hours at work:
// 8 hours on the phone and a 1-hour break split 15 + 15 + 30. The half hour is
// unpaid, so the shift is 8.5 paid hours.
export function shiftTemplates(lengthsHours = [9]) {
  return lengthsHours.map((h) => {
    const spanMin = Math.round(h * 60);
    let unpaidMin = 0;
    let paidBreaks = [];
    if (spanMin >= 540) {
      unpaidMin = 30;
      paidBreaks = [{ durMin: 15 }, { durMin: 15 }];
    } else if (spanMin >= 480) {
      paidBreaks = [{ durMin: 15 }, { durMin: 15 }];
    } else if (spanMin >= 360) {
      paidBreaks = [{ durMin: 15 }];
    }
    const breakMin = unpaidMin + paidBreaks.reduce((s, b) => s + b.durMin, 0);
    const paidMin = spanMin - unpaidMin;
    return {
      id: `${h}h`,
      label: `${h}h`,
      spanMin,
      unpaidMin,
      paidMin,
      paidBreaks,
      breakMin,
      onFloorMin: spanMin - breakMin,
      costHours: paidMin / 60,
    };
  });
}

// Place breaks inside the allowed window where the requirement curve is lowest.
function placeBreaks(tpl, shiftStart, staffing, forecast, rotation) {
  const breaks = [];
  const specs = [];
  if (tpl.unpaidMin) {
    specs.push({ durMin: tpl.unpaidMin, fromOffset: Math.round(tpl.spanMin * 0.35), toOffset: Math.round(tpl.spanMin * 0.65) });
  }
  tpl.paidBreaks.forEach((b, idx) => {
    specs.push({
      durMin: b.durMin,
      fromOffset: Math.round(tpl.spanMin * (0.2 + idx * 0.35)),
      toOffset: Math.round(tpl.spanMin * (0.45 + idx * 0.35)),
    });
  });

  const step = forecast.intervalMin;
  const gross = staffing.perInterval.map((i) => i.grossRequired);
  const base = forecast.openMin;

  specs.forEach((spec, idx) => {
    const lo = shiftStart + Math.max(0, spec.fromOffset);
    const hi = shiftStart + Math.min(tpl.spanMin - spec.durMin, spec.toOffset);
    const candidates = [];
    for (let s = Math.ceil(lo / step) * step; s <= hi; s += step) candidates.push(s);
    if (!candidates.length) candidates.push(Math.round(lo / step) * step);
    // Rotate among the calmest slots so identical shifts do not all break together.
    const scored = candidates.map((s) => {
      let score = 0;
      for (let t = s; t < s + spec.durMin; t += step) {
        const i = Math.round((t - base) / step);
        if (i >= 0 && i < gross.length) score += gross[i];
      }
      return { s, score };
    });
    scored.sort((a, b) => a.score - b.score || a.s - b.s);
    // Never stack two breaks of the same shift on top of each other.
    const free = scored.filter((c) => !breaks.some((b) => c.s < b.start + b.durMin && c.s + spec.durMin > b.start));
    const pool = free.length ? free : scored;
    const pick = pool[Math.min(rotation + idx, pool.length - 1)];
    breaks.push({ start: pick.s, durMin: spec.durMin, paid: !(idx === 0 && tpl.unpaidMin) });
  });
  return breaks;
}

function coverageVector(tpl, startMin, staffing, forecast, rotation) {
  const breaks = placeBreaks(tpl, startMin, staffing, forecast, rotation);
  const step = forecast.intervalMin;
  const cov = new Array(staffing.perInterval.length).fill(0);
  for (let i = 0; i < staffing.perInterval.length; i++) {
    const a = forecast.openMin + i * step;
    const b = a + step;
    const overlap = Math.max(0, Math.min(b, startMin + tpl.spanMin) - Math.max(a, startMin));
    if (!overlap) continue;
    // A shift covers its whole span. The commitment already carries shrinkage,
    // breaks included, so subtracting breaks here as well counts them twice.
    cov[i] = overlap / step;
  }
  return { cov, breaks };
}

const range = (from, to, step) => {
  const out = [];
  for (let v = from; v <= to; v += step) out.push(v);
  return out;
};

export function buildPlan(staffing, forecast, params) {
  // Evening patterns are his call, so they are off unless he turns them on: a
  // 6-hour 16:00-22:00 shift covers the tail without dragging hours through the
  // afternoon. The default set stays 8/9/10/11.
  const lengths = params.eveningPatterns ? [...new Set([...params.shiftLengths, 6])] : params.shiftLengths;
  const templates = shiftTemplates(lengths);
  const need = staffing.perInterval.map((i) => i.grossRequired);
  const n = need.length;
  const coverage = new Array(n).fill(0);
  const shifts = [];
  const step = params.startStepMin || forecast.intervalMin;
  const openMin = forecast.openMin;
  const closeMin = forecast.closeMin;
  const intervalMin = forecast.intervalMin;

  // A shift covers its whole span: the commitment already carries shrinkage,
  // breaks included.
  const covFor = (tpl, start) => {
    const cov = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      const a = openMin + i * intervalMin;
      const b = a + intervalMin;
      const overlap = Math.max(0, Math.min(b, start + tpl.spanMin) - Math.max(a, start));
      if (overlap) cov[i] = overlap / intervalMin;
    }
    return cov;
  };
  const startsFor = (tpl) => {
    // The short evening pattern is an evening pattern: it starts in the last six
    // hours of the day (16:00-22:00 on a 22:00 close), not anywhere it likes.
    if (params.eveningPatterns && tpl.spanMin === 360) {
      const evening = closeMin - 360;
      if (Array.isArray(params.startTimes) && params.startTimes.length) {
        const allowed = params.startTimes.filter((t) => t >= evening && t + 360 <= closeMin + 120);
        return allowed.length ? allowed : [];
      }
      return [evening];
    }
    return Array.isArray(params.startTimes) && params.startTimes.length
      ? params.startTimes.filter((t) => t + tpl.spanMin <= closeMin + 120)
      : range(openMin, closeMin - tpl.spanMin, step);
  };

  const surplusOf = (cov, base) => {
    let total = 0;
    for (let i = 0; i < n; i++) {
      const over = Math.max(0, (base ? base[i] : 0) + cov[i] - need[i]);
      total += over * over;
    }
    return total;
  };
  const fits = (cov, base) => {
    for (let i = 0; i < n; i++) if ((base ? base[i] : 0) + cov[i] < need[i] - 0.34) return false;
    return true;
  };

  // Place one shift at a time, always at the earliest interval that is still
  // short, choosing the length and start that close that gap with the least
  // surplus. This keeps the roster on the commitment's curve instead of stacking
  // every shift over the same afternoon.
  let rotation = 0;
  const uncoverable = [];
  for (let guard = 0; guard < (params.maxShifts || 400) * 4; guard++) {
    let first = -1;
    for (let i = 0; i < n; i++) {
      if (need[i] - coverage[i] > 0.34) {
        first = i;
        break;
      }
    }
    if (first === -1) break;
    const target = openMin + first * intervalMin;

    let best = null;
    for (const tpl of templates) {
      // The latest start that still reaches this interval: as late as the
      // deficit allows, so the hours land where the work is.
      const starts = startsFor(tpl);
      let chosen = null;
      for (let k = starts.length - 1; k >= 0; k--) {
        const s = starts[k];
        if (s <= target && s + tpl.spanMin > target) {
          chosen = s;
          break;
        }
      }
      if (chosen == null) continue;
      for (const s of [chosen]) {
        const cov = covFor(tpl, s);
        let gained = 0;
        for (let i = 0; i < n; i++) gained += Math.min(Math.max(0, need[i] - coverage[i]), cov[i]);
        if (gained < 0.34) continue;
        const surplus = surplusOf(cov, coverage);
        const score = gained / (Math.sqrt(surplus) + 0.5 * tpl.costHours);
        if (!best || score > best.score + 1e-9) best = { tpl, start: s, cov, score };
      }
    }
    if (!best) {
      uncoverable.push(first);
      coverage[first] = need[first];
      continue;
    }
    const breaks = placeBreaks(best.tpl, best.start, staffing, forecast, rotation);
    shifts.push({
      templateId: best.tpl.id,
      startMin: best.start,
      endMin: best.start + best.tpl.spanMin,
      paidMin: best.tpl.paidMin,
      costHours: best.tpl.costHours,
      breaks,
      cov: best.cov,
    });
    for (let i = 0; i < n; i++) coverage[i] += best.cov[i];
    rotation++;
  }

  // Trade shifts down: if a shorter shift or a later start still holds the
  // commitment, take it, so the day is not padded with hours nobody needs.
  for (let pass = 0; pass < 3; pass++) {
    let improved = false;
    for (const sh of shifts) {
      for (let i = 0; i < n; i++) coverage[i] -= sh.cov[i];
      const current = templates.find((t) => t.id === sh.templateId) || templates[0];
      let best = { tpl: current, start: sh.startMin, cov: sh.cov };
      let bestSurplus = surplusOf(sh.cov, coverage);
      for (const tpl of templates) {
        for (const s of startsFor(tpl)) {
          const cov = covFor(tpl, s);
          if (!fits(cov, coverage)) continue;
          const surplus = surplusOf(cov, coverage);
          const shorter = tpl.costHours < best.tpl.costHours - 1e-9;
          let maxAfter = 0;
          let maxBefore = 0;
          let poursIntoCovered = false;
          for (let i = 0; i < n; i++) {
            const overAfter = Math.max(0, coverage[i] + cov[i] - need[i]);
            const overBefore = Math.max(0, coverage[i] + sh.cov[i] - need[i]);
            if (overAfter > maxAfter) maxAfter = overAfter;
            if (overBefore > maxBefore) maxBefore = overBefore;
            // Never pour heads into an interval that is already over: that is
            // what pushed shifts onto the opening and closing hours.
            if (overAfter > overBefore + 0.01 && overBefore > 1) poursIntoCovered = true;
          }
          if (poursIntoCovered) continue;
          if (maxAfter > maxBefore + 0.01) continue;
          if (surplus < bestSurplus - 0.01 || (Math.abs(surplus - bestSurplus) <= 0.01 && shorter)) {
            best = { tpl, start: s, cov };
            bestSurplus = surplus;
          }
        }
      }
      for (let i = 0; i < n; i++) coverage[i] += best.cov[i];
      if (best.start !== sh.startMin || best.tpl.id !== sh.templateId) {
        improved = true;
        sh.templateId = best.tpl.id;
        sh.startMin = best.start;
        sh.endMin = best.start + best.tpl.spanMin;
        sh.paidMin = best.tpl.paidMin;
        sh.costHours = best.tpl.costHours;
        sh.cov = best.cov;
        sh.breaks = placeBreaks(best.tpl, best.start, staffing, forecast, 0);
      }
    }
    if (!improved) break;
  }

  // Remove and re-patch. Sliding shifts cannot fix an over-covered stretch, so
  // drop the shift that helps least and, only if that opens a gap, put one shift
  // back where the gap is. Repeat while it improves the worst over-coverage.
  const totalsOf = (list) => {
    const cov = new Array(n).fill(0);
    for (const s of list) for (let i = 0; i < n; i++) cov[i] += s.cov[i];
    return cov;
  };
  const paidOf = (list) => list.reduce((sum, s) => sum + s.costHours, 0);
  const maxOverOf = (cov) => {
    let worst = 0;
    for (let i = 0; i < n; i++) worst = Math.max(worst, cov[i] - need[i]);
    return worst;
  };
  const feasible = (cov) => {
    for (let i = 0; i < n; i++) if (cov[i] < need[i] - 0.34) return false;
    return true;
  };
  const bestShiftFor = (interval, cov) => {
    const target = openMin + interval * intervalMin;
    let best = null;
    for (const tpl of templates) {
      const starts = startsFor(tpl);
      let chosen = null;
      for (let k = starts.length - 1; k >= 0; k--) {
        const s = starts[k];
        if (s <= target && s + tpl.spanMin > target) {
          chosen = s;
          break;
        }
      }
      if (chosen == null) continue;
      const cand = covFor(tpl, chosen);
      let gained = 0;
      for (let i = 0; i < n; i++) gained += Math.min(Math.max(0, need[i] - cov[i]), cand[i]);
      if (gained < 0.34) continue;
      let surplus = 0;
      for (let i = 0; i < n; i++) {
        const over = Math.max(0, cov[i] + cand[i] - need[i]);
        surplus += over * over;
      }
      const score = gained / (Math.sqrt(surplus) + 0.5 * tpl.costHours);
      if (!best || score > best.score + 1e-9) best = { tpl, start: chosen, cov: cand, score };
    }
    return best;
  };
  const makeShift = (cand) => ({
    templateId: cand.tpl.id,
    startMin: cand.start,
    endMin: cand.start + cand.tpl.spanMin,
    paidMin: cand.tpl.paidMin,
    costHours: cand.tpl.costHours,
    breaks: placeBreaks(cand.tpl, cand.start, staffing, forecast, 0),
    cov: cand.cov,
  });

  for (let pass = 0; pass < 6; pass++) {
    let improved = false;
    // One attempt per shift, worst-offender first.
    const order = shifts.map((s, i) => ({ s, i })).sort((a, b) => a.s.startMin - b.s.startMin);
    for (const { s: victim } of order) {
      if (!shifts.includes(victim)) continue;
      const without = shifts.filter((x) => x !== victim);
      const cov = totalsOf(without);
      let patch = null;
      if (!feasible(cov)) {
        let gap = -1;
        for (let i = 0; i < n; i++) {
          if (cov[i] < need[i] - 0.34) {
            gap = i;
            break;
          }
        }
        if (gap === -1) continue;
        const cand = bestShiftFor(gap, cov);
        if (!cand) continue;
        patch = makeShift(cand);
      }
      const candidate = patch ? [...without, patch] : without;
      const covAfter = totalsOf(candidate);
      if (!feasible(covAfter)) continue;
      const before = { paid: paidOf(shifts), maxOver: maxOverOf(totalsOf(shifts)) };
      const after = { paid: paidOf(candidate), maxOver: maxOverOf(covAfter) };
      const better =
        after.paid < before.paid - 1e-9 || (after.maxOver < before.maxOver - 0.01 && after.paid <= before.paid + 1e-9);
      if (better) {
        shifts.length = 0;
        shifts.push(...candidate);
        improved = true;
      }
    }
    if (!improved) break;
  }
  // The coverage array must describe the shifts that survived.
  for (let i = 0; i < n; i++) coverage[i] = 0;
  for (const s of shifts) for (let i = 0; i < n; i++) coverage[i] += s.cov[i];

  // Drop shifts that no longer earn their place.
  for (let idx = shifts.length - 1; idx >= 0; idx--) {
    const sh = shifts[idx];
    for (let i = 0; i < n; i++) coverage[i] -= sh.cov[i];
    if (fits(new Array(n).fill(0), coverage)) shifts.splice(idx, 1);
    else for (let i = 0; i < n; i++) coverage[i] += sh.cov[i];
  }

  shifts.sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);

  const byStart = new Map();
  for (const s of shifts) {
    const key = `${fmtTime(s.startMin)}-${fmtTime(s.endMin)}`;
    const entry = byStart.get(key) || { label: key, startMin: s.startMin, endMin: s.endMin, count: 0, paidHours: round(s.paidMin / 60, 2) };
    entry.count++;
    byStart.set(key, entry);
  }

  return {
    shifts,
    lines: [...byStart.values()].sort((a, b) => a.startMin - b.startMin),
    coverage,
    params: { ...params },
  };
}

export function evaluatePlan(plan, staffing, forecast, params) {
  const step = forecast.intervalMin;
  const gross = staffing.perInterval.map((i) => i.grossRequired);
  const perInterval = staffing.perInterval.map((i, idx) => {
    const staffed = plan.coverage[idx];
    const sl = staffed > 0 ? serviceLevel(i.load, staffed, i.ahtSec, params.targetAnswerSec) : 0;
    return {
      ...i,
      staffed: round(staffed, 2),
      grossRequired: gross[idx],
      delta: round(staffed - gross[idx], 2),
      occupancy: round(occupancy(i.load, staffed), 3),
      sl: round(sl, 4),
    };
  });

  const totalVolume = perInterval.reduce((s, i) => s + i.volume, 0) || 1;
  const estDaySL = perInterval.reduce((s, i) => s + i.sl * i.volume, 0) / totalVolume;
  const under = perInterval.filter((i) => i.delta < -0.34);
  const over = perInterval.filter((i) => i.delta > 0.9);
  const coveredIntervals = perInterval.filter((i) => i.delta >= -0.34).length;
  const scheduledHours = plan.shifts.reduce((s, sh) => s + sh.paidMin / 60, 0);
  const requiredHours = staffing.summary.productiveHours;
  const grossHours = staffing.summary.grossHours;
  const paidHours = scheduledHours;
  const productiveFromPlan = perInterval.reduce((s, i) => s + Math.min(i.staffed, i.load) * (step / 60), 0);
  const planShrinkage = paidHours > 0 ? 1 - productiveFromPlan / paidHours : 0;
  const worst = perInterval.reduce((a, b) => (b.delta < a.delta ? b : a), perInterval[0] || {});
  const cost = params.hourlyCost > 0 ? paidHours * params.hourlyCost : 0;

  return {
    perInterval,
    metrics: {
      coveragePct: round((coveredIntervals / perInterval.length) * 100, 1),
      intervals: perInterval.length,
      underIntervals: under.map((i) => ({ time: fmtTime(i.startMin), gap: round(-i.delta, 1) })),
      overIntervals: over.map((i) => ({ time: fmtTime(i.startMin), surplus: round(i.delta, 1) })),
      estDaySL: round(estDaySL, 4),
      worstInterval: worst.startMin != null ? { time: fmtTime(worst.startMin), gap: round(worst.delta, 1), sl: worst.sl } : null,
      shiftCount: plan.shifts.length,
      scheduledHours: round(paidHours, 1),
      grossHours,
      requiredHours,
      planShrinkagePct: round(planShrinkage * 100, 1),
      overstaffHours: round(
        perInterval.reduce((s, i) => s + Math.max(0, i.delta) * (step / 60), 0),
        1,
      ),
      understaffHours: round(
        perInterval.reduce((s, i) => s + Math.max(0, -i.delta) * (step / 60), 0),
        1,
      ),
      cost: round(cost, 0),
      hourlyCost: params.hourlyCost,
    },
  };
}

export function intervalDetail(evaluation, forecast, timeStr) {
  const target = parseTime(timeStr);
  if (target == null) return null;
  const idx = evaluation.perInterval.findIndex((i) => i.startMin === target);
  if (idx < 0) return null;
  const row = evaluation.perInterval[idx];
  const before = evaluation.perInterval[idx - 1];
  const after = evaluation.perInterval[idx + 1];
  return {
    time: `${fmtTime(row.startMin)}-${fmtTime(row.endMin)}`,
    volume: row.volume,
    ahtSec: row.ahtSec,
    load: row.load,
    required: row.required,
    grossRequired: row.grossRequired,
    staffed: row.staffed,
    delta: row.delta,
    occupancy: row.occupancy,
    sl: row.sl,
    neighbours: [before, after].filter(Boolean).map((i) => ({
      time: fmtTime(i.startMin),
      volume: i.volume,
      grossRequired: i.grossRequired,
      staffed: i.staffed,
      delta: i.delta,
    })),
    note:
      row.delta < -0.34
        ? "Under-covered: shift starts or lengths leave this interval short."
        : row.delta > 0.9
          ? "Over-covered: this is the cheapest place to move or cut a shift."
          : "Covered to plan.",
  };
}

// The spreadsheet a planner scans: every half hour of the day down the side,
// one column per day, the variance in each cell.
export function coverageGrid(days, intervalMin = 30) {
  const slots = [];
  for (let m = 0; m < 1440; m += intervalMin) slots.push(m);
  return {
    slots,
    intervalMin,
    columns: days.map((d) => {
      const cells = {};
      const st = d.staffing;
      const ev = d.evaluation;
      if (st) {
        st.perInterval.forEach((i, idx) => {
          const heads = ev ? ev.perInterval[idx].staffed : 0;
          cells[i.startMin] = {
            volume: i.volume,
            aht: i.ahtSec,
            load: i.load,
            required: i.required,
            shrink: i.shrinkageAgents,
            abs: i.absenceAgents,
            commitment: i.commitment,
            heads,
            onFloor: round(heads * (1 - st.absencePct / 100), 2),
            variance: round(heads - i.commitment, 2),
          };
        });
      }
      return { label: d.label, cells };
    }),
  };
}

// ---------------------------------------------------------------- report

// ------------------------------------------------------------------ filling a gap
// Heads fall short of the commitment. Work out the ways to close the gap -
// training classes with a real ramp, overtime, or a pattern change - and say
// which one the numbers support, instead of defaulting to hiring.
export function shortfallPlan(evaluation, forecast = {}, params = {}, opts = {}) {
  const step = forecast?.intervalMin || 30;
  const perInterval = evaluation?.perInterval || [];
  const metrics = evaluation?.metrics || {};
  const short = perInterval.filter((i) => i.delta < -0.34);
  const worst = short.length ? short.reduce((a, b) => (b.delta < a.delta ? b : a)) : null;
  // A headcount the planner is told they have can be the shortfall, not just the
  // roster the plan built: "I have 40 agents against a peak requirement of 55".
  const overrideHeads = Number(opts.gapHeads) > 0 ? round(Number(opts.gapHeads), 1) : null;
  const gapHeads = overrideHeads != null ? overrideHeads : worst ? round(-worst.delta, 1) : 0;
  const gapHoursPerDay =
    Number(opts.gapHoursPerDay) > 0
      ? round(Number(opts.gapHoursPerDay), 1)
      : round(perInterval.reduce((s, i) => s + Math.max(0, -i.delta) * (step / 60), 0), 1);
  const sharePct = perInterval.length ? round((short.length / perInterval.length) * 100, 0) : 0;
  const overHours = metrics.overstaffHours || 0;
  const underHours = metrics.understaffHours || 0;

  const classSize = Math.max(1, Math.round(Number(opts.classSize) || 12));
  const classEveryWeeks = Math.max(1, Math.round(Number(opts.classEveryWeeks) || 2));
  const daysPerWeek = Math.max(1, Math.round(Number(opts.daysPerWeek) || 5));
  const hourlyCost = Number(opts.hourlyCost) || Number(params.hourlyCost) || 0;
  const overtimeMultiplier = Number(opts.overtimeMultiplier) || 1.5;
  const maxOtHoursPerAgentWeek = Number(opts.maxOtHoursPerAgentWeek) || 8;

  // ---- training classes
  const headsNeeded = Math.ceil(gapHeads);
  const classCount = headsNeeded > 0 ? Math.ceil(headsNeeded / classSize) : 0;
  const hires = classCount * classSize;
  // Week 1-2 in training at zero, then half, three quarters, full.
  const ramp = [0, 0, 0.5, 0.75, 1];
  const weeksToProductive = ramp.length;
  const schedule = [];
  if (classCount) {
    const totalWeeks = weeksToProductive + (classCount - 1) * classEveryWeeks;
    for (let w = 1; w <= totalWeeks; w++) {
      const starting = [];
      let productive = 0;
      for (let k = 0; k < classCount; k++) {
        const start = 1 + k * classEveryWeeks;
        if (start === w) starting.push(k + 1);
        const weekIn = w - start + 1;
        if (weekIn >= 1) productive += classSize * ramp[Math.min(weekIn - 1, ramp.length - 1)];
      }
      schedule.push({
        week: w,
        startingClasses: starting,
        productiveHeads: round(productive, 1),
        gapClosedPct: headsNeeded ? Math.min(100, Math.round((productive / headsNeeded) * 100)) : 0,
      });
    }
  }
  const classes = {
    classSize,
    classEveryWeeks,
    classCount,
    hires,
    headsNeeded,
    weeksToProductive,
    ramp,
    firstStartWeek: classCount ? 1 : null,
    fullyProductiveWeek: classCount ? weeksToProductive + (classCount - 1) * classEveryWeeks : null,
    schedule,
  };

  // ---- overtime
  const gapHoursPerWeek = round(gapHoursPerDay * daysPerWeek, 1);
  const otAgents = gapHoursPerWeek > 0 ? Math.ceil(gapHoursPerWeek / maxOtHoursPerAgentWeek) : 0;
  const otPerAgent = otAgents ? round(gapHoursPerWeek / otAgents, 1) : 0;
  const overtime = {
    hoursPerDay: gapHoursPerDay,
    hoursPerWeek: gapHoursPerWeek,
    agentsOnOvertime: otAgents,
    hoursPerAgentPerWeek: otPerAgent,
    maxHoursPerAgentPerWeek: maxOtHoursPerAgentWeek,
    extraCostPerWeek: hourlyCost ? round(gapHoursPerWeek * hourlyCost * (overtimeMultiplier - 1), 0) : null,
    feasible: gapHoursPerWeek > 0 && otPerAgent <= maxOtHoursPerAgentWeek,
  };

  // ---- pattern change: where the short blocks sit
  const blocks = [];
  let cur = null;
  for (const i of perInterval) {
    if (i.delta < -0.34) {
      if (!cur) {
        cur = { fromMin: i.startMin, toMin: i.endMin, gap: round(-i.delta, 1) };
        blocks.push(cur);
      } else {
        cur.toMin = i.endMin;
        cur.gap = Math.max(cur.gap, round(-i.delta, 1));
      }
    } else cur = null;
  }
  const blockList = blocks.map((b) => ({ from: fmtTime(b.fromMin), to: fmtTime(b.toMin), intervals: Math.round((b.toMin - b.fromMin) / step), worstGap: b.gap }));
  const pattern = {
    blocks: blockList,
    blockCount: blockList.length,
    sharePct,
    overHours,
    underHours,
    // The roster is long overall but short in a few places: that is shape, not size.
    shapeProblem: underHours > 0 && overHours > underHours && sharePct <= 25 && blockList.length <= 3,
  };

  // ---- the call
  let choice = "none";
  let reason = "No interval is short of its commitment, so there is nothing to fill.";
  if (short.length || overrideHeads) {
    if (pattern.shapeProblem && !overrideHeads) {
      choice = "pattern";
      reason =
        `The roster is ${overHours}h over across the day but short by ${underHours}h in ${short.length} intervals ` +
        `(${sharePct}% of the day), in ${blockList.length} block${blockList.length === 1 ? "" : "s"} ` +
        `(${blockList.map((b) => `${b.from}-${b.to}`).join(", ")}), worst ${gapHeads} heads. ` +
        `That is a shape problem, not a size problem: moving starts, breaks or a split shift covers it without a hire. ` +
        `A class of ${classSize} would add heads the day does not need and take ${weeksToProductive} weeks to produce anyone.`;
    } else if (gapHeads <= 2 || (overtime.feasible && otAgents <= 3 && gapHoursPerWeek <= 24)) {
      choice = "overtime";
      reason =
        `The shortfall is small: worst ${gapHeads} heads${worst ? ` at ${fmtTime(worst.startMin)}` : ""}, ` +
        `${gapHoursPerDay}h a day, ${gapHoursPerWeek}h a week, across ${short.length} intervals (${sharePct}% of the day). ` +
        `${otAgents} agents at ${otPerAgent}h of overtime a week closes it this week` +
        (overtime.extraCostPerWeek != null ? ` for about ${overtime.extraCostPerWeek} extra a week at ${overtimeMultiplier}x.` : ".") +
        ` A class of ${classSize} would overshoot by ${round(classSize - headsNeeded, 1)} heads and produce nobody for 2 weeks.`;
    } else {
      choice = "classes";
      reason = overrideHeads
        ? `You are ${gapHeads} heads short of the ${perInterval.reduce((a, b) => Math.max(a, b.grossRequired || 0), 0)} the peak needs: ` +
          `${gapHoursPerDay}h a day and ${gapHoursPerWeek}h a week of roster time. ` +
          `${headsNeeded} productive heads are needed, so ${classCount} class${classCount === 1 ? "" : "es"} of ${classSize}` +
          ` starting ${classEveryWeeks === 1 ? "every week" : `every ${classEveryWeeks} weeks`}, fully productive by week ${classes.fullyProductiveWeek}. ` +
          `Overtime would take ${otAgents} agents at ${otPerAgent}h each a week, which is a stopgap at best, not a fix.`
        : `The gap is structural: ${gapHeads} heads short at the peak${worst ? ` (${fmtTime(worst.startMin)})` : ""}, ` +
        `${gapHoursPerDay}h a day and ${gapHoursPerWeek}h a week, in ${short.length} of ${perInterval.length} intervals (${sharePct}% of the day). ` +
        `${headsNeeded} productive heads are needed, so ${classCount} class${classCount === 1 ? "" : "es"} of ${classSize}` +
        ` starting ${classEveryWeeks === 1 ? "every week" : `every ${classEveryWeeks} weeks`}, fully productive by week ${classes.fullyProductiveWeek}. ` +
        `Overtime would be ${otPerAgent}h per agent per week${overtime.feasible ? "" : ", past the 8h limit"}, which is a stopgap, not a fix.`;
    }
  }

  const options = [
    {
      name: "Training classes",
      verdict: choice === "classes" ? "recommended" : "not now",
      headline: classCount ? `${classCount} × ${classSize} = ${hires} hires, fully productive week ${classes.fullyProductiveWeek}` : "no class needed",
      why:
        choice === "classes"
          ? "the gap is present across the day and needs permanent heads"
          : choice === "none"
            ? "no gap to fill"
            : "adds heads the day does not need yet, and nobody is productive for 2 weeks",
    },
    {
      name: "Overtime",
      verdict: choice === "overtime" ? "recommended" : overtime.feasible ? "stopgap" : "not enough",
      headline: overtime.hoursPerWeek
        ? `${overtime.hoursPerWeek}h a week across ${overtime.agentsOnOvertime} agents (${overtime.hoursPerAgentPerWeek}h each)`
        : "nothing to cover",
      why:
        choice === "overtime"
          ? "small, local shortfall: fastest and cheapest way to close it"
          : overtime.feasible
            ? "works for a week or two, but it repeats every week and burns the team"
            : "more than 8h a week per agent, which is not sustainable",
    },
    {
      name: "Pattern change",
      verdict: choice === "pattern" ? "recommended" : pattern.shapeProblem ? "worth testing" : "not enough",
      headline: blockList.length
        ? `short in ${blockList.length} block${blockList.length === 1 ? "" : "s"}: ${blockList.map((b) => `${b.from}-${b.to}`).join(", ")}`
        : "no short blocks",
      why:
        choice === "pattern"
          ? "the day is over overall and short only in a few blocks: move the roster, do not grow it"
          : "the shortfall is spread across the day, so a different pattern cannot cover it",
    },
  ];

  return {
    gap: {
      worstHeads: gapHeads,
      worstAt: worst ? fmtTime(worst.startMin) : null,
      shortIntervals: short.length,
      intervals: perInterval.length,
      sharePct,
      hoursPerDay: gapHoursPerDay,
      hoursPerWeek: gapHoursPerWeek,
      overHours,
      underHours,
      peakRequirement: perInterval.reduce((a, b) => Math.max(a, b.grossRequired || 0), 0),
    },
    classes,
    overtime,
    pattern,
    options,
    recommendation: { choice, reason },
  };
}

// The action-plan view: intervals down the side for the full 24 hours, one column
// per day, and the variance measured against the commitment grossed up by the
// shrinkage factor the sheet uses (110% by default) - so a day that looks covered
// against the bare commitment still shows where the cushion is not there.
export function varianceGrid(days, opts = {}) {
  const intervalMin = opts.intervalMin || 30;
  const factor = Number(opts.factor) || 1.1;
  const slots = [];
  for (let m = 0; m < 1440; m += intervalMin) slots.push(m);
  const columns = (days || []).map((d) => {
    const cells = {};
    const st = d.staffing;
    const ev = d.evaluation;
    if (st) {
      st.perInterval.forEach((i, idx) => {
        const heads = ev ? ev.perInterval[idx].staffed : 0;
        const grossed = round(i.commitment * factor, 2);
        cells[i.startMin] = {
          heads,
          commitment: i.commitment,
          grossed,
          variance: round(heads - grossed, 2),
        };
      });
    }
    const all = Object.values(cells);
    const worst = all.reduce((a, b) => (b.variance < a.variance ? b : a), all[0] || { variance: 0 });
    return {
      label: d.label,
      cells,
      summary: {
        intervals: all.length,
        short: all.filter((c) => c.variance < 0).length,
        over: all.filter((c) => c.variance >= 0).length,
        varianceHours: round(all.reduce((sum, c) => sum + c.variance, 0) * (intervalMin / 60), 1),
        worst: worst.variance,
        peakShort: round(-Math.min(0, worst.variance), 1),
      },
    };
  });
  return { slots, intervalMin, factor, columns };
}

export function composeReport(state) {
  const { forecast, params, staffing, plan, evaluation } = state;
  if (!forecast || !evaluation) return "";
  const m = evaluation.metrics;
  const s = staffing.summary;
  const lines = [];
  lines.push(`# Coverage plan — ${forecast.date || "forecast day"}`);
  lines.push("");
  lines.push(
    `**Window** ${forecast.summary.openClose} at ${forecast.intervalMin}-minute intervals · ` +
      `**volume** ${forecast.summary.totalVolume} · **AHT** ${forecast.summary.avgAhtSec}s · ` +
      `**workload** ${forecast.summary.workloadHours}h`,
  );
  lines.push("");
  lines.push("## Headline");
  lines.push("");
  lines.push(
    `- Peak requirement **${evaluation.perInterval.reduce((a, b) => Math.max(a, b.grossRequired), 0)} agents** after ${s.shrinkagePct}% shrinkage.`,
  );
  lines.push(
    `- Plan: **${m.shiftCount} shifts / ${m.scheduledHours}h paid**, covering **${m.coveragePct}%** of intervals.`,
  );
  lines.push(`- Modelled day service level **${(m.estDaySL * 100).toFixed(1)}%** in ${params.targetAnswerSec}s.`);
  lines.push(
    `- Overstaffing **${m.overstaffHours}h**, understaffing **${m.understaffHours}h**` +
      (m.hourlyCost > 0 ? `, cost **${m.cost} per day**.` : "."),
  );
  // Adherence and ASA, when they have been measured: each number travels with
  // the sentence that defines it, so ASA never prints without saying it is the
  // wait across every contact offered.
  if (state.adherence) {
    lines.push("");
    lines.push("## Adherence and ASA");
    lines.push("");
    if (state.adherence.sample) {
      lines.push("_Sample day, made up to show the shape: nothing recorded has been measured yet._");
      lines.push("");
    } else if (state.adherence.source) {
      lines.push(`_Measured from ${state.adherence.source.filename} (${state.adherence.source.sheet})._`);
      lines.push("");
    }
    lines.push(`- ${state.adherence.sentence}`);
    if (state.adherence.asaSentence) lines.push(`- ${state.adherence.asaSentence} Modelled at the peak interval's on-phone requirement.`);
  }
  if (state.utilizationSentence) {
    lines.push("");
    lines.push(`- ${state.utilizationSentence}`);
  }
  lines.push("");
  lines.push("## Requirement");
  lines.push("");
  lines.push(
    `Erlang C at ${(params.targetSL * 100).toFixed(0)}% in ${params.targetAnswerSec}s with occupancy capped at ${(params.maxOccupancy * 100).toFixed(0)}%. ` +
      `On-phone requirement ${s.productiveHours}h. Planned shrinkage ${s.shrinkagePct}% (${s.shrinkageHours}h) and absence ${s.absencePct}% (${s.absenceHours}h) ` +
      `take the committed roster to ${s.grossHours}h.`,
  );
  const view = intervalView(staffing, evaluation, forecast);
  if (view.summary.underIntervals) {
    lines.push("");
    lines.push(
      `**${view.summary.underIntervals} of ${view.summary.intervals} intervals are short of the commitment**, ` +
        `worst ${view.summary.worst.time} at ${view.summary.worst.variance} heads. The day as a whole is ${view.summary.varianceHours >= 0 ? "over" : "short"} by ` +
        `${Math.abs(view.summary.varianceHours)}h of roster time.`,
    );
  } else {
    lines.push("");
    lines.push(`No interval is short of its commitment; the plan is ${view.summary.varianceHours}h over across the day.`);
  }
  const binding = Object.entries(staffing.summary.bindingCounts || {});
  if (binding.length) {
    lines.push("");
    lines.push(
      "Binding constraint by interval: " +
        binding.map(([k, v]) => `${k} ${v}`).join(", ") +
        ".",
    );
  }
  if (staffing.summary.cappedIntervals.length) {
    lines.push("");
    lines.push(
      `⚠ ${staffing.summary.cappedIntervals.length} interval(s) could not be met inside the agent cap: ${staffing.summary.cappedIntervals.join(", ")}.`,
    );
  }
  lines.push("");
  const fill = shortfallPlan(evaluation, forecast, params, state.fillOptions || {});
  if (fill.gap.shortIntervals) {
    lines.push("## Filling the gap");
    lines.push("");
    lines.push(
      `Worst shortfall **${fill.gap.worstHeads} heads at ${fill.gap.worstAt}**, ${fill.gap.hoursPerDay}h a day and ${fill.gap.hoursPerWeek}h a week, ` +
        `in ${fill.gap.shortIntervals} of ${fill.gap.intervals} intervals (${fill.gap.sharePct}% of the day). The day is ${fill.gap.overHours}h over against ${fill.gap.underHours}h short.`,
    );
    lines.push("");
    const label = { classes: "Training classes", overtime: "Overtime", pattern: "A different pattern", none: "Nothing to fill" }[fill.recommendation.choice];
    lines.push(`**Recommendation: ${label}.** ${fill.recommendation.reason}`);
    lines.push("");
    for (const o of fill.options) {
      lines.push(`- **${o.name}** (${o.verdict}): ${o.headline}. ${o.why}.`);
    }
    if (fill.classes.classCount) {
      lines.push("");
      lines.push(
        `Class plan: ${fill.classes.classCount} × ${fill.classes.classSize} = ${fill.classes.hires} hires, a new class starting ` +
          `${fill.classes.classEveryWeeks === 1 ? "every week" : `every ${fill.classes.classEveryWeeks} weeks`}, ` +
          `0% while in training for 2 weeks, then 50%, 75%, 100% — fully productive week ${fill.classes.fullyProductiveWeek}.`,
      );
      lines.push("");
      lines.push("| Week | Class starting | Productive heads | Gap closed |");
      lines.push("| --- | --- | --- | --- |");
      for (const w of fill.classes.schedule) {
        lines.push(`| ${w.week} | ${w.startingClasses.length ? `class ${w.startingClasses.join(", ")}` : "—"} | ${w.productiveHeads} | ${w.gapClosedPct}% |`);
      }
    }
    lines.push("");
  }
  lines.push("## Shift plan");
  lines.push("");
  const pattern = params.shiftLengths.map((h) => `${h}h`).join(" / ");
  lines.push(
    `Built on ${pattern} shifts at work` +
      (Array.isArray(params.startTimes) && params.startTimes.length
        ? `, starting only at ${params.startTimes.map(fmtTime).join(", ")}`
        : `, starting every ${params.startStepMin} minutes`) +
      `. A 9-hour shift is 9 hours at work: 8 hours on the phone, a 1-hour break split 15 + 15 + 30, and 8.5 paid hours.`,
  );
  lines.push("");
  lines.push("| Shift | Agents | Paid hours each |");
  lines.push("| --- | --- | --- |");
  for (const l of plan.lines) lines.push(`| ${l.label} | ${l.count} | ${l.paidHours} |`);
  lines.push("");
  if (m.underIntervals.length) {
    lines.push("## Gaps");
    lines.push("");
    lines.push(
      m.underIntervals
        .map((i) => `${i.time} short ${i.gap}`)
        .join(" · "),
    );
    lines.push("");
  }
  if (m.overIntervals.length) {
    lines.push("## Surplus");
    lines.push("");
    lines.push(m.overIntervals.map((i) => `${i.time} +${i.surplus}`).join(" · "));
    lines.push("");
  }
  if (forecast.notes && forecast.notes.length) {
    lines.push("## Forecast notes");
    lines.push("");
    for (const n of forecast.notes) lines.push(`- ${n}`);
    lines.push("");
  }
  // What the chosen pattern costs against a mixed one. A single long shift
  // cannot follow a spiky day, and the plan should say so plainly.
  if (params.shiftLengths.length === 1) {
    const ref = buildPlan(staffing, forecast, { ...params, shiftLengths: [4, 6, 8], startTimes: null });
    const refEv = evaluatePlan(ref, staffing, forecast, { ...params, shiftLengths: [4, 6, 8], startTimes: null });
    const saved = m.scheduledHours - refEv.metrics.scheduledHours;
    if (saved > m.scheduledHours * 0.05) {
      lines.push("## What the shift length costs");
      lines.push("");
      lines.push(
        `${params.shiftLengths.join("/")}h shifts cannot follow this curve: the peak needs ${Math.max(...staffing.perInterval.map((i) => i.grossRequired))} agents for a short block, ` +
          `and every shift that covers the peak also covers the quiet hours around it. The same coverage on a mixed 4/6/8h pattern takes ` +
          `**${refEv.metrics.scheduledHours}h paid instead of ${m.scheduledHours}h**, a saving of ${round(saved, 0)}h, with ` +
          `${refEv.metrics.shiftCount} shifts instead of ${m.shiftCount}. If the line of business allows part-time shifts, that is where the money is.`,
      );
      lines.push("");
    }
  }
  lines.push("## Assumptions");
  lines.push("");
  lines.push("- Erlang C (no abandonment), single skill group, forecast taken as given.");
  lines.push(`- Planned shrinkage ${s.shrinkagePct}% and unplanned absence ${s.absencePct}% are applied separately to the productive requirement.`);
  lines.push("- Breaks are placed in the calmest intervals inside each shift's break window.");
  lines.push("- Volumes and AHT are interval averages; a real forecast would carry a variance band.");
  return lines.join("\n");
}

// ---------------------------------------------------------------- sample

export function sampleForecast(intervalMin = 30) {
  const half = [
    45, 60, 95, 120, 150, 170, 185, 190, 175, 150, 160, 175, 170, 165, 160, 155, 150, 140, 135, 130, 145, 160, 170, 165, 140, 110, 80, 55,
  ];
  const aht = [310, 315, 320, 325, 330, 335, 340, 335, 330, 320, 315, 310, 305, 300, 305, 310, 315, 320, 315, 310, 305, 300, 305, 310, 315, 320, 325, 320];
  const rows = half.map((volume, i) => ({
    startMin: 8 * 60 + i * 30,
    volume: intervalMin === 60 ? volume * 2 : volume,
    ahtSec: aht[i],
  }));
  return {
    date: "sample day (support line)",
    openMin: 8 * 60,
    closeMin: 8 * 60 + rows.length * 30,
    intervalMin: 30,
    rows,
  };
}
