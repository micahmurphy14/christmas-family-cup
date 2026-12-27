export function normalizeGuess(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\b(a|an|the|to|of|for|and|my|our)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const prev = new Array(cols);
  const curr = new Array(cols);
  for (let j = 0; j < cols; j += 1) prev[j] = j;
  for (let i = 1; i < rows; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j < cols; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j < cols; j += 1) prev[j] = curr[j];
  }
  return prev[b.length];
}

function similarity(guess, candidate) {
  if (!guess || !candidate) return 0;
  if (guess === candidate) return 1;
  const shorter = guess.length <= candidate.length ? guess : candidate;
  const longer = guess.length <= candidate.length ? candidate : guess;
  if (shorter.length >= 4 && longer.includes(shorter)) {
    const ratio = shorter.length / longer.length;
    if (ratio >= 0.5) return 0.9;
  }
  const gTokens = new Set(guess.split(" ").filter(Boolean));
  const cTokens = new Set(candidate.split(" ").filter(Boolean));
  if (gTokens.size && cTokens.size) {
    let overlap = 0;
    for (const token of gTokens) {
      if (cTokens.has(token)) overlap += 1;
    }
    const jaccard = overlap / new Set([...gTokens, ...cTokens]).size;
    if (jaccard >= 0.8) return 0.86;
  }
  const dist = levenshtein(guess, candidate);
  const maxLen = Math.max(guess.length, candidate.length);
  const ratio = 1 - dist / maxLen;
  if (maxLen <= 5 && dist <= 1) return 0.84;
  if (maxLen <= 10 && dist <= 2) return Math.max(ratio, 0.78);
  return ratio;
}

export function findFeudMatch(guess, answers, revealedIndexes) {
  const normalized = normalizeGuess(guess);
  if (normalized.length < 2) return -1;
  const revealed = new Set(revealedIndexes || []);
  let bestIndex = -1;
  let bestScore = 0;
  answers.forEach((answer, index) => {
    if (revealed.has(index)) return;
    const candidates = [answer.text, ...(answer.aliases || [])].map(normalizeGuess);
    for (const candidate of candidates) {
      const score = similarity(normalized, candidate);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    }
  });
  return bestScore >= 0.74 ? bestIndex : -1;
}
