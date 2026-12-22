import { describe, expect, it } from 'vitest'
import { clocksMs, parseChannels, parseGame, positionFromMoves, resultText, type TvGame } from './lichessTv'

function game(partial: Partial<TvGame>): TvGame {
  return {
    id: 'abcd1234',
    rated: true,
    speed: 'bullet',
    variant: 'standard',
    status: 'started',
    white: { name: 'WhitePlayer', rating: 2700 },
    black: { name: 'BlackPlayer', title: 'GM', rating: 2800 },
    movesSan: [],
    clocksCs: [],
    clockInitialSec: 60,
    clockIncrementSec: 0,
    lastMoveAt: 1_000_000,
    ...partial,
  }
}

describe('parseChannels', () => {
  it('keeps offered channels in display order and skips the rest', () => {
    const channels = parseChannels({
      bullet: { user: { name: 'A', title: 'GM', id: 'a' }, rating: 2816, gameId: 'g1', color: 'black' },
      best: { user: { name: 'B', id: 'b' }, rating: 2900, gameId: 'g2', color: 'white' },
      antichess: { user: { name: 'C', id: 'c' }, rating: 2200, gameId: 'g3', color: 'white' },
      bot: { user: { name: 'MDBOT', title: 'BOT', id: 'mdbot' }, rating: 3065, gameId: 'g4', color: 'white' },
    })
    expect(channels.map((c) => c.key)).toEqual(['best', 'bullet', 'bot'])
    expect(channels[1]).toMatchObject({ label: 'Bullet', userName: 'A', title: 'GM', rating: 2816, color: 'black' })
  })

  it('returns empty for junk', () => {
    expect(parseChannels(null)).toEqual([])
    expect(parseChannels({ best: { user: {} } })).toEqual([])
  })
})

describe('parseGame', () => {
  it('normalizes a real export shape', () => {
    const g = parseGame({
      id: 'ngn1kv5d',
      rated: true,
      variant: 'standard',
      speed: 'bullet',
      lastMoveAt: 1797954511100,
      status: 'started',
      players: {
        white: { user: { name: 'Janpvh', title: 'CM', id: 'janpvh' }, rating: 2746 },
        black: { user: { name: 'Mikele84', title: 'GM', id: 'mikele84' }, rating: 2816 },
      },
      opening: { eco: 'A03', name: 'Bird Opening: Dutch Variation', ply: 2 },
      moves: 'f4 d5 Nf3',
      clocks: [6000, 6000, 5964],
      clock: { initial: 60, increment: 0, totalTime: 60 },
    })
    expect(g).not.toBeNull()
    expect(g!.white).toEqual({ name: 'Janpvh', title: 'CM', rating: 2746 })
    expect(g!.movesSan).toEqual(['f4', 'd5', 'Nf3'])
    expect(g!.clocksCs).toEqual([6000, 6000, 5964])
    expect(g!.opening?.eco).toBe('A03')
  })

  it('rejects payloads without an id', () => {
    expect(parseGame({})).toBeNull()
    expect(parseGame(null)).toBeNull()
  })
})

describe('positionFromMoves', () => {
  it('replays SAN to the current position with last move', () => {
    const pos = positionFromMoves(['e4', 'e5', 'Nf3'])
    expect(pos.plies).toBe(3)
    expect(pos.turn).toBe('b')
    expect(pos.lastMove).toEqual({ from: 'g1', to: 'f3' })
    expect(pos.fen).toContain('4P3')
  })

  it('stops at the first unplayable move instead of throwing', () => {
    const pos = positionFromMoves(['e4', 'O-O-O-O', 'e5'])
    expect(pos.plies).toBe(1)
    expect(pos.turn).toBe('b')
  })

  it('handles an empty game', () => {
    const pos = positionFromMoves([])
    expect(pos.plies).toBe(0)
    expect(pos.lastMove).toBeNull()
    expect(pos.turn).toBe('w')
  })
})

describe('clocksMs', () => {
  it('counts the side to move down from its last recorded clock', () => {
    // 3 plies played, black to move; black last recorded 5900cs = 59s
    const g = game({ movesSan: ['e4', 'e5', 'Nf3'], clocksCs: [6000, 5900, 5950], lastMoveAt: 1_000_000 })
    const c = clocksMs(g, 1_000_000 + 4_000)
    expect(c.running).toBe('b')
    expect(c.bMs).toBe(55_000)
    expect(c.wMs).toBe(59_500)
  })

  it('never goes below zero while live', () => {
    const g = game({ movesSan: ['e4'], clocksCs: [100], lastMoveAt: 1_000_000 })
    const c = clocksMs(g, 1_000_000 + 60_000)
    expect(c.bMs).toBe(0)
  })

  it('freezes both clocks when the game is over', () => {
    const g = game({
      status: 'mate',
      winner: 'white',
      movesSan: ['e4', 'e5'],
      clocksCs: [5000, 4000],
      lastMoveAt: 1_000_000,
    })
    const c = clocksMs(g, 1_000_000 + 999_000)
    expect(c).toEqual({ wMs: 50_000, bMs: 40_000, running: null })
  })

  it('zeroes the timeout loser', () => {
    const g = game({ status: 'timeout', winner: 'black', movesSan: ['e4'], clocksCs: [12], lastMoveAt: 1_000_000 })
    const c = clocksMs(g, 1_000_000)
    expect(c.wMs).toBe(0)
    expect(c.running).toBeNull()
  })

  it('falls back to the initial clock before any move', () => {
    const c = clocksMs(game({}), 1_000_000)
    expect(c.wMs).toBe(60_000)
    expect(c.bMs).toBe(60_000)
    expect(c.running).toBe('w')
  })
})

describe('resultText', () => {
  it('is null while live', () => {
    expect(resultText(game({ status: 'started' }))).toBeNull()
    expect(resultText(game({ status: 'created' }))).toBeNull()
  })

  it('names the winner for mate, resign and timeout', () => {
    expect(resultText(game({ status: 'mate', winner: 'black' }))).toBe('Checkmate, BlackPlayer won')
    expect(resultText(game({ status: 'resign', winner: 'white' }))).toBe('WhitePlayer won by resignation')
    expect(resultText(game({ status: 'timeout', winner: 'white' }))).toBe('WhitePlayer won on time')
    expect(resultText(game({ status: 'draw' }))).toBe('Draw')
  })
})
