// Compare selection (2–5 colleges), stored in localStorage so it survives
// navigation. The Compare page reads this list and fetches side-by-side
// data from GET /api/compare.
const KEY = 'college360:compare'
export const COMPARE_MIN = 2
export const COMPARE_MAX = 5

export function getCompareIds(): string[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return [...new Set(parsed.filter((x): x is string => typeof x === 'string' && x.length > 0))].slice(
      0,
      COMPARE_MAX,
    )
  } catch {
    return []
  }
}

export function setCompareIds(ids: string[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify([...new Set(ids)].slice(0, COMPARE_MAX)))
  } catch {
    // ignore — compare still works for this session via in-memory state
  }
}

export function isInCompare(id: string): boolean {
  return getCompareIds().includes(id)
}

/** Remove one college from the compare list. Returns the new list. */
export function removeCompareId(id: string): string[] {
  const next = getCompareIds().filter((x) => x !== id)
  setCompareIds(next)
  return next
}

/** Clear the whole compare selection. Returns the (empty) new list. */
export function clearCompareIds(): string[] {
  setCompareIds([])
  return []
}

/** Toggle a college in the compare list. Returns the new list, or null if
 *  the list is already full (caller shows a message). */
export function toggleCompareId(id: string): string[] | null {
  const ids = getCompareIds()
  if (ids.includes(id)) {
    const next = ids.filter((x) => x !== id)
    setCompareIds(next)
    return next
  }
  if (ids.length >= COMPARE_MAX) return null
  const next = [...ids, id]
  setCompareIds(next)
  return next
}
