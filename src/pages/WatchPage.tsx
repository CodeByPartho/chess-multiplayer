import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useRoute } from '@/router'
import { Board } from '@/board/Board'
import { GameClock } from '@/components/Clock'
import { PlayerStrip } from '@/components/PlayerStrip'
import { useSettings } from '@/lib/settings'
import { fetchLiveGames, fetchWatchGame, type LiveGameRow } from '@/net/socialClient'
import { fetchPlayers, type ServerGame } from '@/net/gameClient'
import {
  clocksMs,
  fetchTvChannels,
  fetchTvGame,
  isLiveStatus,
  positionFromMoves,
  resultText,
  type TvChannel,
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

function TurnDot({ turn, name }: { turn: string; name: string }) {
  return (
    <span className="watch-turn" title={`${name} to move`}>
      <span className={`side-chip ${turn === 'w' ? 'w' : 'b'}`} />
      {name} to move
    </span>
  )
}

function gameMeta(g: LiveGameRow): string {
  return `${g.tc_label} · ${g.rated ? 'Rated' : 'Casual'} · Move ${Math.floor(g.moves_count / 2) + 1}`
}

function tvPlayerLabel(p: TvPlayer): string {
  return p.title ? `${p.title} ${p.name}` : p.name
}

/**
 * Lichess TV: top live games from lichess.org, polled politely
 * (game 3s, channels 30s, one request in flight, paused while hidden).
 * Follows the selected channel to its next game when one ends.
 */
function LichessTvSection() {
  const settings = useSettings()
  const [channels, setChannels] = useState<TvChannel[]>([])
  const [selectedKey, setSelectedKey] = useState('best')
  const [game, setGame] = useState<TvGame | null>(null)
  const [failed, setFailed] = useState(false)
  const channelsBusy = useRef(false)
  const gameBusy = useRef(false)
  const movesRef = useRef<HTMLDivElement>(null)

  const channel = channels.find((c) => c.key === selectedKey) ?? channels[0] ?? null
  const targetGameId = channel?.gameId ?? null
  const targetRef = useRef<string | null>(null)
  targetRef.current = targetGameId

  const loadChannels = useCallback(async () => {
    if (channelsBusy.current || document.hidden) return
    channelsBusy.current = true
    try {
      const rows = await fetchTvChannels()
      if (rows) {
        setChannels(rows)
        setFailed(false)
      } else {
        setFailed(true)
      }
    } finally {
      channelsBusy.current = false
    }
  }, [])

  const loadGame = useCallback(async () => {
    const id = targetRef.current
    if (!id || gameBusy.current || document.hidden) return
    gameBusy.current = true
    try {
      const g = await fetchTvGame(id)
      // keep the last good game on failure; ignore a stale response if
      // the channel moved on while this request was in flight
      if (g && targetRef.current === id) {
        setGame(g)
        setFailed(false)
      } else if (!g) {
        setFailed(true)
      }
    } finally {
      gameBusy.current = false
    }
  }, [])

  useEffect(() => {
    void loadChannels()
    const chId = setInterval(() => void loadChannels(), 30_000)
    const gId = setInterval(() => void loadGame(), 3_000)
    const onVisible = () => {
      if (!document.hidden) {
        void loadChannels()
        void loadGame()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(chId)
      clearInterval(gId)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [loadChannels, loadGame])

  // follow the channel: fetch as soon as its featured game changes
  useEffect(() => {
    if (targetGameId) void loadGame()
  }, [targetGameId, loadGame])

  const position = useMemo(
    () => (game ? positionFromMoves(game.movesSan, game.initialFen) : null),
    [game],
  )
  const moveCount = game?.movesSan.length ?? 0
  useEffect(() => {
    const el = movesRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [moveCount])

  const orientation: PieceColor = channel?.color === 'black' ? 'b' : 'w'
  const topColor: PieceColor = orientation === 'w' ? 'b' : 'w'
  const live = game ? isLiveStatus(game.status) : false
  const result = game ? resultText(game) : null

  const barFor = (color: PieceColor) => {
    if (!game) return null
    const p = color === 'w' ? game.white : game.black
    const clocks = clocksMs(game, Date.now())
    return (
      <div className={`tv-bar ${clocks.running === color ? 'active' : ''}`}>
        <span className={`side-chip ${color}`} />
        <b className="tv-bar-name">{tvPlayerLabel(p)}</b>
        {p.rating !== undefined && <span className="hint">{p.rating}</span>}
        <span className="tv-bar-clock">
          <GameClock
            getMs={() => {
              const c = clocksMs(game, Date.now())
              return color === 'w' ? c.wMs : c.bMs
            }}
            running={clocks.running === color}
            lowMs={10_000}
          />
        </span>
      </div>
    )
  }

  const moveRows: { no: number; white: string; black?: string }[] = []
  if (game) {
    for (let i = 0; i < game.movesSan.length; i += 2) {
      moveRows.push({ no: i / 2 + 1, white: game.movesSan[i], black: game.movesSan[i + 1] })
    }
  }

  return (
    <section className="card watch-featured tv-section" aria-label="Lichess TV live games">
      <div className="watch-featured-head">
        {live ? <span className="live-badge">LIVE</span> : <span className="finished-badge">Finished</span>}
        <b>Lichess TV</b>
        <span className="hint">Top games live from lichess.org</span>
      </div>

      {channels.length > 0 && (
        <div className="tv-chips" role="tablist" aria-label="Lichess TV channel">
          {channels.map((c) => (
            <button
              key={c.key}
              role="tab"
              aria-selected={channel?.key === c.key}
              className={`btn btn-sm ${channel?.key === c.key ? 'btn-primary' : 'btn-ghost'} tv-chip`}
              onClick={() => setSelectedKey(c.key)}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}

      {!game && (
        <p className="hint">
          {failed ? 'Could not reach Lichess right now. Retrying…' : 'Loading the live Lichess game…'}
        </p>
      )}

      {game && position && (
        <div className="tv-layout">
          <div className="tv-board-col">
            {barFor(topColor)}
            <SizedBoard
              fen={position.fen}
              pieceSet={settings.pieceSet}
              max={560}
              orientation={orientation}
              lastMove={position.lastMove}
              label={`Lichess TV, ${tvPlayerLabel(game.white)} versus ${tvPlayerLabel(game.black)}`}
            />
            {barFor(orientation)}
          </div>
          <div className="tv-side">
            <p className="tv-meta">
              {game.speed} · {game.rated ? 'Rated' : 'Casual'}
              {game.clockInitialSec !== undefined &&
                ` · ${Math.round(game.clockInitialSec / 60)}+${game.clockIncrementSec ?? 0}`}
              {game.variant !== 'standard' && ` · ${game.variant}`}
            </p>
            {game.opening && (
              <p className="hint tv-opening">
                {game.opening.eco} {game.opening.name}
              </p>
            )}
            {result && <p className="tv-result">{result}. Following the next game on this channel…</p>}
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
            <a
              className="btn btn-sm btn-primary"
              href={`https://lichess.org/${game.id}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Live from Lichess, watch on lichess.org
            </a>
          </div>
        </div>
      )}
    </section>
  )
}

export function WatchPage() {
  const { navigate } = useRoute()
  const settings = useSettings()
  const [games, setGames] = useState<LiveGameRow[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let dead = false
    const load = async () => {
      try {
        const rows = await fetchLiveGames()
        if (!dead) {
          setGames(rows)
          setLoading(false)
        }
      } catch {
        /* keep the previous list on a failed refresh, no flicker */
        if (!dead) setLoading(false)
      }
    }
    void load()
    const id = setInterval(() => void load(), 5_000)
    return () => {
      dead = true
      clearInterval(id)
    }
  }, [])

  const [featured, ...rest] = games

  return (
    <div className="watch-page">
      <h1 className="page-title">Watch</h1>
      <p className="hint" style={{ marginBottom: 14 }}>
        Live games being played right now, updating every few seconds. Open one to follow it move by move.
      </p>
      <LichessTvSection />
      <h2 className="watch-grid-title">Live on FreeChess</h2>
      {loading && games.length === 0 && <p className="hint">Loading live games…</p>}
      {!loading && games.length === 0 && (
        <div className="card watch-empty">
          <h3 style={{ margin: '0 0 6px', fontSize: 16 }}>No live games right now</h3>
          <p className="hint" style={{ margin: '0 0 14px' }}>
            When someone starts a game it shows up here within seconds. Be the first on the board.
          </p>
          <Link to="/play" className="btn btn-primary">
            Play a game
          </Link>
        </div>
      )}

      {featured && (
        <section className="card watch-featured" aria-label="Featured live game">
          <div className="watch-featured-head">
            <span className="live-badge">LIVE</span>
            <b>
              {featured.white_name} vs {featured.black_name}
            </b>
            <span className="hint">{gameMeta(featured)}</span>
            <TurnDot turn={featured.turn} name={featured.turn === 'w' ? featured.white_name : featured.black_name} />
          </div>
          <button
            className="watch-featured-board"
            onClick={() => navigate(`/watch/${featured.id}`)}
            aria-label={`Watch ${featured.white_name} versus ${featured.black_name}`}
          >
            <SizedBoard
              fen={featured.fen}
              pieceSet={settings.pieceSet}
              max={560}
              label={`Featured game, ${featured.white_name} versus ${featured.black_name}`}
            />
          </button>
          <div className="watch-featured-foot">
            <span className="hint">Featured game</span>
            <button className="btn btn-sm btn-primary" onClick={() => navigate(`/watch/${featured.id}`)}>
              Watch this game
            </button>
          </div>
        </section>
      )}

      {rest.length > 0 && (
        <>
          <h2 className="watch-grid-title">More live games</h2>
          <div className="watch-grid">
            {rest.map((g) => (
              <button key={g.id} className="card watch-card" onClick={() => navigate(`/watch/${g.id}`)}>
                <SizedBoard fen={g.fen} pieceSet={settings.pieceSet} label={`${g.white_name} versus ${g.black_name}`} />
                <span className="watch-card-names">
                  <span className="side-chip w" /> {g.white_name}
                  <span className="hint"> vs </span>
                  <span className="side-chip b" /> {g.black_name}
                </span>
                <span className="watch-card-meta">{gameMeta(g)}</span>
                <TurnDot turn={g.turn} name={g.turn === 'w' ? g.white_name : g.black_name} />
              </button>
            ))}
          </div>
        </>
      )}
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
