/**
 * Parameter reordering detection.
 */

import type { SignatureInfo } from '../types.js'
import {
  detectParameterReordering as detectParamReorder,
  type ParameterInfo,
  type ParameterOrderAnalysis,
} from '../../parameter-analysis.js'

/**
 * Converts AST ParameterInfo to the format used by parameter-analysis.
 */
function toParamAnalysisInfo(
  astParams: import('../types.js').ParameterInfo[],
): ParameterInfo[] {
  return astParams.map((p, i) => ({
    name: p.name,
    type: p.type,
    position: i,
    isOptional: p.optional,
    isRest: p.rest,
  }))
}

/**
 * Detects parameter reordering between two signatures.
 * Returns the analysis if reordering is detected, null otherwise.
 * @internal
 */
export function detectParameterReordering(
  oldSig: SignatureInfo | undefined,
  newSig: SignatureInfo | undefined,
): ParameterOrderAnalysis | null {
  if (!oldSig || !newSig) {
    return null
  }

  // Convert to parameter-analysis format
  const oldParams = toParamAnalysisInfo(oldSig.parameters)
  const newParams = toParamAnalysisInfo(newSig.parameters)

  // Detect reordering
  const analysis = detectParamReorder(oldParams, newParams)

  return analysis.hasReordering ? analysis : null
}
