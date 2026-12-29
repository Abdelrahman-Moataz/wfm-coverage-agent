// Erlang C staffing math.
// All loads are in erlangs (offered work hours per interval hour).

export function erlangB(load, agents) {
  if (agents <= 0) return 1;
  let b = 1;
  for (let i = 1; i <= agents; i++) b = (load * b) / (i + load * b);
  return b;
}

export function erlangC(load, agents) {
  if (agents <= 0) return 1;
  if (load <= 0) return 0;
  if (agents <= load) return 1;
  const b = erlangB(load, agents);
  const rho = load / agents;
  const c = b / (1 - rho * (1 - b));
  return Math.min(1, Math.max(0, c));
}

// Probability an interaction is answered within targetSec seconds.
export function serviceLevel(load, agents, ahtSec, targetSec) {
  if (load <= 0) return 1;
  if (agents <= 0) return 0;
  if (agents <= load) return 0;
  const c = erlangC(load, agents);
  const speedup = Math.exp(-((agents - load) * targetSec) / Math.max(1, ahtSec));
  return Math.min(1, Math.max(0, 1 - c * speedup));
}

export function occupancy(load, agents) {
  if (agents <= 0) return load > 0 ? 1 : 0;
  return load / agents;
}

// Smallest headcount that meets the service-level target while keeping
// occupancy at or under the cap. Returns the binding constraint too.
export function requiredAgents({
  load,
  ahtSec,
  targetSec,
  targetSL = 0.8,
  maxOccupancy = 0.85,
  minAgents = 1,
  maxAgents = 400,
}) {
  if (!(load > 0)) {
    return { agents: 0, sl: 1, occupancy: 0, binding: "none", capped: false };
  }
  const start = Math.max(minAgents, 1);
  for (let n = start; n <= maxAgents; n++) {
    const occ = occupancy(load, n);
    if (occ > maxOccupancy) continue;
    const sl = serviceLevel(load, n, ahtSec, targetSec);
    if (sl >= targetSL) {
      const binding = occupancy(load, n - 1) > maxOccupancy ? "occupancy" : "service level";
      return { agents: n, sl, occupancy: occ, binding, capped: false };
    }
  }
  const n = maxAgents;
  return {
    agents: n,
    sl: serviceLevel(load, n, ahtSec, targetSec),
    occupancy: occupancy(load, n),
    binding: "capped",
    capped: true,
  };
}
