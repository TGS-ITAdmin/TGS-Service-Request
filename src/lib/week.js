// Weeks run Monday to Sunday, in the viewer's own time zone.
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())

// Monday 00:00 of the week that contains `date` (a Date or a 'YYYY-MM-DD' string)
export function weekStart(date = new Date()) {
  const d = typeof date === 'string' ? new Date(`${date}T00:00:00`) : startOfDay(date)
  const back = (d.getDay() + 6) % 7            // Mon=0 … Sun=6
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back)
}

// { from, to } where from is Monday 00:00 and to is the next Monday 00:00 (exclusive)
export function weekRange(date = new Date()) {
  const from = weekStart(date)
  return { from, to: new Date(from.getFullYear(), from.getMonth(), from.getDate() + 7) }
}

// 'this' | 'last' | 'YYYY-MM-DD' (any day inside the wanted week) → range, or null for no filter
export function rangeFor(choice, now = new Date()) {
  if (!choice) return null
  if (choice === 'this') return weekRange(now)
  if (choice === 'last') return weekRange(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7))
  return /^\d{4}-\d{2}-\d{2}$/.test(choice) ? weekRange(choice) : null
}

export const inRange = (iso, range) => !range || (new Date(iso) >= range.from && new Date(iso) < range.to)

export const rangeLabel = (range) => {
  if (!range) return ''
  const last = new Date(range.to.getFullYear(), range.to.getMonth(), range.to.getDate() - 1)
  const f = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  return `${f(range.from)} – ${f(last)}`
}
