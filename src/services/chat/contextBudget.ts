/** Local-only budget preference. Estimates are not server tokenizer counts. */
export const contextBudgetOptions = [50000, 100000, 150000, 200000, 0] as const
const key = 'chat-demo:context-budget'
export const getContextBudget = (): number => {
  try {
    const raw = localStorage.getItem(key)
    const n = raw === null ? 150000 : Number(raw)
    return contextBudgetOptions.some((v) => v === n) ? n : 150000
  } catch { return 150000 }
}
export const setContextBudget = (n: number) => {
  if (contextBudgetOptions.some((v) => v === n)) {
    try { localStorage.setItem(key, String(n)) } catch { /* storage unavailable */ }
  }
}
/** Conservative text estimate using UTF-8 bytes; attachments may cost more server-side. */
export const estimateContext = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value) ?? '').length + 16

/** Keep whole recent rounds. Move the cutoff in batches to avoid shifting cache prefixes every turn. */
export function selectRecentRounds<T>(rounds: T[], costs: number[], budget: number): T[] {
  if (budget <= 0) { return [] }
  const total = costs.reduce((a, b) => a + b, 0)
  if (total <= budget) { return rounds }
  const batch = Math.max(1, Math.floor(budget / 10))
  const discard = Math.ceil((total - budget) / batch) * batch
  let removed = 0
  let i = 0
    while (i < rounds.length && removed < discard) { removed += costs[i++] }
  return rounds.slice(i)
}
