// evaluator.js — 7-card Texas Hold'em hand evaluation (best 5 of 7).
// Result: { category: 0..8, tiebreak: [n...], name: string, best5: [card...] }
// Categories: 8 straight flush, 7 four of a kind, 6 full house, 5 flush,
// 4 straight, 3 three of a kind, 2 two pair, 1 one pair, 0 high card.
// compare(a, b) > 0 means a wins, < 0 means b wins, 0 = exact tie.

const CATEGORY_NAMES = [
  'High Card', 'One Pair', 'Two Pair', 'Three of a Kind', 'Straight',
  'Flush', 'Full House', 'Four of a Kind', 'Straight Flush',
];

function rankName(r) {
  return { 14: 'Ace', 13: 'King', 12: 'Queen', 11: 'Jack' }[r] || String(r);
}

function handName(ev) {
  const t = ev.tiebreak;
  switch (ev.category) {
    case 8: return t[0] === 14 ? 'Royal Flush' : `Straight Flush, ${rankName(t[0])} high`;
    case 7: return `Four of a Kind, ${rankName(t[0])}s`;
    case 6: return `Full House, ${rankName(t[0])}s over ${rankName(t[1])}s`;
    case 5: return `Flush, ${rankName(t[0])} high`;
    case 4: return `Straight, ${rankName(t[0])} high`;
    case 3: return `Three of a Kind, ${rankName(t[0])}s`;
    case 2: return `Two Pair, ${rankName(t[0])}s and ${rankName(t[1])}s`;
    case 1: return `One Pair, ${rankName(t[0])}s`;
    default: return `High Card, ${rankName(t[0])}`;
  }
}

// Evaluate exactly 5 cards.
function evaluate5(cards) {
  const ranks = cards.map((c) => c.r).sort((a, b) => b - a);
  const flush = cards.every((c) => c.s === cards[0].s);

  // Straight detection (incl. wheel A-2-3-4-5).
  let straightHigh = 0;
  const uniq = [...new Set(ranks)];
  if (uniq.length === 5) {
    if (uniq[0] - uniq[4] === 4) straightHigh = uniq[0];
    else if (uniq[0] === 14 && uniq[1] === 5 && uniq[2] === 4 && uniq[3] === 3 && uniq[4] === 2) straightHigh = 5;
  }

  // Rank groups, e.g. [[14,14],[9,9,9]] -> counts sorted by count desc, rank desc.
  const counts = {};
  for (const r of ranks) counts[r] = (counts[r] || 0) + 1;
  const groups = Object.entries(counts)
    .map(([r, n]) => [Number(r), n])
    .sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const kickers = (exclude) => ranks.filter((r) => !exclude.includes(r));

  if (straightHigh && flush) return { category: 8, tiebreak: [straightHigh] };
  if (groups[0][1] === 4) return { category: 7, tiebreak: [groups[0][0], kickers([groups[0][0]])[0]] };
  if (groups[0][1] === 3 && groups[1][1] === 2) return { category: 6, tiebreak: [groups[0][0], groups[1][0]] };
  if (flush) return { category: 5, tiebreak: ranks };
  if (straightHigh) return { category: 4, tiebreak: [straightHigh] };
  if (groups[0][1] === 3) return { category: 3, tiebreak: [groups[0][0], ...kickers([groups[0][0]])] };
  if (groups[0][1] === 2 && groups[1][1] === 2) {
    const pairRanks = [groups[0][0], groups[1][0]].sort((a, b) => b - a);
    return { category: 2, tiebreak: [...pairRanks, kickers(pairRanks)[0]] };
  }
  if (groups[0][1] === 2) return { category: 1, tiebreak: [groups[0][0], ...kickers([groups[0][0]])] };
  return { category: 0, tiebreak: ranks };
}

// Best 5 of 7 cards (21 combinations).
function evaluate7(cards) {
  let best = null;
  let best5 = null;
  for (let a = 0; a < 7; a++) for (let b = a + 1; b < 7; b++) {
    const five = cards.filter((_, i) => i !== a && i !== b);
    const ev = evaluate5(five);
    if (!best || compare(ev, best) > 0) { best = ev; best5 = five; }
  }
  return { ...best, name: handName(best), best5 };
}

function compare(a, b) {
  if (a.category !== b.category) return a.category - b.category;
  const n = Math.max(a.tiebreak.length, b.tiebreak.length);
  for (let i = 0; i < n; i++) {
    const d = (a.tiebreak[i] || 0) - (b.tiebreak[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

module.exports = { evaluate5, evaluate7, compare, CATEGORY_NAMES };
