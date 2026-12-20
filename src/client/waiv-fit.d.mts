export type Pair = { q: string, a: string }
export function fit(rows: Pair[]): {
  predict(input: string): { row: Pair, score: number, exact: boolean } | null
}
