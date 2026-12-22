import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useRoute } from '@/router'
import { loadIdentity, type Pool } from '@/lib/identity'
import type { Color, TimeControl } from '@/lib/chess/types'
import {
  applyUserResult,
  createArenaState,
  levelForRating,
  pickOpponent,
  sortStandings,
  type ArenaMeta,
  type ArenaOutcome,
  type ArenaPlayer,
  type ArenaState,
} from '@/game/arena'
import { clockLabel, fetchLichessTournaments, formatCountdown } from '@/net/lichessTournaments'
import { ComputerGame } from './ComputerPage'

const storageKey = (id: string) => `fc.arena.${id}`

function loadState(id: string): ArenaState | null {
  try {
    const raw = localStorage.getItem(storageKey(id))
    if (!raw) return null
    const parsed = JSON.parse(raw) as ArenaState
    if (!parsed.meta || !Array.isArray(parsed.players)) return null
    return parsed
  } catch {
    return null
  }
}

function saveState(state: ArenaState): void {
  try {
    localStorage.setItem(storageKey(state.meta.id), JSON.stringify(state))
  } catch {
    /* private mode: arena still works for the session */
  }
}

function poolFor(clockLimitSec: number): Pool {
  if (clockLimitSec < 180) return 'bullet'
  if (clockLimitSec < 600) return 'blitz'
  return 'rapid'
}

function tcFor(meta: ArenaMeta): TimeControl {
  const type = meta.clockLimitSec < 180 ? 'bullet' : meta.clockLimitSec < 600 ? 'blitz' : 'rapid'
  return {
    base: meta.clockLimitSec * 1000,
    inc: meta.clockIncrementSec * 1000,
    type,
    label: clockLabel(meta.clockLimitSec, meta.clockIncrementSec),
  }
}

interface ActiveGame {
  opponent: ArenaPlayer
  userColor: Color
  key: number
}

