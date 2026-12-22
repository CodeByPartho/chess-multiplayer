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

/* ---------------- realtime feed ----------------
 * GET /api/tv/{channel}/feed streams NDJSON: a "featured" event when
 * the channel game changes, then a "fen" event per move with the new
 * position, last move (uci) and both clocks in seconds. Moves land
 * the moment they are played, no polling delay. */

export const TV_CHANNELS = CHANNEL_DEFS

export interface TvFeatured {
  id: string
  orientation: 'white' | 'black'
  white: TvPlayer & { seconds?: number }
  black: TvPlayer & { seconds?: number }
  fen: string
}

export interface TvFenEvent {
  fen: string
  /** last move, uci */
  lm: string
  /** white / black seconds remaining at the event */
  wc: number
  bc: number
}

export type TvStreamEvent =
  | { t: 'featured'; d: TvFeatured }
  | { t: 'fen'; d: TvFenEvent }

/** Incremental NDJSON parser: feed text chunks, get complete objects. */
export class NdjsonParser {
  private buf = ''
  push(chunk: string): unknown[] {
    this.buf += chunk
    const out: unknown[] = []
    let idx: number
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim()
      this.buf = this.buf.slice(idx + 1)
      if (!line) continue
      try {
        out.push(JSON.parse(line) as unknown)
      } catch {
        /* skip a malformed line, keep the stream */
      }
    }
    return out
  }
}

function parseFeaturedPlayer(v: unknown): (TvPlayer & { seconds?: number }) | null {
  const p = asRecord(v)
  const user = p ? asRecord(p.user) : null
  if (!p || !user || typeof user.name !== 'string') return null
  return {
    name: user.name,
    title: typeof user.title === 'string' ? user.title : undefined,
    rating: typeof p.rating === 'number' ? p.rating : undefined,
    seconds: typeof p.seconds === 'number' ? p.seconds : undefined,
  }
}

export function parseTvEvent(json: unknown): TvStreamEvent | null {
  const root = asRecord(json)
  const d = root ? asRecord(root.d) : null
  if (!root || !d) return null
  if (root.t === 'featured') {
    if (typeof d.id !== 'string' || typeof d.fen !== 'string' || !Array.isArray(d.players)) return null
    let white: TvFeatured['white'] | null = null
    let black: TvFeatured['black'] | null = null
    for (const raw of d.players) {
      const p = asRecord(raw)
      const parsed = parseFeaturedPlayer(raw)
      if (!p || !parsed) continue
      if (p.color === 'white') white = parsed
      else if (p.color === 'black') black = parsed
    }
    if (!white || !black) return null
    return {
      t: 'featured',
      d: { id: d.id, orientation: d.orientation === 'black' ? 'black' : 'white', white, black, fen: d.fen },
    }
  }
  if (root.t === 'fen') {
    if (typeof d.fen !== 'string') return null
    return {
      t: 'fen',
      d: {
        fen: d.fen,
        lm: typeof d.lm === 'string' ? d.lm : '',
        wc: typeof d.wc === 'number' ? d.wc : 0,
        bc: typeof d.bc === 'number' ? d.bc : 0,
      },
    }
  }
  return null
}

export interface StreamClockState {
  wc: number
  bc: number
  /** side to move in the position the clocks belong to */
  turn: 'w' | 'b'
  /** when the event arrived, ms epoch */
  at: number
  live: boolean
}

/** Tick stream clocks locally between events; frozen when not live. */
export function streamClocksMs(s: StreamClockState, now: number): TvClocks {
  let wMs = Math.max(0, s.wc * 1000)
  let bMs = Math.max(0, s.bc * 1000)
  if (!s.live) return { wMs, bMs, running: null }
  const elapsed = Math.max(0, now - s.at)
  if (s.turn === 'w') wMs = Math.max(0, wMs - elapsed)
  else bMs = Math.max(0, bMs - elapsed)
  return { wMs, bMs, running: s.turn }
}

export function turnFromFen(fen: string): 'w' | 'b' {
  return fen.split(' ')[1] === 'b' ? 'b' : 'w'
}

/** SAN for a uci move played from fenBefore, or null if not derivable. */
export function sanFromUci(fenBefore: string, uci: string): string | null {
  if (uci.length < 4) return null
  const from = uci.slice(0, 2)
  const to = uci.slice(2, 4)
  const promotion = uci.length > 4 ? uci[4] : undefined
  try {
    const chess = new Chess(fenBefore)
    return chess.move({ from, to, promotion }).san
  } catch {
    // Chess960 castling arrives as king-to-rook; chess.js wants the
    // king's destination square instead
    try {
      const chess = new Chess(fenBefore)
      const piece = chess.get(from as never)
      if (piece?.type === 'k' && (to[0] === 'a' || to[0] === 'h')) {
        const dest = (to[0] === 'h' ? 'g' : 'c') + from[1]
        return chess.move({ from, to: dest }).san
      }
    } catch {
      /* fall through */
    }
    return null
  }
}

export type TvFeedStatus = 'connecting' | 'open' | 'retrying'

/**
 * Connect to a channel feed with auto-reconnect (1s, 2s, then 5s cap).
 * Pauses while the tab is hidden, reconnects on visible. Returns stop.
 * onStatus reports 'retrying' with the consecutive failure count so the
 * caller can fall back to polling if the stream never connects.
 */
export function connectTvFeed(
  channelKey: string,
  onEvent: (e: TvStreamEvent) => void,
  onStatus: (s: TvFeedStatus, failures: number) => void,
): () => void {
  let stopped = false
  let failures = 0
  let controller: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const schedule = () => {
    if (stopped || document.hidden) return
    const delay = failures <= 1 ? 1_000 : failures === 2 ? 2_000 : 5_000
    timer = setTimeout(() => void run(), delay)
  }

  const run = async () => {
    if (stopped || document.hidden) return
    controller = new AbortController()
    onStatus(failures === 0 ? 'connecting' : 'retrying', failures)
    try {
      const res = await fetch(`https://lichess.org/api/tv/${encodeURIComponent(channelKey)}/feed`, {
        headers: { Accept: 'application/x-ndjson' },
        signal: controller.signal,
      })
      if (!res.ok || !res.body) throw new Error(`feed ${res.status}`)
      failures = 0
      onStatus('open', 0)
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      const parser = new NdjsonParser()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        for (const raw of parser.push(decoder.decode(value, { stream: true }))) {
          const ev = parseTvEvent(raw)
          if (ev) onEvent(ev)
        }
      }
      if (!stopped && !document.hidden) {
        failures++
        onStatus('retrying', failures)
        schedule()
      }
    } catch {
      if (stopped || document.hidden) return
      failures++
      onStatus('retrying', failures)
      schedule()
    }
  }

  const onVisible = () => {
    if (document.hidden) {
      controller?.abort()
      if (timer) clearTimeout(timer)
    } else if (!stopped) {
      failures = 0
      void run()
    }
  }
  document.addEventListener('visibilitychange', onVisible)
  void run()
  return () => {
    stopped = true
    document.removeEventListener('visibilitychange', onVisible)
    if (timer) clearTimeout(timer)
    controller?.abort()
  }
}
