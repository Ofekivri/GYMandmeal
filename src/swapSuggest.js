// Suggested replacements for "החלפת תרגיל" (PSY-124): library exercises for
// the same precise muscle first, then the same muscle group. Within each,
// the ones the trainee has done come first, most often first, then the rest
// in library order. Exercises already in the workout are never suggested.
// An exercise that isn't in the library has no known muscle: no suggestions.
import { EXERCISES, findExercise, libraryKey } from './exerciseLibrary.js';

// The library entry a name stands for, or the name itself, as one key, so an
// alias ("בנץ׳ פרס") and its library name count as the same exercise.
const exerciseKey = name => findExercise(name)?.name || libraryKey(name);

// name: the exercise being swapped. workoutNames: every exercise in the
// session (including it). logs: the trainee's recent logs (newest first).
// Returns [{ name, count }], name in the trainee's own spelling if they've
// logged it under an alias.
export function suggestSwaps(name, workoutNames, logs, limit = 4) {
  const lib = findExercise(name);
  if (!lib) return [];
  const taken = new Set(workoutNames.map(exerciseKey));

  // How many logs each library exercise appears in, and the spelling used.
  const count = new Map(), spelling = new Map();
  for (const log of logs || []) {
    const inLog = new Set();
    for (const ex of log.exercises || []) {
      const entry = ex.sets?.length ? findExercise(ex.name) : null;
      if (!entry || inLog.has(entry.name)) continue;
      inLog.add(entry.name);
      count.set(entry.name, (count.get(entry.name) || 0) + 1);
      if (!spelling.has(entry.name)) spelling.set(entry.name, ex.name.trim().replace(/\s+/g, ' '));
    }
  }

  return EXERCISES
    .map((ex, i) => ({ ex, i, tier: ex.muscle === lib.muscle ? 0 : ex.group === lib.group ? 1 : 2, n: count.get(ex.name) || 0 }))
    .filter(c => c.tier < 2 && !taken.has(c.ex.name))
    .sort((a, b) => a.tier - b.tier || (b.n > 0) - (a.n > 0) || b.n - a.n || a.i - b.i)
    .slice(0, limit)
    .map(c => ({ name: spelling.get(c.ex.name) || c.ex.name, count: c.n }));
}
