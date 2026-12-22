import { describe, expect, it } from 'vitest'
import {
  NdjsonParser,
  clocksMs,
  parseChannels,
  parseGame,
  parseTvEvent,
  positionFromMoves,
  resultText,
  sanFromUci,
  streamClocksMs,
  turnFromFen,
  type TvGame,
} from './lichessTv'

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

describe('realtime feed', () => {
  it('parses NDJSON across chunk boundaries', () => {
    const p = new NdjsonParser()
    const line1 = '{"t":"featured","d":{"id":"abc"}}\n{"t":"fen","d":{"fen":"x"'
    expect(p.push(line1.slice(0, 20))).toEqual([])
    expect(p.push(line1.slice(20))).toEqual([{ t: 'featured', d: { id: 'abc' } }])
    expect(p.push(',"lm":"e2e4","wc":59,"bc":60}}\n\n')).toEqual([
      { t: 'fen', d: { fen: 'x', lm: 'e2e4', wc: 59, bc: 60 } },
    ])
    expect(p.push('not json\n{"t":"fen","d":{"fen":"y","lm":"","wc":1,"bc":2}}\n')).toHaveLength(1)
  })

  it('parses featured and fen events, rejects junk', () => {
    const featured = parseTvEvent({
      t: 'featured',
      d: {
        id: '7UFCfoOe',
        orientation: 'black',
        players: [
          { color: 'white', user: { name: 'Gallego_12', title: 'FM' }, rating: 2703, seconds: 50 },
          { color: 'black', user: { name: 'querencia', title: 'IM' }, rating: 2903, seconds: 50 },
        ],
        fen: 'r1b2k1r/ppp1q1b1/3p1pB1/6p1/2P5/2N1PQP1/PP4PP/R3K2R b KQ - 2 15',
      },
    })
    expect(featured?.t).toBe('featured')
    if (featured?.t === 'featured') {
      expect(featured.d.orientation).toBe('black')
      expect(featured.d.white).toMatchObject({ name: 'Gallego_12', title: 'FM', rating: 2703, seconds: 50 })
      expect(featured.d.black.name).toBe('querencia')
    }
    expect(parseTvEvent({ t: 'fen', d: { fen: 'x w - - 0 1', lm: 'c7c6', wc: 44, bc: 44 } })).toEqual({
      t: 'fen',
      d: { fen: 'x w - - 0 1', lm: 'c7c6', wc: 44, bc: 44 },
    })
    expect(parseTvEvent({ t: 'featured', d: { id: 'x' } })).toBeNull()
    expect(parseTvEvent(null)).toBeNull()
    expect(parseTvEvent({ t: 'other', d: {} })).toBeNull()
  })

  it('ticks stream clocks for the side to move only, frozen when over', () => {
    const at = 1_000_000
    const live = streamClocksMs({ wc: 44, bc: 50, turn: 'w', at, live: true }, at + 3_500)
    expect(live).toEqual({ wMs: 40_500, bMs: 50_000, running: 'w' })
    const over = streamClocksMs({ wc: 44, bc: 50, turn: 'w', at, live: false }, at + 99_000)
    expect(over).toEqual({ wMs: 44_000, bMs: 50_000, running: null })
    expect(streamClocksMs({ wc: 2, bc: 50, turn: 'w', at, live: true }, at + 99_000).wMs).toBe(0)
  })

  it('derives SAN from stream uci, including promotion', () => {
    const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
    expect(sanFromUci(start, 'e2e4')).toBe('e4')
    expect(sanFromUci('8/P7/8/8/8/8/k6K/8 w - - 0 1', 'a7a8q')).toBe('a8=Q+')
    expect(sanFromUci(start, 'e2e5')).toBeNull()
    expect(turnFromFen(start)).toBe('w')
    expect(turnFromFen(start.replace(' w ', ' b '))).toBe('b')
  })
})
