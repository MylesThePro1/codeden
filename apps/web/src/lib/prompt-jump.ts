/** Find indices of items in `items` whose text contains `query` (case-insensitive). */
export function promptJumpMatches<T extends { text: string }>(
  items: readonly T[],
  query: string,
): number[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: number[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item && item.text.toLowerCase().includes(q)) out.push(i);
  }
  return out;
}

/** Cycle to the next match index after `current` (wraps). */
export function nextPromptJumpIndex(
  matches: readonly number[],
  current: number | null,
): number | null {
  if (matches.length === 0) return null;
  const first = matches[0];
  if (first === undefined) return null;
  if (current === null) return first;
  const pos = matches.findIndex((m) => m > current);
  const next = pos === -1 ? first : matches[pos];
  return next === undefined ? null : next;
}