export default function ArenaPage({ arenaId }: { arenaId: string }) {
  const { navigate } = useRoute()
  const identity = useMemo(() => loadIdentity(), [])
  const [state, setState] = useState<ArenaState | null>(() => loadState(arenaId))
  const [missing, setMissing] = useState(false)
  const [game, setGame] = useState<ActiveGame | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const settledRef = useRef(false)

  const persist = useCallback((next: ArenaState) => {
    saveState(next)
    setState(next)
  }, [])

  // first entry: find the tournament, create the arena field
  useEffect(() => {
    if (state) return
    let dead = false
    void (async () => {
      const lists = await fetchLichessTournaments()
      if (dead) return
      const t = lists
        ? [...lists.started, ...lists.upcoming, ...lists.finished].find((x) => x.id === arenaId)
        : undefined
      if (!t) {
        setMissing(true)
        return
      }
      const meta: ArenaMeta = {
        id: t.id,
        name: t.fullName,
        clockLimitSec: t.clockLimitSec,
        clockIncrementSec: t.clockIncrementSec,
        minutes: t.minutes,
        rated: t.rated,
        variantName: t.variantName,
        perfName: t.perfName,
        startsAt: t.startsAt,
        finishesAt: t.finishesAt,
        maxRating: t.maxRating,
        nbPlayers: t.nbPlayers,
      }
      // identity ratings sit on the 200 scale; arena ratings use the
      // standard scale, 1300 higher
      const userRating = identity.ratings[poolFor(meta.clockLimitSec)].rating + 1300
      persist(createArenaState(meta, { name: identity.username, rating: userRating }, Date.now()))
    })()
    return () => {
      dead = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arenaId])

  // a game left unfinished by a refresh/close counts as a loss, once
  useEffect(() => {
    if (!state || settledRef.current) return
    settledRef.current = true
    if (state.pendingOpponentId && !game) {
      persist(applyUserResult(state, state.pendingOpponentId, 'loss'))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state !== null])

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(id)
  }, [])

  if (missing) {
    return (
      <div className="page-narrow">
        <h1 className="page-title">Tournaments</h1>
        <p className="hint">
          This tournament is not available. <Link to="/tournaments">Back to tournaments</Link>
        </p>
      </div>
    )
  }
  if (!state) {
    return (
      <div className="center-page">
        <div className="spinner" />
      </div>
    )
  }

  const { meta } = state
  const live = now >= meta.startsAt && now < meta.finishesAt
  const upcoming = now < meta.startsAt
  const ended = now >= meta.finishesAt
  const me = state.players.find((p) => p.isUser)!
  const standings = sortStandings(state.players)
  const myRank = standings.findIndex((p) => p.isUser) + 1

  const playGame = () => {
    if (!live || game) return
    const opponent = pickOpponent(state)
    const next = { ...state, pendingOpponentId: opponent.id }
    persist(next)
    setGame({ opponent, userColor: state.userColorNext, key: Date.now() })
  }

  const onGameEnd = (outcome: ArenaOutcome) => {
    if (!game) return
    setState((cur) => {
      if (!cur || cur.pendingOpponentId !== game.opponent.id) return cur
      const next = applyUserResult(cur, game.opponent.id, outcome)
      saveState(next)
      return next
    })
  }

  if (game) {
    return (
      <ComputerGame
        key={game.key}
        setup={{
          level: levelForRating(game.opponent.rating),
          championId: null,
          userColor: game.userColor,
          tc: tcFor(meta),
        }}
        arenaOpponent={{ name: game.opponent.name, rating: game.opponent.rating }}
        userRating={me.rating}
        onGameEnd={onGameEnd}
        backLabel="Back to arena"
        onBack={() => setGame(null)}
        onRematch={() => setGame(null)}
      />
    )
  }

  return (
    <div className="page-narrow">
      <p className="hint" style={{ marginBottom: 6 }}>
        <Link to="/tournaments">← Tournaments</Link>
      </p>
      <h1 className="page-title" style={{ marginBottom: 4 }}>
        {meta.name}
      </h1>
      <p className="hint" style={{ marginBottom: 14 }}>
        {meta.perfName || meta.variantName} · {clockLabel(meta.clockLimitSec, meta.clockIncrementSec)} ·{' '}
        {meta.minutes} min · {meta.rated ? 'Rated' : 'Casual'}
        {meta.maxRating !== undefined ? ` · max rating ${meta.maxRating}` : ''} · {state.players.length} players
      </p>

      <div className="card" style={{ padding: 14, marginBottom: 14 }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          {live && <span className="live-badge">LIVE</span>}
          <span className="arena-countdown" style={{ fontSize: 16 }}>
            {live
              ? `ends in ${formatCountdown(meta.finishesAt - now)}`
              : upcoming
                ? `starts in ${formatCountdown(meta.startsAt - now)}`
                : 'finished'}
          </span>
          <span className="hint">
            You are #{myRank} with {me.points} pts ({me.wins}W {me.draws}D {me.losses}L)
            {me.streak >= 2 ? ` · winning streak ${me.streak}` : ''}
          </span>
          <span style={{ marginLeft: 'auto' }}>
            <button className="btn btn-primary" disabled={!live} onClick={playGame}>
              {upcoming ? 'Waiting to start' : ended ? 'Tournament finished' : me.games === 0 ? 'Play first game' : 'Play next game'}
            </button>
          </span>
        </div>
        <p className="hint" style={{ margin: '10px 0 0' }}>
          Win = 2 points, draw = 1, loss = 0. A win while on a winning streak pays a bonus point.
          {upcoming ? ' You are in the lobby; play opens when the tournament starts.' : ''}
          {ended ? ' Final standings below.' : ''}
        </p>
      </div>

      <h2 className="arena-section-title">Standings</h2>
      <div className="card" style={{ padding: '6px 14px' }}>
        {standings.map((p, i) => (
          <div key={p.id} className={`standing-row ${p.isUser ? 'me' : ''}`}>
            <span className={`standing-rank ${i < 3 ? 'top' : ''}`}>{i + 1}.</span>
            <span style={{ fontWeight: p.isUser ? 700 : 400 }}>{p.name}</span>
            {p.isUser && <span className="hint">(you)</span>}
            <span className="hint">{p.rating}</span>
            {p.streak >= 2 && <span className="hint">streak {p.streak}</span>}
            <span style={{ marginLeft: 'auto' }}>
              <b>{p.points}</b> pts{' '}
              <span className="hint">
                {p.wins}W {p.draws}D {p.losses}L · {p.games} games
              </span>
            </span>
          </div>
        ))}
      </div>

      <p className="hint" style={{ marginTop: 14 }}>
        <button className="btn btn-sm btn-ghost" onClick={() => navigate('/tournaments')}>
          Leave arena
        </button>{' '}
        Your place and points are saved on this device; come back any time while it runs.
      </p>
    </div>
  )
}
