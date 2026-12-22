import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from '@/router'
import { Board } from '@/board/Board'
import { GameClock } from '@/components/Clock'
import { PlayerStrip } from '@/components/PlayerStrip'
import { useSettings } from '@/lib/settings'
import { fetchWatchGame } from '@/net/socialClient'
import { fetchPlayers, type ServerGame } from '@/net/gameClient'
import {
  TV_CHANNELS,
  clocksMs,
  connectTvFeed,
  fetchTvChannels,
  fetchTvGame,
  isLiveStatus,
  positionFromMoves,
  resultText,
  sanFromUci,
  streamClocksMs,
  turnFromFen,
  type StreamClockState,
  type TvGame,
  type TvPlayer,
} from '@/net/lichessTv'
import type { PieceColor } from '@/board/pieces'

/** view-only board that fills its container width (mini + featured) */
function SizedBoard({
  fen,
  pieceSet,
  label,
  max,
  orientation = 'w',
  lastMove = null,
}: {
  fen: string
  pieceSet: string
  label: string
  max?: number
  orientation?: PieceColor
  lastMove?: { from: string; to: string } | null
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [px, setPx] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const apply = () => {
      const w = Math.min(el.clientWidth, max ?? Number.POSITIVE_INFINITY)
      setPx(Math.max(96, Math.floor(w / 8) * 8))
    }
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(el)
    return () => ro.disconnect()
  }, [max])
  return (
    <div ref={ref} className="watch-board-wrap">
      {px > 0 && (
        <Board
          fen={fen}
          orientation={orientation}
          pieceSet={pieceSet}
          coords={false}
          fixedPx={px}
          lastMove={lastMove}
          interactiveMarks={false}
          ariaLabel={label}
        />
      )}
    </div>
  )
}

function tvPlayerLabel(p: TvPlayer): string {
  return p.title ? `${p.title} ${p.name}` : p.name
}

/**
 * Watch: top live games, streamed move by move (NDJSON feed), with the
 * game export filling the SAN list and opening. Falls back to 3s export
 * polling if the stream cannot connect, so the page never sits broken.
 */
interface WatchState {
  gameId: string | null
  orientation: PieceColor
  white: TvPlayer
  black: TvPlayer
  fen: string
  lastMove: { from: string; to: string } | null
  clocks: StreamClockState | null
  movesSan: string[]
  meta: TvGame | null
}

const EMPTY_WATCH: WatchState = {
  gameId: null,
  orientation: 'w',
  white: { name: 'White' },
  black: { name: 'Black' },
  fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  lastMove: null,
  clocks: null,
  movesSan: [],
  meta: null,
}

