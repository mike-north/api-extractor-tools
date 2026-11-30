import type * as ts from 'typescript'

/**
 * Compares types alongside the original member syntax. Checker display strings
 * can retain a type alias's name, so also record the definitions behind named
 * type references. A missing definition leaves the comparison undecided.
 */
export function createMemberTypeResolver(
  checker: ts.TypeChecker,
  tsModule: typeof ts,
) {
  const flags =
    tsModule.TypeFormatFlags.NoTruncation | tsModule.TypeFormatFlags.InTypeAlias
  const printer = tsModule.createPrinter({ removeComments: true })
  const printed = new WeakMap<ts.Declaration, string>()

  function declarationText(declaration: ts.Declaration): string {
    let text = printed.get(declaration)
    if (text === undefined) {
      text = printer.printNode(
        tsModule.EmitHint.Unspecified,
        declaration,
        declaration.getSourceFile(),
      )
      printed.set(declaration, text)
    }
    return text
  }

  // Inference can introduce named or structural types with no written
  // reference to check. Only accept inferred types with intrinsic identities.
  function isIntrinsic(type: ts.Type): boolean {
    if (type.isUnion()) return type.types.every(isIntrinsic)
    const kinds = tsModule.TypeFlags
    return (
      (type.flags &
        (kinds.String |
          kinds.Number |
          kinds.Boolean |
          kinds.BigInt |
          kinds.ESSymbol |
          kinds.StringLiteral |
          kinds.NumberLiteral |
          kinds.BooleanLiteral |
          kinds.BigIntLiteral |
          kinds.Void |
          kinds.Undefined |
          kinds.Null |
          kinds.Never |
          kinds.Unknown)) !==
      0
    )
  }

  return (declaration: ts.Declaration): string | undefined => {
    let resolved: string
    if (tsModule.isEnumMember(declaration)) {
      const value = checker.getConstantValue(declaration)
      return value === undefined ? undefined : JSON.stringify(value)
    }
    if (tsModule.isFunctionLike(declaration)) {
      const signature = checker.getSignatureFromDeclaration(declaration)
      if (!signature) return undefined
      const result = checker.getReturnTypeOfSignature(signature)
      if (
        (!tsModule.isSetAccessorDeclaration(declaration) &&
          !declaration.type &&
          !isIntrinsic(result)) ||
        declaration.parameters.some(
          (parameter) =>
            !parameter.type &&
            !isIntrinsic(checker.getTypeAtLocation(parameter)),
        )
      ) {
        return undefined
      }
      resolved = checker.signatureToString(signature, undefined, flags)
    } else if (
      tsModule.isPropertyDeclaration(declaration) ||
      tsModule.isPropertySignature(declaration)
    ) {
      const type = checker.getTypeAtLocation(declaration)
      if (!declaration.type && !isIntrinsic(type)) return undefined
      resolved = checker.typeToString(type, undefined, flags)
    } else {
      return undefined
    }

    const references: Array<string | number> = []
    const visited = new Map<ts.Declaration, number>()
    function check(node: ts.Node): true | undefined {
      if (
        tsModule.isTypeQueryNode(node) ||
        tsModule.isImportTypeNode(node) ||
        tsModule.isThisTypeNode(node)
      ) {
        return true
      }
      if (tsModule.isTypeReferenceNode(node)) {
        const symbol = checker.getSymbolAtLocation(node.typeName)
        const declarations = symbol?.getDeclarations()
        const target = declarations?.[0]
        if (
          declarations?.length !== 1 ||
          !target ||
          (checker.getTypeAtLocation(node).flags & tsModule.TypeFlags.Any) !==
            0 ||
          (!tsModule.isTypeAliasDeclaration(target) &&
            !tsModule.isTypeParameterDeclaration(target))
        ) {
          return true
        }
        const known = visited.get(target)
        if (known === undefined) {
          visited.set(target, visited.size)
          references.push(declarationText(target))
          if (tsModule.forEachChild(target, check)) return true
        } else {
          references.push(known)
        }
      }
      return tsModule.forEachChild(node, check)
    }

    if (check(declaration)) return undefined
    return JSON.stringify([resolved, references])
  }
}
