/**
 * An unfinished shape.
 * @beta
 */
export interface Draft {
  name: string
}

/**
 * A settled shape.
 * @public
 */
export interface Final {
  name: string
}

/**
 * A helper value.
 * @internal
 */
export const helper = { name: '' }
