export function isCorrect(question, choiceIds) {
  const correct = question.options.filter((o) => o.correct).map((o) => o.id);
  if (!Array.isArray(choiceIds) || choiceIds.length !== correct.length) return false;
  const chosen = new Set(choiceIds);
  return chosen.size === correct.length && correct.every((id) => chosen.has(id));
}

/**
 * Correct answers earn the full points, or with the speed bonus between half and all of
 * them, scaled by how much time was left. A correct answer never earns less than half,
 * so a careful player is not punished as harshly as a wrong one.
 */
export function scoreAnswer({ correct, points, speedBonus, remainingMs, limitMs }) {
  if (!correct) return 0;
  if (!speedBonus || !(limitMs > 0)) return points;
  const fraction = Math.min(1, Math.max(0, remainingMs / limitMs));
  return Math.round(points * (0.5 + 0.5 * fraction));
}

/** Standard competition ranking: equal scores share a rank and the next rank is skipped. */
export function rankPlayers(players) {
  const sorted = [...players].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  let rank = 0;
  let prevScore = null;
  return sorted.map((p, i) => {
    if (p.score !== prevScore) {
      rank = i + 1;
      prevScore = p.score;
    }
    return { ...p, rank };
  });
}
