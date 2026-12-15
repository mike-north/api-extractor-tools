/**
 * Extraction functions for parameters, type parameters, signatures, and type info.
 */

import { AST_NODE_TYPES } from '@typescript-eslint/typescript-estree'
import type { TSESTree } from '@typescript-eslint/typescript-estree'
import type {
  TypeInfo,
  ParameterInfo,
  TypeParameterInfo,
  SignatureInfo,
  PropertyInfo,
} from '../types.js'
import { toSourceRange, getNodeText } from './source-location.js'

/**
 * Extracts parameter information from a function parameter.
 */
function extractParameterInfo(
  source: string,
  param: TSESTree.Parameter,
  index: number,
): ParameterInfo {
  const parameter =
    param.type === AST_NODE_TYPES.TSParameterProperty ? param.parameter : param
  const pattern =
    parameter.type === AST_NODE_TYPES.AssignmentPattern
      ? parameter.left
      : parameter
  const rest = pattern.type === AST_NODE_TYPES.RestElement
  const binding = rest ? pattern.argument : pattern
  const annotation = parameter.typeAnnotation ?? pattern.typeAnnotation
  const name =
    binding.type === AST_NODE_TYPES.Identifier ? binding.name : `arg${index}`

  return {
    name,
    normalizedName: name === 'this' ? name : `arg${index}`,
    type: annotation ? getNodeText(source, annotation.typeAnnotation) : 'any',
    optional:
      parameter.type === AST_NODE_TYPES.AssignmentPattern || parameter.optional,
    rest,
    defaultValue:
      parameter.type === AST_NODE_TYPES.AssignmentPattern
        ? getNodeText(source, parameter.right)
        : undefined,
    location: toSourceRange(param),
  }
}

/**
 * Extracts type parameter information.
 */
function extractTypeParameterInfo(
  source: string,
  param: TSESTree.TSTypeParameter,
  index: number,
): TypeParameterInfo {
  const name = param.name.name
  let constraint: string | undefined
  let defaultType: string | undefined

  if (param.constraint) {
    constraint = getNodeText(source, param.constraint)
  }
  if (param.default) {
    defaultType = getNodeText(source, param.default)
  }

  return {
    name,
    normalizedName: `T${index}`,
    variance: param.in
      ? param.out
        ? 'in-out'
        : 'in'
      : param.out
        ? 'out'
        : undefined,
    constraint,
    default: defaultType,
    location: toSourceRange(param),
  }
}

/**
 * Extracts signature information from a function-like node.
 * @internal
 */
export function extractSignatureInfo(
  source: string,
  node:
    | TSESTree.FunctionDeclaration
    | TSESTree.TSDeclareFunction
    | TSESTree.TSMethodSignature
    | TSESTree.TSCallSignatureDeclaration
    | TSESTree.TSConstructSignatureDeclaration
    | TSESTree.MethodDefinition
    | TSESTree.ArrowFunctionExpression
    | TSESTree.FunctionExpression
    | TSESTree.TSEmptyBodyFunctionExpression,
): SignatureInfo {
  const parameters: ParameterInfo[] = []

  const declarations =
    'typeParameters' in node ? (node.typeParameters?.params ?? []) : []
  const typeParameters = declarations.map((param, index) =>
    extractTypeParameterInfo(source, param, index),
  )

  // Extract parameters
  const params = 'params' in node ? node.params : []
  for (let i = 0; i < params.length; i++) {
    parameters.push(extractParameterInfo(source, params[i]!, i))
  }

  // Extract return type
  const annotation =
    'returnType' in node ? node.returnType?.typeAnnotation : undefined
  const returnType = annotation ? getNodeText(source, annotation) : 'any'
  let normalizedReturnType = returnType
  if (
    annotation?.type === AST_NODE_TYPES.TSTypePredicate &&
    annotation.parameterName.type === AST_NODE_TYPES.Identifier
  ) {
    const name = annotation.parameterName
    const parameter = parameters.find(
      (parameter) => parameter.name === name.name,
    )
    if (parameter) {
      const start = annotation.range[0]
      normalizedReturnType =
        returnType.slice(0, name.range[0] - start) +
        parameter.normalizedName +
        returnType.slice(name.range[1] - start)
    }
  }

  // Build normalized signature
  const typeParamStr =
    typeParameters.length > 0
      ? `<${typeParameters
          .map((tp, i) => {
            let s = declarations[i]?.const
              ? `const ${tp.normalizedName}`
              : tp.normalizedName
            if (tp.constraint) s += ` extends ${tp.constraint}`
            if (tp.default) s += ` = ${tp.default}`
            return s
          })
          .join(', ')}>`
      : ''

  const paramStr = parameters
    .map((p) => {
      const prefix = p.rest ? '...' : ''
      const suffix = p.optional ? '?' : ''
      return `${prefix}${p.normalizedName}${suffix}: ${p.type}`
    })
    .join(', ')

  const normalized = `${typeParamStr}(${paramStr}): ${normalizedReturnType}`

  return {
    typeParameters,
    parameters,
    returnType,
    normalized,
    location: toSourceRange(node),
  }
}

/**
 * Extracts basic type information from an AST node (without TypeChecker).
 * @internal
 */
