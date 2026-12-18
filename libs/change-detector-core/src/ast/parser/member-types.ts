import type * as ts from 'typescript'

/**
 * Resolves the signatures and named type references of an entire declaration.
 * @internal
 */
export function createDeclarationTypeResolver(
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

  // Compound inferred types can contain named references absent from the syntax.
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

  function signatureText(declaration: ts.SignatureDeclaration) {
    const signature = checker.getSignatureFromDeclaration(declaration)
    if (!signature) return undefined
    if (
      (!tsModule.isSetAccessorDeclaration(declaration) &&
        !tsModule.isConstructorDeclaration(declaration) &&
        !declaration.type &&
        !isIntrinsic(checker.getReturnTypeOfSignature(signature))) ||
      declaration.parameters.some(
        (parameter) =>
          !parameter.type && !isIntrinsic(checker.getTypeAtLocation(parameter)),
      )
    ) {
      return undefined
    }
    return checker.signatureToString(signature, undefined, flags)
  }

  function isSeparateDeclaration(node: ts.Node) {
    if (
      tsModule.isClassDeclaration(node) ||
      tsModule.isInterfaceDeclaration(node) ||
      tsModule.isEnumDeclaration(node) ||
      tsModule.isModuleDeclaration(node)
    ) {
      const symbol = node.name && checker.getSymbolAtLocation(node.name)
      return symbol?.getDeclarations()?.length === 1
    }
    return true
  }

  return (declaration: ts.Declaration): string | undefined => {
    const types: Array<string | number> = []
    const visited = new Map<ts.Declaration, number>()
    function check(node: ts.Node): true | undefined {
      if (
        !isSeparateDeclaration(node) ||
        tsModule.isTypeQueryNode(node) ||
        tsModule.isImportTypeNode(node) ||
        tsModule.isThisTypeNode(node) ||
        tsModule.isHeritageClause(node) ||
        tsModule.isImportDeclaration(node) ||
        tsModule.isImportEqualsDeclaration(node) ||
        tsModule.isExportAssignment(node) ||
        (tsModule.isExportDeclaration(node) && node.moduleSpecifier)
      ) {
        return true
      }
      if (tsModule.isExportSpecifier(node)) {
        const targets = checker
          .getExportSpecifierLocalTargetSymbol(node)
          ?.getDeclarations()
        // A local export can point outside the member list being compared.
        if (
          !targets?.length ||
          targets.some(
            (target) =>
              target.getSourceFile() !== declaration.getSourceFile() ||
              target.pos < declaration.pos ||
              target.end > declaration.end,
          )
        ) {
          return true
        }
      }
      if (tsModule.isFunctionLike(node)) {
        const signature = signatureText(node)
        if (signature === undefined) return true
        types.push(signature)
      } else if (
        tsModule.isPropertyDeclaration(node) ||
        tsModule.isPropertySignature(node) ||
        tsModule.isVariableDeclaration(node)
      ) {
        const type = checker.getTypeAtLocation(node)
        if (!node.type && !isIntrinsic(type)) return true
        types.push(checker.typeToString(type, undefined, flags))
      } else if (tsModule.isEnumMember(node)) {
        const value = checker.getConstantValue(node)
        if (value === undefined) return true
        types.push(value)
      } else if (tsModule.isTypeReferenceNode(node)) {
        // The checker may display an alias by name, so compare its definition too.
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
          types.push(declarationText(target))
          if (tsModule.forEachChild(target, check)) return true
        } else {
          types.push(known)
        }
      }
      return tsModule.forEachChild(node, check)
    }
    return check(declaration) ? undefined : JSON.stringify(types)
  }
}
