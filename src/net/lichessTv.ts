import { Chess } from 'chess.js'

/**
 * Lichess TV via the public Lichess API (CORS-enabled, no key).
 * Channels: GET /api/tv/channels
 * Game:     GET /game/export/{id}?clocks=true&opening=true
 * Polling only (the NDJSON feed is unreliable here): callers poll the
 * game every 3s and channels every 30s, one request in flight at a time.
 */

export interface TvChannel {
  key: string
  label: string
  userName: string
  title?: string
  rating: number
  gameId: string
  /** featured player's color, used for board orientation */
  color: 'white' | 'black'
}

export interface TvPlayer {
  name: string
  title?: string
  rating?: number
}

export interface TvGame {
  id: string
  rated: boolean
  speed: string
  variant: string
  status: string
  winner?: 'white' | 'black'
  white: TvPlayer
  black: TvPlayer
  opening?: { eco: string; name: string }
  movesSan: string[]
  /** centiseconds remaining after each ply, as Lichess reports them */
  clocksCs: number[]
  clockInitialSec?: number
  clockIncrementSec?: number
  lastMoveAt: number
  initialFen?: string
}

const CHANNEL_DEFS: { key: string; label: string }[] = [
  { key: 'best', label: 'Best' },
  { key: 'bullet', label: 'Bullet' },
  { key: 'blitz', label: 'Blitz' },
  { key: 'rapid', label: 'Rapid' },
  { key: 'classical', label: 'Classical' },
  { key: 'chess960', label: 'Chess960' },
  { key: 'computer', label: 'Computer' },
  { key: 'bot', label: 'Bot' },
]

type Json = Record<string, unknown>

function asRecord(v: unknown): Json | null {
  return v !== null && typeof v === 'object' ? (v as Json) : null
}

/** Keep only the channels we offer, in display order. */
export function parseChannels(json: unknown): TvChannel[] {
  const root = asRecord(json)
  if (!root) return []
  const out: TvChannel[] = []
  for (const def of CHANNEL_DEFS) {
    const ch = asRecord(root[def.key])
    const user = ch ? asRecord(ch.user) : null
    if (!ch || !user || typeof ch.gameId !== 'string' || typeof user.name !== 'string') continue
    out.push({
      key: def.key,
      label: def.label,
      userName: user.name,
      title: typeof user.title === 'string' ? user.title : undefined,
      rating: typeof ch.rating === 'number' ? ch.rating : 0,
      gameId: ch.gameId,
      color: ch.color === 'black' ? 'black' : 'white',
    })
  }
  return out
}

function parsePlayer(v: unknown): TvPlayer {
  const p = asRecord(v)
  const user = p ? asRecord(p.user) : null
  return {
    name: user && typeof user.name === 'string' ? user.name : 'Anonymous',
    title: user && typeof user.title === 'string' ? user.title : undefined,
    rating: p && typeof p.rating === 'number' ? p.rating : undefined,
  }
}

export function parseGame(json: unknown): TvGame | null {
  const g = asRecord(json)
  if (!g || typeof g.id !== 'string') return null
  const players = asRecord(g.players)
  const clock = asRecord(g.clock)
  const opening = asRecord(g.opening)
  const moves = typeof g.moves === 'string' ? g.moves.trim() : ''
  return {
    id: g.id,
    rated: g.rated === true,
    speed: typeof g.speed === 'string' ? g.speed : '',
    variant: typeof g.variant === 'string' ? g.variant : 'standard',
    status: typeof g.status === 'string' ? g.status : 'started',
    winner: g.winner === 'white' || g.winner === 'black' ? g.winner : undefined,
    white: parsePlayer(players?.white),
    black: parsePlayer(players?.black),
    opening:
      opening && typeof opening.name === 'string'
        ? { eco: typeof opening.eco === 'string' ? opening.eco : '', name: opening.name }
        : undefined,
    movesSan: moves ? moves.split(/\s+/) : [],
    clocksCs: Array.isArray(g.clocks) ? g.clocks.filter((c): c is number => typeof c === 'number') : [],
    clockInitialSec: clock && typeof clock.initial === 'number' ? clock.initial : undefined,
    clockIncrementSec: clock && typeof clock.increment === 'number' ? clock.increment : undefined,
    lastMoveAt: typeof g.lastMoveAt === 'number' ? g.lastMoveAt : Date.now(),
    initialFen: typeof g.initialFen === 'string' ? g.initialFen : undefined,
  }
}