function WatchSection() {
  const settings = useSettings()
  const [selectedKey, setSelectedKey] = useState('best')
  const [state, setState] = useState<WatchState>(EMPTY_WATCH)
  const [status, setStatus] = useState<'connecting' | 'live' | 'reconnecting' | 'fallback'>('connecting')
  const stateRef = useRef(state)
  stateRef.current = state
  const movesRef = useRef<HTMLDivElement>(null)
  const exportBusy = useRef(false)

  const loadExport = useCallback(async (gameId: string) => {
    if (exportBusy.current) return
    exportBusy.current = true
    try {
      const g = await fetchTvGame(gameId)
      if (!g) return
      setState((s) => {
        if (s.gameId !== gameId) return s
        // export is authoritative for the move list, but never rewind
        // moves the stream already appended beyond it
        const movesSan = g.movesSan.length >= s.movesSan.length ? g.movesSan : s.movesSan
        const next: WatchState = { ...s, meta: g, movesSan }
        if (!isLiveStatus(g.status) && s.clocks) {
          next.clocks = { ...s.clocks, live: false }
        }
        return next
      })
    } finally {
      exportBusy.current = false
    }
  }, [])

  useEffect(() => {
    setState(EMPTY_WATCH)
    setStatus('connecting')
    let streamAlive = false
    let fallbackTimer: ReturnType<typeof setInterval> | null = null

    const startFallback = () => {
      if (fallbackTimer) return
      setStatus('fallback')
      const poll = async () => {
        if (document.hidden) return
        let id = stateRef.current.gameId
        if (!id) {
          const channels = await fetchTvChannels()
          id = channels?.find((c) => c.key === selectedKey)?.gameId ?? channels?.[0]?.gameId ?? null
          if (id && !stateRef.current.gameId) {
            const ch = channels?.find((c) => c.gameId === id)
            setState((s) => ({
              ...s,
              gameId: id,
              orientation: ch?.color === 'black' ? 'b' : 'w',
            }))
          }
        }
        if (!id) return
        const g = await fetchTvGame(id)
        if (!g || streamAlive) return
        const pos = positionFromMoves(g.movesSan, g.initialFen)
        const c = clocksMs(g, Date.now())
        setState((s) => ({
          ...s,
          gameId: g.id,
          white: g.white,
          black: g.black,
          fen: pos.fen,
          lastMove: pos.lastMove,
          movesSan: g.movesSan,
          meta: g,
          clocks: {
            wc: c.wMs / 1000,
            bc: c.bMs / 1000,
            turn: pos.turn,
            at: Date.now(),
            live: isLiveStatus(g.status),
          },
        }))
      }
      void poll()
      fallbackTimer = setInterval(() => void poll(), 3_000)
    }

    const stopFeed = connectTvFeed(
      selectedKey,
      (ev) => {
        streamAlive = true
        if (fallbackTimer) {
          clearInterval(fallbackTimer)
          fallbackTimer = null
        }
        setStatus('live')
        if (ev.t === 'featured') {
          const d = ev.d
          setState({
            gameId: d.id,
            orientation: d.orientation === 'black' ? 'b' : 'w',
            white: d.white,
            black: d.black,
            fen: d.fen,
            lastMove: null,
            movesSan: [],
            meta: null,
            clocks: {
              wc: d.white.seconds ?? 0,
              bc: d.black.seconds ?? 0,
              turn: turnFromFen(d.fen),
              at: Date.now(),
              live: true,
            },
          })
          void loadExport(d.id)
        } else {
          const d = ev.d
          setState((s) => {
            if (!s.gameId) return s
            const san = d.lm ? sanFromUci(s.fen, d.lm) : null
            return {
              ...s,
              fen: d.fen,
              lastMove: d.lm.length >= 4 ? { from: d.lm.slice(0, 2), to: d.lm.slice(2, 4) } : s.lastMove,
              movesSan: san ? [...s.movesSan, san] : s.movesSan,
              clocks: { wc: d.wc, bc: d.bc, turn: turnFromFen(d.fen), at: Date.now(), live: true },
            }
          })
        }
      },
      (s, failures) => {
        if (s === 'open') {
          streamAlive = true
          setStatus('live')
        } else if (failures >= 3 && !streamAlive) {
          startFallback()
        } else if (failures > 0) {
          setStatus((cur) => (cur === 'fallback' ? cur : 'reconnecting'))
        }
      },
    )

    // export refresh for opening/result, at most every 15s
    const exportTimer = setInterval(() => {
      const id = stateRef.current.gameId
      if (id && !document.hidden) void loadExport(id)
    }, 15_000)

    return () => {
      stopFeed()
      clearInterval(exportTimer)
      if (fallbackTimer) clearInterval(fallbackTimer)
    }
  }, [selectedKey, loadExport])

  const moveCount = state.movesSan.length
  useEffect(() => {
    const el = movesRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [moveCount])

  const meta = state.meta
  const live = meta ? isLiveStatus(meta.status) : state.gameId !== null
  const result = meta ? resultText(meta) : null
  const topColor: PieceColor = state.orientation === 'w' ? 'b' : 'w'

  const barFor = (color: PieceColor) => {
    const p = color === 'w' ? state.white : state.black
    const running = state.clocks?.live && state.clocks.turn === color
    return (
      <div className={`tv-bar ${running ? 'active' : ''}`}>
        <span className={`side-chip ${color}`} />
        <b className="tv-bar-name">{tvPlayerLabel(p)}</b>
        {p.rating !== undefined && <span className="hint">{p.rating}</span>}
        <span className="tv-bar-clock">
          <GameClock
            getMs={() => {
              const c = stateRef.current.clocks
              if (!c) return 0
              const ms = streamClocksMs(c, Date.now())
              return color === 'w' ? ms.wMs : ms.bMs
            }}
            running={!!running}
            lowMs={10_000}
          />
        </span>
      </div>
    )
  }

  const moveRows: { no: number; white: string; black?: string }[] = []
  for (let i = 0; i < state.movesSan.length; i += 2) {
    moveRows.push({ no: i / 2 + 1, white: state.movesSan[i], black: state.movesSan[i + 1] })
  }

  return (
    <section aria-label="Watch live games">
      <div className="tv-chips" role="tablist" aria-label="Watch channel">
        {TV_CHANNELS.map((c) => (
          <button
            key={c.key}
            role="tab"
            aria-selected={selectedKey === c.key}
            className={`btn btn-sm ${selectedKey === c.key ? 'btn-primary' : 'btn-ghost'} tv-chip`}
            onClick={() => setSelectedKey(c.key)}
          >
            {c.label}
          </button>
        ))}
        <span className="tv-status" role="status">
          {state.gameId &&
            (live ? <span className="live-badge">LIVE</span> : <span className="finished-badge">Finished</span>)}
          {status === 'reconnecting' && <span className="hint">Reconnecting…</span>}
        </span>
      </div>

      {!state.gameId ? (
        <p className="hint" role="status" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="spinner" aria-hidden="true" /> Connecting to live games…
        </p>
      ) : (
        <div className="tv-layout">
          <div className="tv-board-col">
            {barFor(topColor)}
            <SizedBoard
              fen={state.fen}
              pieceSet={settings.pieceSet}
              orientation={state.orientation}
              lastMove={state.lastMove}
              label={`Watch, ${tvPlayerLabel(state.white)} versus ${tvPlayerLabel(state.black)}`}
            />
            {barFor(state.orientation)}
          </div>
          <div className="tv-side card">
            <p className="tv-meta">
              {meta
                ? `${meta.speed} · ${meta.rated ? 'Rated' : 'Casual'}${
                    meta.clockInitialSec !== undefined
                      ? ` · ${Math.round(meta.clockInitialSec / 60)}+${meta.clockIncrementSec ?? 0}`
                      : ''
                  }${meta.variant !== 'standard' ? ` · ${meta.variant}` : ''}`
                : 'Live game'}
            </p>
            {meta?.opening && (
              <p className="hint tv-opening">
                {meta.opening.eco} {meta.opening.name}
              </p>
            )}
            {result && <p className="tv-result">{result}. Following the next game…</p>}
            <div className="tv-moves" ref={movesRef} aria-label="Moves">
              {moveRows.length === 0 && <span className="hint">No moves yet</span>}
              {moveRows.map((r) => (
                <div key={r.no} className="tv-move-row">
                  <span className="hint">{r.no}.</span>
                  <span className={moveCount === r.no * 2 - 1 ? 'tv-move-last' : ''}>{r.white}</span>
                  <span className={moveCount === r.no * 2 ? 'tv-move-last' : ''}>{r.black ?? ''}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

export function WatchPage() {
  return (
    <div className="watch-page">
      <h1 className="page-title">Watch</h1>
      <p className="hint watch-subtitle">Top games live right now. Pick a channel and follow it move by move.</p>
      <WatchSection />
    </div>
  )
}

function clockMs(game: ServerGame, color: PieceColor, now: number): number {
  const base = color === 'w' ? game.wms : game.bms
  if (game.status !== 'active') {
    if (game.result?.reason === 'timeout' && game.result.winner !== color) return 0
    return base
  }
  if (game.turn !== color) return base
  const elapsed = now - new Date(game.last_move_at).getTime()
  return Math.max(0, base - Math.max(0, elapsed))
}

export function SpectatePage({ gameId }: { gameId: string }) {
  const settings = useSettings()
  const [game, setGame] = useState<ServerGame | null>(null)
  const [names, setNames] = useState<{ w: string; b: string }>({ w: 'White', b: 'Black' })
  const [flipped, setFlipped] = useState(false)
  const [missing, setMissing] = useState(false)
  const movesRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let dead = false
    const load = async () => {
      const g = await fetchWatchGame(gameId)
      if (dead) return
      if (!g) {
        setMissing(true)
        return
      }
      setGame(g)
      try {
        const players = await fetchPlayers(g)
        if (!dead)
          setNames({
            w: players.white?.username ?? 'White',
            b: players.black?.username ?? 'Black',
          })
      } catch {
        /* keep defaults */
      }
    }
    void load()
    const id = setInterval(() => void load(), 4000)
    return () => {
      dead = true
      clearInterval(id)
    }
  }, [gameId])

  const moveCount = game?.moves.length ?? 0
  useEffect(() => {
    const el = movesRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [moveCount])

  if (missing) {
    return (
      <div className="page-narrow">
        <h1 className="page-title">Game not found</h1>
        <p className="hint">
          This game is not available to watch. <Link to="/watch">Back to live games</Link>
        </p>
      </div>
    )
  }
  if (!game) {
    return (
      <div className="center-page">
        <div className="spinner" />
      </div>
    )
  }

  const bottom: PieceColor = flipped ? 'b' : 'w'
  const top: PieceColor = flipped ? 'w' : 'b'
  const last = game.moves[game.moves.length - 1]
  const lastMove = last ? { from: last.uci.slice(0, 2), to: last.uci.slice(2, 4) } : null
  const over = game.status === 'over' || game.status === 'aborted'

  const stripFor = (color: PieceColor, isTop: boolean) => (
    <PlayerStrip
      top={isTop}
      name={names[color]}
      avatarSeed={names[color]}
      pieceSet={settings.pieceSet}
      active={!over && game.turn === color}
      subtitle={color === 'w' ? 'White' : 'Black'}
      clock={
        game.tc ? (
          <GameClock
            getMs={() => clockMs(game, color, Date.now())}
            running={!over && game.status === 'active' && game.turn === color}
            lowMs={Math.min(15_000, Math.floor((game.tc.base ?? 600_000) / 6))}
          />
        ) : (
          <GameClock untimed getMs={() => 0} running={false} />
        )
      }
    />
  )

  return (
    <div className="game-layout" style={{ maxWidth: 900, margin: '0 auto' }}>
      <div className="game-main">
        {stripFor(top, true)}
        <div className="board-slot">
          <Board
            fen={game.fen}
            orientation={bottom}
            pieceSet={settings.pieceSet}
            coords={settings.coords}
            lastMove={lastMove}
            ariaLabel={`Spectating ${names.w} versus ${names.b}`}
          />
        </div>
        {stripFor(bottom, false)}
      </div>
      <div className="game-side" data-tab="moves">
        <div className="pane" data-pane="moves">
          <div className="side-head">
            <b>
              {names.w} vs {names.b}
            </b>
            {over ? <span className="finished-badge">Finished</span> : <span className="live-badge">LIVE</span>}
          </div>
          <div className="card" style={{ padding: 12 }}>
            <p style={{ margin: 0, fontSize: 14 }}>
              {game.tc?.label ?? 'Correspondence'} · {game.rated ? 'Rated' : 'Casual'}
              {over && game.result
                ? ` · ${game.result.winner ? `${game.result.winner === 'w' ? names.w : names.b} won (${game.result.reason})` : `Draw (${game.result.reason})`}`
                : ` · ${game.turn === 'w' ? names.w : names.b} to move`}
            </p>
          </div>
          <div className="card" ref={movesRef} style={{ padding: 12, maxHeight: 260, overflowY: 'auto' }}>
            <div style={{ fontFamily: 'var(--mono)', fontSize: 13.5, lineHeight: 1.7 }}>
              {game.moves.length === 0 && <span className="hint">No moves yet</span>}
              {game.moves.map((m, i) => (
                <span key={i} style={{ marginRight: 8, fontWeight: i === game.moves.length - 1 ? 700 : 400 }}>
                  {i % 2 === 0 && <span className="hint">{i / 2 + 1}. </span>}
                  {m.san}
                </span>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-sm" onClick={() => setFlipped((f) => !f)}>
              ⇅ Flip
            </button>
            <Link to="/watch" className="btn btn-sm btn-ghost">
              ← All live games
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}
