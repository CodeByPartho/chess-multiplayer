import { describe, expect, it } from 'vitest'
import { clockLabel, formatCountdown, parseTournaments } from './lichessTournaments'

const arena = (over: Record<string, unknown>) => ({
  id: 'abc',
  fullName: 'Hourly Blitz Arena',
  system: 'arena',
  minutes: 57,
  clock: { limit: 180, increment: 2 },
  rated: true,
  nbPlayers: 42,
  variant: { key: 'standard', name: 'Standard' },
  startsAt: 1000,
  finishesAt: 2000,
  perf: { name: 'Blitz' },
  ...over,
})

describe('parseTournaments', () => {
  it('parses fields and sorts each list', () => {
    const out = parseTournaments({
      started: [arena({ id: 'late', finishesAt: 9000 }), arena({ id: 'soon', finishesAt: 3000 })],
      created: [arena({ id: 'later', startsAt: 8000 }), arena({ id: 'next', startsAt: 4000 })],
      finished: [arena({ id: 'old', finishesAt: 100 }), arena({ id: 'recent', finishesAt: 500 })],
    })
    expect(out.started.map((t) => t.id)).toEqual(['soon', 'late'])
    expect(out.upcoming.map((t) => t.id)).toEqual(['next', 'later'])
    expect(out.finished.map((t) => t.id)).toEqual(['recent', 'old'])
    expect(out.started[0]).toMatchObject({
      fullName: 'Hourly Blitz Arena',
      clockLimitSec: 180,
      clockIncrementSec: 2,
      rated: true,
      nbPlayers: 42,
      variantName: 'Standard',
      perfName: 'Blitz',
    })
  })

  it('caps finished and reads maxRating', () => {
    const finished = Array.from({ length: 10 }, (_, i) =>
      arena({ id: `f${i}`, finishesAt: i, maxRating: { rating: 1300 } }),
    )
    const out = parseTournaments({ created: [], started: [], finished })
    expect(out.finished).toHaveLength(6)
    expect(out.finished[0].maxRating).toBe(1300)
  })

  it('tolerates junk', () => {
    expect(parseTournaments(null)).toEqual({ started: [], upcoming: [], finished: [] })
    expect(parseTournaments({ started: [{ nope: 1 }, null] }).started).toEqual([])
  })
})

describe('clockLabel', () => {
  it('formats minute and second bases', () => {
    expect(clockLabel(180, 2)).toBe('3+2')
    expect(clockLabel(60, 0)).toBe('1+0')
    expect(clockLabel(30, 0)).toBe('30s+0')
    expect(clockLabel(90, 1)).toBe('90s+1')
  })
})

describe('formatCountdown', () => {
  it('formats durations', () => {
    expect(formatCountdown(0)).toBe('0:00')
    expect(formatCountdown(-5)).toBe('0:00')
    expect(formatCountdown(245_000)).toBe('4:05')
    expect(formatCountdown(3_723_000)).toBe('1:02:03')
    expect(formatCountdown(2 * 86_400_000 + 3 * 3_600_000 + 4 * 60_000)).toBe('2d 3h 4m')
  })
})
