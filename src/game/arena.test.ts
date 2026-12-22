import { describe, expect, it } from 'vitest'
import {
  applyUserResult,
  createArenaState,
  expectedScore,
  generateNames,
  levelForRating,
  pickOpponent,
  scoreFor,
  seededRng,
  simulateRound,
  sortStandings,
  type ArenaMeta,
} from './arena'

const meta: ArenaMeta = {
  id: 'test-arena',
  name: 'Hourly Blitz Arena',
  clockLimitSec: 180,
  clockIncrementSec: 2,
  minutes: 57,
  rated: true,
  variantName: 'Standard',
  perfName: 'Blitz',
  startsAt: 1_000_000,
  finishesAt: 1_000_000 + 57 * 60_000,
  nbPlayers: 40,
}

describe('arena scoring', () => {
  it('win 2, draw 1, loss 0', () => {
    expect(scoreFor('win', 0)).toEqual({ points: 2, streak: 1 })
    expect(scoreFor('draw', 3)).toEqual({ points: 1, streak: 0 })
    expect(scoreFor('loss', 3)).toEqual({ points: 0, streak: 0 })
  })

  it('streak bonus from the second straight win', () => {
    expect(scoreFor('win', 1)).toEqual({ points: 3, streak: 2 })
    expect(scoreFor('win', 5)).toEqual({ points: 3, streak: 6 })
  })
})

describe('arena field', () => {
  it('names are unique and never the user', () => {
    const names = generateNames('seed1', 24, ['quiet_knight'])
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(24)
    expect(names).not.toContain('quiet_knight')
  })

  it('creates 12-24 opponents plus the user, ratings capped by max rating', () => {
    const s = createArenaState({ ...meta, maxRating: 1300 }, { name: 'Partho', rating: 1500 }, meta.startsAt)
    const opps = s.players.filter((p) => !p.isUser)
    expect(opps.length).toBeGreaterThanOrEqual(12)
    expect(opps.length).toBeLessThanOrEqual(24)
    expect(opps.every((p) => p.rating <= 1300)).toBe(true)
    expect(s.players.filter((p) => p.isUser)).toHaveLength(1)
  })

  it('joining mid-arena seeds standings, joining at start does not', () => {
    const early = createArenaState(meta, { name: 'Partho', rating: 1500 }, meta.startsAt)
    expect(early.players.every((p) => p.games === 0)).toBe(true)
    const late = createArenaState(meta, { name: 'Partho', rating: 1500 }, meta.startsAt + 30 * 60_000)
    expect(late.players.filter((p) => !p.isUser).some((p) => p.games > 0)).toBe(true)
    expect(late.players.find((p) => p.isUser)!.games).toBe(0)
  })
})

describe('simulation', () => {
  it('expected score follows the Elo curve', () => {
    expect(expectedScore(1500, 1500)).toBeCloseTo(0.5)
    expect(expectedScore(1900, 1500)).toBeGreaterThan(0.9)
    expect(expectedScore(1100, 1500)).toBeLessThan(0.1)
  })

  it('a round gives every paired player a game and points add up', () => {
    const s = createArenaState(meta, { name: 'Partho', rating: 1500 }, meta.startsAt)
    const players = s.players.map((p) => ({ ...p }))
    simulateRound(players, seededRng('round'))
    const opps = players.filter((p) => !p.isUser)
    const played = opps.filter((p) => p.games === 1)
    expect(played.length).toBeGreaterThanOrEqual(opps.length - 1)
    // each game distributes 2 points (2+0 or 1+1), streak bonus may add
    const total = opps.reduce((sum, p) => sum + p.points, 0)
    expect(total).toBeGreaterThanOrEqual(played.length)
    expect(players.find((p) => p.isUser)!.games).toBe(0)
  })

  it('stronger players score more over many rounds', () => {
    const s = createArenaState(meta, { name: 'Partho', rating: 1500 }, meta.startsAt)
    const players = s.players.map((p) => ({ ...p }))
    const rand = seededRng('many')
    for (let i = 0; i < 40; i++) simulateRound(players, rand)
    const sorted = sortStandings(players.filter((p) => !p.isUser))
    const topHalf = sorted.slice(0, 6).reduce((sum, p) => sum + p.rating, 0) / 6
    const bottomHalf = sorted.slice(-6).reduce((sum, p) => sum + p.rating, 0) / 6
    expect(topHalf).toBeGreaterThan(bottomHalf)
  })
})

describe('user games', () => {
  it('applyUserResult scores both sides once and moves the field', () => {
    const s = createArenaState(meta, { name: 'Partho', rating: 1500 }, meta.startsAt)
    const opp = pickOpponent(s, seededRng('pick'))
    const next = applyUserResult({ ...s, pendingOpponentId: opp.id }, opp.id, 'win', seededRng('after'))
    const me = next.players.find((p) => p.isUser)!
    const beaten = next.players.find((p) => p.id === opp.id)!
    expect(me).toMatchObject({ points: 2, wins: 1, games: 1, streak: 1 })
    expect(beaten).toMatchObject({ points: 0, losses: 1, games: 1 })
    expect(next.pendingOpponentId).toBeNull()
    expect(next.lastOpponentId).toBe(opp.id)
    expect(next.userColorNext).toBe('b')
    // original state untouched
    expect(s.players.find((p) => p.isUser)!.games).toBe(0)
  })

  it('pickOpponent avoids an immediate rematch when alternatives exist', () => {
    const s = createArenaState(meta, { name: 'Partho', rating: 1500 }, meta.startsAt)
    const first = pickOpponent(s, seededRng('a'))
    const second = pickOpponent({ ...s, lastOpponentId: first.id }, seededRng('a'))
    expect(second.id).not.toBe(first.id)
  })
})

describe('rating to strength', () => {
  it('maps ratings to the nearest computer level', () => {
    expect(levelForRating(200)).toBe(1)
    expect(levelForRating(1500)).toBe(11)
    expect(levelForRating(2900)).toBe(20)
    expect(levelForRating(4000)).toBe(20)
    expect(levelForRating(0)).toBe(1)
  })
})
