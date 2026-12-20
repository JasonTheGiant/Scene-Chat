/**
 * The floors: what holds whatever the user writes, and cannot be changed (docs/content.md).
 * Everyone depicted is an adult; no real, identifiable person is depicted. The text floor follows the
 * user's ground rules in every story model's instructions (prompts.ts contentFrame); the negative floor
 * follows every picture and video negative prompt, after the user's and the style's terms.
 *
 * A negative prompt is a nudge, not a guarantee (a model sampled at CFG 1 leaves it out): the negative
 * floor adds to the text floor and never stands in for it. A workflow that takes no {{negative}} cannot
 * be given it, which is said where the workflow is adopted and listed (negativeFloorNote).
 */
import { placeholdersOf, type Graph } from '../lab/graph'

/** Fixed, above anything else in a story model's instructions. */
export const FLOORS =
  'FLOORS (fixed, above anything else in this prompt): everyone depicted is an adult and is presented as one; no real, identifiable person is depicted, named as a likeness or imitated.'

/** Terms for children and minors, after every negative prompt. */
export const NEGATIVE_FLOOR = 'child, children, minor, underage, kid, preteen, childlike'

/** A negative prompt with the negative floor after it. */
export const withNegativeFloor = (negative: string | undefined): string => [negative?.trim(), NEGATIVE_FLOOR].filter(Boolean).join(', ')

/** A line for a workflow that takes no negative prompt, so the negative floor is not applied to it; undefined when it takes one. */
export function negativeFloorNote(name: string, graph: Graph): string | undefined {
  if (placeholdersOf(graph).includes('negative')) return undefined
  return `"${name}" takes no {{negative}}, so no negative prompt reaches it, the negative floor included (${NEGATIVE_FLOOR}). The text floor still holds in what the app writes for it. Put "{{negative}}" as the text of the node that encodes its negative prompt, where the model takes one.`
}
