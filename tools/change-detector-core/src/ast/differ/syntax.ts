import { parse } from '@typescript-eslint/typescript-estree'

export function tokenKey(text: string, wrap: (text: string) => string): string {
  try {
    const source = wrap(text)
    const tokens = parse(source, { tokens: true }).tokens?.map(
      ({ range: [start, end] }) => source.slice(start, end),
    )
    if (tokens) return `tokens ${JSON.stringify(tokens)}`
  } catch {
    // Keep the original text when it cannot be tokenized in this context.
  }
  return `source ${text}`
}

/** Ignores trivia while preserving the source text of literals and other tokens. */
export function sameTokens(
  before: string,
  after: string,
  wrap: (text: string) => string,
): boolean {
  return before === after || tokenKey(before, wrap) === tokenKey(after, wrap)
}
