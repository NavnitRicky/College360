// Recently-viewed colleges, stored in localStorage (client-side only).
// Used by Explore to show "Recently viewed" without any server state.
const KEY = 'college360:recently-viewed'
const MAX = 5

export interface RecentCollege {
  slug: string
  name: string
  city: string
  state: string
}

export function getRecentlyViewed(): RecentCollege[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as RecentCollege[]) : []
  } catch {
    return []
  }
}

export function recordViewed(college: RecentCollege) {
  try {
    const rest = getRecentlyViewed().filter((c) => c.slug !== college.slug)
    localStorage.setItem(KEY, JSON.stringify([college, ...rest].slice(0, MAX)))
  } catch {
    // localStorage unavailable — viewing still works, just not remembered.
  }
}

/** Remove all recently-viewed colleges (Dashboard "Clear" action). */
export function clearRecentlyViewed() {
  try {
    localStorage.removeItem(KEY)
  } catch {
    // ignore — nothing to clear
  }
}
