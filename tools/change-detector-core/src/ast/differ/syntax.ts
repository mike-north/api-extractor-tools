import { parse } from '@typescript-eslint/typescript-estree'

/** Ignores trivia while preserving the source text of literals and other tokens. */
export function sameTokens(
  before: string,
  after: string,
  wrap: (text: string) => string,
): boolean {
  if (before === after) return true
  function tokens(text: string) {
    const source = wrap(text)
    return parse(source, { tokens: true }).tokens?.map(
      ({ range: [start, end] }) => source.slice(start, end),
    )
  }
  try {
    const left = tokens(before)
    const right = tokens(after)
    return (
      left !== undefined &&
      right !== undefined &&
      left.length === right.length &&
      left.every((token, i) => token === right[i])
    )
  } catch {
    return false
  }
}