export function extractBasicTypeInfo(
  source: string,
  node: TSESTree.Node,
): TypeInfo {
  const raw = getNodeText(source, node)

  switch (node.type) {
    case AST_NODE_TYPES.FunctionDeclaration:
    case AST_NODE_TYPES.TSDeclareFunction: {
      const sig = extractSignatureInfo(source, node)
      return {
        signature: sig.normalized,
        raw,
        callSignatures: [sig],
        typeParameters:
          sig.typeParameters.length > 0 ? sig.typeParameters : undefined,
      }
    }

    case AST_NODE_TYPES.TSInterfaceDeclaration: {
      const properties: PropertyInfo[] = []
      const callSignatures: SignatureInfo[] = []
      const constructSignatures: SignatureInfo[] = []
      let stringIndexType: string | undefined
      let numberIndexType: string | undefined

      for (const member of node.body.body) {
        if (member.type === AST_NODE_TYPES.TSPropertySignature) {
          const name =
            member.key.type === AST_NODE_TYPES.Identifier
              ? member.key.name
              : getNodeText(source, member.key)
          properties.push({
            name,
            type: member.typeAnnotation
              ? getNodeText(source, member.typeAnnotation.typeAnnotation)
              : 'any',
            optional: member.optional ?? false,
            readonly: member.readonly ?? false,
            location: toSourceRange(member),
          })
        } else if (member.type === AST_NODE_TYPES.TSMethodSignature) {
          const sig = extractSignatureInfo(source, member)
          // Methods are like call signatures with a name
          callSignatures.push(sig)
        } else if (member.type === AST_NODE_TYPES.TSCallSignatureDeclaration) {
          callSignatures.push(extractSignatureInfo(source, member))
        } else if (
          member.type === AST_NODE_TYPES.TSConstructSignatureDeclaration
        ) {
          constructSignatures.push(extractSignatureInfo(source, member))
        } else if (member.type === AST_NODE_TYPES.TSIndexSignature) {
          const indexType = getNodeText(source, member.typeAnnotation!)
          // Check if it's string or number index
          const paramType = member.parameters[0]
          if (
            paramType &&
            'typeAnnotation' in paramType &&
            paramType.typeAnnotation
          ) {
            const keyType = getNodeText(
              source,
              paramType.typeAnnotation.typeAnnotation,
            )
            if (keyType === 'string') {
              stringIndexType = indexType
            } else if (keyType === 'number') {
              numberIndexType = indexType
            }
          }
        }
      }

      // Sort properties for consistent comparison
      properties.sort((a, b) => a.name.localeCompare(b.name))

      const propSigs = properties.map(
        (p) =>
          `${p.readonly ? 'readonly ' : ''}${p.name}${p.optional ? '?' : ''}: ${p.type}`,
      )

      // Extract interface type parameters
      const interfaceTypeParams: TypeParameterInfo[] = []
      if (node.typeParameters?.params) {
        for (let i = 0; i < node.typeParameters.params.length; i++) {
          interfaceTypeParams.push(
            extractTypeParameterInfo(source, node.typeParameters.params[i]!, i),
          )
        }
      }

      return {
        signature: `{ ${propSigs.join('; ')} }`,
        raw,
        properties,
        callSignatures: callSignatures.length > 0 ? callSignatures : undefined,
        constructSignatures:
          constructSignatures.length > 0 ? constructSignatures : undefined,
        stringIndexType,
        numberIndexType,
        typeParameters:
          interfaceTypeParams.length > 0 ? interfaceTypeParams : undefined,
      }
    }

    case AST_NODE_TYPES.TSTypeAliasDeclaration: {
      const typeStr = getNodeText(source, node.typeAnnotation)
      // Extract type alias type parameters
      const typeAliasTypeParams: TypeParameterInfo[] = []
      if (node.typeParameters?.params) {
        for (let i = 0; i < node.typeParameters.params.length; i++) {
          typeAliasTypeParams.push(
            extractTypeParameterInfo(source, node.typeParameters.params[i]!, i),
          )
        }
      }
      return {
        signature: typeStr,
        raw,
        typeParameters:
          typeAliasTypeParams.length > 0 ? typeAliasTypeParams : undefined,
      }
    }

    case AST_NODE_TYPES.ClassDeclaration:
    case AST_NODE_TYPES.ClassExpression:
      return {
        signature: raw,
        raw,
        typeParameters: node.typeParameters?.params.map((param, index) =>
          extractTypeParameterInfo(source, param, index),
        ),
      }

    case AST_NODE_TYPES.TSEnumDeclaration: {
      const enumMembers = node.body?.members ?? node.members ?? []
      const members = enumMembers.map((member) => {
        const name =
          member.id.type === AST_NODE_TYPES.Identifier
            ? member.id.name
            : getNodeText(source, member.id)
        const value = member.initializer
          ? getNodeText(source, member.initializer)
          : name
        return `${name} = ${value}`
      })
      const constPrefix = node.const ? 'const ' : ''
      return { signature: `${constPrefix}enum { ${members.join(', ')} }`, raw }
    }

    case AST_NODE_TYPES.VariableDeclarator: {
      if (
        node.id.type === AST_NODE_TYPES.Identifier &&
        node.id.typeAnnotation
      ) {
        const typeStr = getNodeText(
          source,
          node.id.typeAnnotation.typeAnnotation,
        )
        return {
          signature: typeStr,
          raw,
        }
      }
      return {
        signature: 'any',
        raw,
      }
    }

    default:
      return {
        signature: raw,
        raw,
      }
  }
}