export interface TvPosition {
  fen: string
  lastMove: { from: string; to: string } | null
  turn: 'w' | 'b'
  /** plies successfully replayed (may be < movesSan.length for variants) */
  plies: number
}

/**
 * Replay the SAN list to get the current position. Stops at the first
 * move chess.js cannot apply (some Chess960 castling lines), returning
 * the position reached so the board still shows something sane.
 */
export function positionFromMoves(movesSan: string[], initialFen?: string): TvPosition {
  let chess: Chess
  try {
    chess = initialFen ? new Chess(initialFen) : new Chess()
  } catch {
    chess = new Chess()
  }
  let lastMove: TvPosition['lastMove'] = null
  let plies = 0
  for (const san of movesSan) {
    try {
      const m = chess.move(san)
      lastMove = { from: m.from, to: m.to }
      plies++
    } catch {
      break
    }
  }
  return { fen: chess.fen(), lastMove, turn: chess.turn() as 'w' | 'b', plies }
}

export function isLiveStatus(status: string): boolean {
  return status === 'started' || status === 'created'
}

export interface TvClocks {
  wMs: number
  bMs: number
  running: 'w' | 'b' | null
}

/**
 * Remaining clocks in ms. Lichess reports centiseconds left after each
 * ply; the side to move counts down from its last recorded value since
 * lastMoveAt. Finished games stay frozen at the recorded values, with
 * the timeout loser at zero.
 */
export function clocksMs(game: TvGame, now: number): TvClocks {
  const initialMs = (game.clockInitialSec ?? 0) * 1000
  const lastFor = (parity: 0 | 1): number => {
    for (let i = game.clocksCs.length - 1; i >= 0; i--) {
      if (i % 2 === parity) return game.clocksCs[i] * 10
    }
    return initialMs
  }
  let wMs = lastFor(0)
  let bMs = lastFor(1)
  if (!isLiveStatus(game.status)) {
    if ((game.status === 'timeout' || game.status === 'outoftime') && game.winner) {
      if (game.winner === 'white') bMs = 0
      else wMs = 0
    }
    return { wMs, bMs, running: null }
  }
  const running: 'w' | 'b' = game.movesSan.length % 2 === 0 ? 'w' : 'b'
  const elapsed = Math.max(0, now - game.lastMoveAt)
  if (running === 'w') wMs = Math.max(0, wMs - elapsed)
  else bMs = Math.max(0, bMs - elapsed)
  return { wMs, bMs, running }
}

/** Human result line for a finished game, or null while it is live. */
export function resultText(game: TvGame): string | null {
  if (isLiveStatus(game.status)) return null
  const winnerName = game.winner === 'white' ? game.white.name : game.winner === 'black' ? game.black.name : null
  switch (game.status) {
    case 'mate':
      return winnerName ? `Checkmate, ${winnerName} won` : 'Checkmate'
    case 'resign':
      return winnerName ? `${winnerName} won by resignation` : 'Resignation'
    case 'timeout':
    case 'outoftime':
      return winnerName ? `${winnerName} won on time` : 'Time out'
    case 'draw':
      return 'Draw'
    case 'stalemate':
      return 'Draw by stalemate'
    case 'aborted':
      return 'Game aborted'
    case 'cheat':
      return winnerName ? `${winnerName} won, opponent flagged` : 'Game ended, cheat detected'
    case 'variantEnd':
      return winnerName ? `${winnerName} won` : 'Game over'
    default:
      return winnerName ? `${winnerName} won (${game.status})` : `Game over (${game.status})`
  }
}

async function fetchJson(url: string): Promise<unknown | null> {
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) return null
    return (await res.json()) as unknown
  } catch {
    return null
  }
}

export async function fetchTvChannels(): Promise<TvChannel[] | null> {
  const json = await fetchJson('https://lichess.org/api/tv/channels')
  if (json === null) return null
  const channels = parseChannels(json)
  return channels.length ? channels : null
}

export async function fetchTvGame(gameId: string): Promise<TvGame | null> {
  const json = await fetchJson(
    `https://lichess.org/game/export/${encodeURIComponent(gameId)}?clocks=true&opening=true`,
  )
  return json === null ? null : parseGame(json)
}
