/**
 * Lichess arena tournaments via the public Lichess API (CORS-enabled,
 * no key): GET https://lichess.org/api/tournament
 * Returns { created, started, finished } arena lists. Callers refresh
 * every 60s, pause while hidden, and keep the last good data on failure.
 */

export interface LichessTournament {
  id: string
  fullName: string
  system: string
  minutes: number
  clockLimitSec: number
  clockIncrementSec: number
  rated: boolean
  nbPlayers: number
  variantName: string
  perfName: string
  startsAt: number
  finishesAt: number
  maxRating?: number
}

export interface LichessTournamentLists {
  started: LichessTournament[]
  upcoming: LichessTournament[]
  finished: LichessTournament[]
}

type Json = Record<string, unknown>

function asRecord(v: unknown): Json | null {
  return v !== null && typeof v === 'object' ? (v as Json) : null
}

function parseOne(v: unknown): LichessTournament | null {
  const t = asRecord(v)
  if (!t || typeof t.id !== 'string' || typeof t.fullName !== 'string') return null
  const clock = asRecord(t.clock)
  const variant = asRecord(t.variant)
  const perf = asRecord(t.perf)
  const maxRating = asRecord(t.maxRating)
  return {
    id: t.id,
    fullName: t.fullName,
    system: typeof t.system === 'string' ? t.system : 'arena',
    minutes: typeof t.minutes === 'number' ? t.minutes : 0,
    clockLimitSec: typeof clock?.limit === 'number' ? clock.limit : 0,
    clockIncrementSec: typeof clock?.increment === 'number' ? clock.increment : 0,
    rated: t.rated === true,
    nbPlayers: typeof t.nbPlayers === 'number' ? t.nbPlayers : 0,
    variantName: typeof variant?.name === 'string' ? variant.name : 'Standard',
    perfName: typeof perf?.name === 'string' ? perf.name : '',
    startsAt: typeof t.startsAt === 'number' ? t.startsAt : 0,
    finishesAt: typeof t.finishesAt === 'number' ? t.finishesAt : 0,
    maxRating: typeof maxRating?.rating === 'number' ? maxRating.rating : undefined,
  }
}

function parseList(v: unknown): LichessTournament[] {
  if (!Array.isArray(v)) return []
  return v.map(parseOne).filter((t): t is LichessTournament => t !== null)
}

/**
 * Group and sort for display: started by soonest finish, upcoming by
 * soonest start, finished most recent first (capped).
 */
export function parseTournaments(json: unknown, finishedLimit = 6): LichessTournamentLists {
  const root = asRecord(json)
  if (!root) return { started: [], upcoming: [], finished: [] }
  return {
    started: parseList(root.started).sort((a, b) => a.finishesAt - b.finishesAt),
    upcoming: parseList(root.created).sort((a, b) => a.startsAt - b.startsAt),
    finished: parseList(root.finished)
      .sort((a, b) => b.finishesAt - a.finishesAt)
      .slice(0, finishedLimit),
  }
}

/** Clock label like Lichess writes it: 180+2 -> "3+2", 30+0 -> "30s+0". */
export function clockLabel(limitSec: number, incrementSec: number): string {
  const base = limitSec >= 60 && limitSec % 60 === 0 ? String(limitSec / 60) : `${limitSec}s`
  return `${base}+${incrementSec}`
}

/** Compact countdown: "2d 3h 4m", "1:02:03", "4:05", "0:00" when past. */
export function formatCountdown(ms: number): string {
  if (ms <= 0) return '0:00'
  const s = Math.floor(ms / 1000)
  const d = Math.floor(s / 86_400)
  const h = Math.floor((s % 86_400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
  return `${m}:${String(sec).padStart(2, '0')}`
}

export async function fetchLichessTournaments(): Promise<LichessTournamentLists | null> {
  try {
    const res = await fetch('https://lichess.org/api/tournament', {
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) return null
    return parseTournaments(await res.json())
  } catch {
    return null
  }
}
