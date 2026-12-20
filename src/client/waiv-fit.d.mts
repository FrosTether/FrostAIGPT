export type Pair = { q: string, a: string }
export function fit(rows: Pair[]): {
  predict(input: string): { row: Pair, score: number, exact: boolean } | null
}
export const MAX: number
export function parse(data: string): Pair[]
export function validate(rows: unknown): Pair[]
export function key(s: string): string
