import { AREAS } from './checks.js';

export const WEIGHTS = { high: 6, medium: 3, low: 1 };
const AREA_CAP = 15;

/**
 * 100 minus penalties. Each area can cost at most AREA_CAP points so one noisy
 * area can't sink the score, and penalties are scaled by sqrt(repo count) so a
 * large org isn't punished just for being large.
 */
export function score(findings, { repoCount = 1, skippedAreas = [] } = {}) {
  const scale = Math.max(1, Math.sqrt(repoCount));
  const areas = {};
  let total = 100;
  for (const area of AREAS) {
    const list = findings.filter((f) => f.area === area);
    const raw = list.reduce((sum, f) => sum + WEIGHTS[f.severity], 0);
    const penalty = Math.min(AREA_CAP, raw / scale);
    total -= penalty;
    areas[area] = {
      score: Math.round(100 * (1 - penalty / AREA_CAP)),
      count: list.length,
      high: list.filter((f) => f.severity === 'high').length,
      skipped: skippedAreas.includes(area),
    };
  }
  const value = Math.max(0, Math.round(total));
  return { value, grade: grade(value), diagnosis: diagnosis(value), areas };
}

export function grade(v) {
  if (v >= 90) return 'A';
  if (v >= 80) return 'B';
  if (v >= 70) return 'C';
  if (v >= 55) return 'D';
  return 'F';
}

export function diagnosis(v) {
  if (v >= 90) return 'Healthy. A little housekeeping and you are done.';
  if (v >= 80) return 'Mostly healthy, with a few things worth a look.';
  if (v >= 70) return 'Needs attention. Clutter is starting to hide real problems.';
  if (v >= 55) return 'Unhealthy. Plan a cleanup session.';
  return 'Critical. Start with the high severity findings.';
}
