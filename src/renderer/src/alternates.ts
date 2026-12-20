import { useEffect, useState } from 'react'
import { alternatesIn, type Alternate } from '../../shared/alternates'
import type { RulesetLibrary } from '../../shared/rulesets'

/**
 * The owner's alternates (shared/alternates.ts) as the pages read them: one list for the whole page,
 * read once and again whenever the Rules page changes one (refreshAlternates, or seen with a library
 * that page has just been given).
 */
let cache: Alternate[] | undefined
const listeners = new Set<(a: Alternate[]) => void>()

const publish = (a: Alternate[]): Alternate[] => {
  cache = a
  for (const l of listeners) l(a)
  return a
}

/** The alternates of a library a page was just given: the hooks follow it. */
export const alternatesSeen = (lib: Pick<RulesetLibrary, 'tags'>): Alternate[] => publish(alternatesIn(lib))

/** Reads the library again. */
export async function refreshAlternates(): Promise<Alternate[]> {
  return publish(alternatesIn(await window.api.rulesets.get()))
}

/** The alternates, in the library's order (the first that holds wins). Empty while there are none, or before the first read. */
export function useAlternates(): Alternate[] {
  const [list, setList] = useState<Alternate[]>(cache ?? [])
  useEffect(() => {
    listeners.add(setList)
    if (!cache) refreshAlternates().catch(() => undefined)
    return () => {
      listeners.delete(setList)
    }
  }, [])
  return list
}
