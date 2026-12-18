import {
  AST_NODE_TYPES,
  parse,
  simpleTraverse,
  type TSESTree,
} from '@typescript-eslint/typescript-estree'

/**
 * Builds a comparison key from the tokens of a source text, optionally ignoring
 * the order of union members. Text that cannot be tokenized is keyed by its raw
 * source.
 * @internal
 */
export function tokenKey(
  text: string,
  wrap: (text: string) => string,
  sortUnions = false,
): string {
  try {
    const source = wrap(text)
    const ast = parse(source, { tokens: true, range: sortUnions })
    if (ast.tokens) {
      const tokens =
        sortUnions && text.includes('|')
          ? unionTokenTexts(source, ast, ast.tokens)
          : ast.tokens.map(({ range: [start, end] }) =>
              source.slice(start, end),
            )
      return `tokens ${JSON.stringify(tokens)}`
    }
  } catch {
    // Keep the original text when it cannot be tokenized in this context.
  }
  return `source ${text}`
}

function unionTokenTexts(
  source: string,
  ast: TSESTree.Program,
  tokens: TSESTree.Token[],
): string[] {
  const unions: TSESTree.TSUnionType[] = []
  simpleTraverse(ast, {
    enter(node) {
      if (node.type === AST_NODE_TYPES.TSUnionType) unions.push(node)
    },
  })
  const indices = new Map(tokens.map((token, index) => [token.range[0], index]))
  const replacements = new Map<number, { end: number; text: string }>()

  function render(start: number, end: number): string[] {
    const texts: string[] = []
    for (
      let i = indices.get(start);
      i !== undefined && i < tokens.length;
      i++
    ) {
      const {
        range: [left, right],
      } = tokens[i]!
      if (left >= end) break
      const replacement = replacements.get(left)
      if (replacement && replacement.end <= end) {
        texts.push(replacement.text)
        while (tokens[i + 1] && tokens[i + 1]!.range[0] < replacement.end) i++
      } else {
        texts.push(source.slice(left, right))
      }
    }
    return texts
  }

  // Traverse from the innermost unions so a constituent can include another union.
  for (const union of unions.reverse()) {
    const members = union.types
      .map(({ range: [start, end] }) => JSON.stringify(render(start, end)))
      .sort()
    replacements.set(union.range[0], {
      end: union.range[1],
      text: `union ${JSON.stringify(members)}`,
    })
  }
  return render(tokens[0]?.range[0] ?? 0, source.length)
}

/**
 * Ignores trivia while preserving the source text of literals and other tokens.
 * @internal
 */
export function sameTokens(
  before: string,
  after: string,
  wrap: (text: string) => string,
): boolean {
  return before === after || tokenKey(before, wrap) === tokenKey(after, wrap)
}
