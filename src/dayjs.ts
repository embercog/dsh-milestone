const dtfCache = new Map<string, Intl.DateTimeFormat>()
function dtf(timezone?: string): Intl.DateTimeFormat {
  const key = timezone ?? ''
  let f = dtfCache.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || undefined, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    })
    dtfCache.set(key, f)
  }
  return f
}

function partsOf(epochMs: number, timezone?: string): Map<string, string> {
  const parts = dtf(timezone).formatToParts(new Date(epochMs))
  const map = new Map<string, string>()
  for (const p of parts) map.set(p.type, p.value)
  return map
}

export function dayKey(epochMs: number, timezone?: string): string {
  const parts = partsOf(epochMs, timezone)
  return `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}`
}

export function halfHourBucket(epochMs: number, timezone?: string): number {
  const parts = partsOf(epochMs, timezone)
  // Some en-CA environments return the hour 24; clamp it to 0 defensively
  const hourRaw = Number(parts.get('hour'))
  const hour = hourRaw === 24 ? 0 : hourRaw
  const minute = Number(parts.get('minute'))
  return hour * 2 + (minute >= 30 ? 1 : 0)
}

export function enumerateDays(fromKey: string, toKey: string): string[] {
  const out: string[] = []
  // Advancing dayKey in a loop: anchored at UTC noon to avoid DST boundary jitter
  let t = Date.UTC(Number(fromKey.slice(0, 4)), Number(fromKey.slice(5, 7)) - 1, Number(fromKey.slice(8, 10)), 12)
  const end = Date.UTC(Number(toKey.slice(0, 4)), Number(toKey.slice(5, 7)) - 1, Number(toKey.slice(8, 10)), 12)
  for (; t <= end; t += 86400000) out.push(dayKey(t))
  return out
}
