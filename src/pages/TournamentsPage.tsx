import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useRoute } from '@/router'
import { useToast } from '@/components/Toast'
import { copyText } from '@/lib/clipboard'
import { useAuth } from '@/net/auth'
import { onlineEnabled } from '@/net/supabase'
import { createInvite } from '@/net/gameClient'
import { startQueue } from '@/net/queue'
import {
  createTournament,
  fetchMyFinishedGames,
  fetchStandings,
  fetchTournaments,
  recordTournamentGame,
  type StandingRow,
  type Tournament,
} from '@/net/socialClient'
import type { TimeControl } from '@/lib/chess/types'
import {
  clockLabel,
  fetchLichessTournaments,
  formatCountdown,
  type LichessTournament,
  type LichessTournamentLists,
} from '@/net/lichessTournaments'

const TC_PRESETS: { label: string; tc: TimeControl }[] = [
  { label: '1 + 0 Bullet', tc: { type: 'bullet', base: 60_000, inc: 0, label: '1 + 0' } },
  { label: '3 + 2 Blitz', tc: { type: 'blitz', base: 180_000, inc: 2000, label: '3 + 2' } },
  { label: '5 + 0 Blitz', tc: { type: 'blitz', base: 300_000, inc: 0, label: '5 + 0' } },
  { label: '10 + 0 Rapid', tc: { type: 'rapid', base: 600_000, inc: 0, label: '10 + 0' } },
]

type Phase = 'live' | 'upcoming' | 'ended'

function phase(t: Tournament, now: number): Phase {
  if (now < new Date(t.starts_at).getTime()) return 'upcoming'
  if (now > new Date(t.ends_at).getTime()) return 'ended'
  return 'live'
}

function fmtCountdown(ms: number): string {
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


/**
 * Lichess arena tournaments from the public Lichess API, refreshed every
 * 60s, paused while the tab is hidden, last good data kept on failure.
 */
function LichessTournamentsSection() {
  const { navigate } = useRoute()
  const [data, setData] = useState<LichessTournamentLists | null>(null)
  const [failed, setFailed] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const busyRef = useRef(false)

  const load = useCallback(async () => {
    if (busyRef.current || document.hidden) return
    busyRef.current = true
    try {
      const rows = await fetchLichessTournaments()
      if (rows) {
        setData(rows)
        setFailed(false)
      } else {
        setFailed(true)
      }
    } finally {
      busyRef.current = false
    }
  }, [])

  useEffect(() => {
    void load()
    const id = setInterval(() => void load(), 60_000)
    const tick = setInterval(() => setNow(Date.now()), 1_000)
    const onVisible = () => {
      if (!document.hidden) void load()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(id)
      clearInterval(tick)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [load])

  const renderCard = (t: LichessTournament, kind: 'started' | 'upcoming' | 'finished') => (
    <div key={t.id} className="card" style={{ padding: 14 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <b style={{ fontSize: 16 }}>{t.fullName}</b>
        {kind === 'started' && <span className="live-badge">LIVE</span>}
        {kind === 'started' && (
          <span className="arena-countdown">ends in {formatCountdown(t.finishesAt - now)}</span>
        )}
        {kind === 'upcoming' && (
          <span className="arena-countdown">starts in {formatCountdown(t.startsAt - now)}</span>
        )}
        {kind === 'finished' && <span className="hint">finished</span>}
        <span style={{ marginLeft: 'auto' }}>
          {kind === 'finished' ? (
            <button
              className="btn btn-sm"
              disabled={!localStorage.getItem(`fc.arena.${t.id}`)}
              onClick={() => navigate(`/tournaments/${t.id}`)}
            >
              {localStorage.getItem(`fc.arena.${t.id}`) ? 'View standings' : 'Finished'}
            </button>
          ) : (
            <button className="btn btn-sm btn-primary" onClick={() => navigate(`/tournaments/${t.id}`)}>
              {kind === 'upcoming' ? 'Enter lobby' : 'Play'}
            </button>
          )}
        </span>
      </div>
      <p className="hint" style={{ margin: '8px 0 0' }}>
        {t.perfName || t.variantName}
        {t.variantName !== 'Standard' && t.perfName !== t.variantName ? ` · ${t.variantName}` : ''} ·{' '}
        {clockLabel(t.clockLimitSec, t.clockIncrementSec)} · {t.minutes} min · {t.rated ? 'Rated' : 'Casual'} ·{' '}
        {t.nbPlayers} players
        {t.maxRating !== undefined ? ` · max rating ${t.maxRating}` : ''}
      </p>
    </div>
  )

  const groups: { key: 'started' | 'upcoming' | 'finished'; title: string; items: LichessTournament[] }[] = data
    ? [
        { key: 'started', title: 'Started', items: data.started },
        { key: 'upcoming', title: 'Upcoming', items: data.upcoming },
        { key: 'finished', title: 'Finished', items: data.finished },
      ]
    : []

  return (
    <section aria-label="Tournaments">
      <h2 className="arena-section-title">Tournaments</h2>
      <p className="hint" style={{ marginBottom: 14 }}>
        Arena tournaments running right now. Enter one and play your games here: win = 2 points,
        draw = 1, and a win on a winning streak pays a bonus point.
      </p>
      {!data &&
        (failed ? (
          <p className="hint" role="status">
            Could not reach the tournaments right now. Retrying…
          </p>
        ) : (
          <p className="hint" role="status" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="spinner" aria-hidden="true" /> Loading tournaments…
          </p>
        ))}
      {data && failed && <p className="hint">Showing the last update. Retrying…</p>}
      {groups.map(
        (g) =>
          g.items.length > 0 && (
            <section key={g.key} aria-label={`${g.title} tournaments`}>
              <h3 className="arena-section-title">{g.title}</h3>
              <div style={{ display: 'grid', gap: 10 }}>{g.items.map((t) => renderCard(t, g.key))}</div>
            </section>
          ),
      )}
    </section>
  )
}

export default function TournamentsPage() {
  const toast = useToast()
  const auth = useAuth()
  const { navigate } = useRoute()
  const [list, setList] = useState<Tournament[]>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const [standings, setStandings] = useState<StandingRow[]>([])
  const [name, setName] = useState('')
  const [hours, setHours] = useState(24)
  const [tcIdx, setTcIdx] = useState(2)
  const [link, setLink] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [queueFor, setQueueFor] = useState<string | null>(null)
  const stopQueueRef = useRef<(() => void) | null>(null)
  const queueForRef = useRef<string | null>(null)
  const autoScoredRef = useRef<Set<string>>(new Set())

  const signedIn = !!auth.user && !auth.isGuest && onlineEnabled
  const myId = auth.user?.id ?? null

  const load = useCallback(async () => {
    setList(await fetchTournaments())
  }, [])

  useEffect(() => {
    void load()
    const id = setInterval(() => void load(), 30_000)
    return () => clearInterval(id)
  }, [load])

  // one-second tick drives every countdown on the page
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(id)
  }, [])

  const refreshStandings = useCallback(async (id: string) => {
    setStandings(await fetchStandings(id))
  }, [])

  const scoreMine = useCallback(
    async (t: Tournament, quiet: boolean) => {
      const games = await fetchMyFinishedGames(t.starts_at)
      let scored = 0
      let skipped = 0
      for (const g of games) {
        try {
          await recordTournamentGame(t.id, g.id)
          scored++
        } catch {
          skipped++ // already scored, wrong time control, or outside window
        }
      }
      if (!quiet) {
        toast.show(
          scored > 0 ? `Scored ${scored} game${scored === 1 ? '' : 's'}` : 'No new games to score',
          scored > 0 ? undefined : 'info',
        )
        if (skipped > 0 && scored === 0)
          toast.show('Games must use the arena time control and finish inside its window', 'info')
      }
      await refreshStandings(t.id)
      return scored
    },
    [refreshStandings, toast],
  )

  // standings: load on open, auto-refresh while open, and auto-score my
  // finished games once per arena when I open a live or ended one
  useEffect(() => {
    if (!openId) return
    const t = list.find((x) => x.id === openId)
    void refreshStandings(openId)
    if (t && signedIn && phase(t, Date.now()) !== 'upcoming' && !autoScoredRef.current.has(openId)) {
      autoScoredRef.current.add(openId)
      void scoreMine(t, true).catch(() => {})
    }
    const id = setInterval(() => void refreshStandings(openId), 15_000)
    return () => clearInterval(id)
    // list identity changes on reload; only re-run when the open arena changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, signedIn])

  // never leave a queue running behind us
  useEffect(
    () => () => {
      stopQueueRef.current?.()
      stopQueueRef.current = null
    },
    [],
  )

  const create = async () => {
    if (!name.trim()) return
    setBusy(true)
    try {
      await createTournament(name.trim(), hours, TC_PRESETS[tcIdx].tc)
      setName('')
      toast.show('Arena created')
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    }
    setBusy(false)
  }

  const playQueued = (t: Tournament) => {
    if (queueFor) return
    setQueueFor(t.id)
    setLink(null)
    void startQueue(t.tc, false, (e) => {
      if (e.type === 'matched') {
        stopQueueRef.current = null
        setQueueFor(null)
        navigate(`/play/${e.gameId}`)
      } else if (e.type === 'error') {
        stopQueueRef.current = null
        setQueueFor(null)
        toast.error(e.message)
      }
    }).then((stop) => {
      // if the user already cancelled while connecting, stop immediately
      if (stopQueueRef.current === null && queueForRef.current !== t.id) stop()
      else stopQueueRef.current = stop
    })
  }
  queueForRef.current = queueFor

  const cancelQueue = () => {
    stopQueueRef.current?.()
    stopQueueRef.current = null
    setQueueFor(null)
  }

  const playInvite = async (t: Tournament) => {
    setBusy(true)
    try {
      const created = await createInvite(t.tc, false, 'random')
      setLink(`${window.location.origin}/invite/${created.code}`)
      setOpenId(t.id)
    } catch {
      toast.error('Could not create the game')
    }
    setBusy(false)
  }

  const sections: { key: Phase; title: string; items: Tournament[] }[] = [
    { key: 'live', title: 'Live now', items: list.filter((t) => phase(t, now) === 'live') },
    { key: 'upcoming', title: 'Upcoming', items: list.filter((t) => phase(t, now) === 'upcoming') },
    { key: 'ended', title: 'Finished', items: list.filter((t) => phase(t, now) === 'ended') },
  ]

  const renderArena = (t: Tournament) => {
    const ph = phase(t, now)
    const queueing = queueFor === t.id
    return (
      <div key={t.id} className="card" style={{ padding: 14 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
          <b style={{ fontSize: 16 }}>{t.name}</b>
          <span className="hint">{t.tc.label} · Casual</span>
          {ph === 'live' && <span className="live-badge">LIVE</span>}
          {ph === 'live' && (
            <span className="arena-countdown" aria-label="Time left in this arena">
              ends in {fmtCountdown(new Date(t.ends_at).getTime() - now)}
            </span>
          )}
          {ph === 'upcoming' && (
            <span className="arena-countdown">starts in {fmtCountdown(new Date(t.starts_at).getTime() - now)}</span>
          )}
          {ph === 'ended' && <span className="hint">ended {new Date(t.ends_at).toLocaleString()}</span>}
          <span style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button className="btn btn-sm" onClick={() => setOpenId(openId === t.id ? null : t.id)}>
              {openId === t.id ? 'Hide standings' : 'Standings'}
            </button>
            {ph === 'live' && !queueing && (
              <>
                <button
                  className="btn btn-sm btn-primary"
                  disabled={busy || !signedIn || !!queueFor}
                  onClick={() => playQueued(t)}
                >
                  Play
                </button>
                <button className="btn btn-sm" disabled={busy || !signedIn || !!queueFor} onClick={() => void playInvite(t)}>
                  Invite link
                </button>
              </>
            )}
            {queueing && (
              <button className="btn btn-sm" onClick={cancelQueue}>
                Cancel search
              </button>
            )}
          </span>
        </div>
        {queueing && (
          <p className="hint" style={{ margin: '10px 0 0' }} role="status">
            Searching for an opponent at {t.tc.label}… you will be taken straight into the game when one is found.
          </p>
        )}
        {ph === 'live' && !signedIn && <p className="hint" style={{ margin: '8px 0 0' }}>Sign in to play in this arena.</p>}
        {link && openId === t.id && (
          <p style={{ margin: '8px 0 0', fontSize: 13.5 }}>
            Share this link with your opponent: <code className="mono">{link}</code>{' '}
            <button className="btn btn-sm" onClick={() => void copyText(link).then(() => toast.show('Link copied'))}>
              Copy
            </button>
          </p>
        )}
        {openId === t.id && (
          <div style={{ marginTop: 10 }}>
            {standings.length === 0 && <p className="hint">No points yet. Finish a game at this time control and it counts here.</p>}
            {standings.map((r, i) => (
              <div key={r.user_id} className={`standing-row ${myId && r.user_id === myId ? 'me' : ''}`}>
                <span className={`standing-rank ${i < 3 ? 'top' : ''}`}>{i + 1}.</span>
                <Link to={`/@${r.username}`}>{r.username}</Link>
                {myId && r.user_id === myId && <span className="hint">(you)</span>}
                <span style={{ marginLeft: 'auto' }}>
                  <b>{Number(r.points)}</b> pts{' '}
                  <span className="hint">
                    {r.wins} wins / {r.games} games
                  </span>
                </span>
              </div>
            ))}
            {signedIn && ph !== 'upcoming' && (
              <button
                className="btn btn-sm"
                style={{ marginTop: 8 }}
                disabled={busy}
                onClick={() => {
                  setBusy(true)
                  void scoreMine(t, false).finally(() => setBusy(false))
                }}
              >
                Score my finished games
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="page-narrow">
      <h1 className="page-title">Tournaments</h1>
      <LichessTournamentsSection />

      <h2 className="arena-section-title" style={{ marginTop: 28 }}>
        FreeChess arenas
      </h2>
      <p className="hint" style={{ marginBottom: 14 }}>
        Arena format: play as many games as you like inside the window. Win = 2 points, draw = 1, and a win while on a
        winning streak pays a bonus point. Hit Play and we pair you with another arena player at the arena time control.
        Points are scored from finished games, verified on the server.
      </p>

      {list.length === 0 && <p className="hint">No FreeChess arenas yet. Create the first one below.</p>}
      {sections.map(
        (sec) =>
          sec.items.length > 0 && (
            <section key={sec.key} aria-label={sec.title}>
              <h2 className="arena-section-title">{sec.title}</h2>
              <div style={{ display: 'grid', gap: 10 }}>{sec.items.map(renderArena)}</div>
            </section>
          ),
      )}

      <div className="card" style={{ padding: 14, marginTop: 22 }}>
        <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>Create an arena</h3>
        {!signedIn && <p className="hint">Sign in to create a tournament.</p>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input className="input" placeholder="Arena name" value={name} onChange={(e) => setName(e.target.value)} style={{ flex: '1 1 180px' }} />
          <select className="input" value={tcIdx} onChange={(e) => setTcIdx(Number(e.target.value))} aria-label="Time control">
            {TC_PRESETS.map((p, i) => (
              <option key={p.label} value={i}>
                {p.label}
              </option>
            ))}
          </select>
          <select className="input" value={hours} onChange={(e) => setHours(Number(e.target.value))} aria-label="Duration">
            <option value={1}>1 hour</option>
            <option value={2}>2 hours</option>
            <option value={6}>6 hours</option>
            <option value={24}>24 hours</option>
            <option value={72}>3 days</option>
          </select>
          <button className="btn btn-primary" disabled={!signedIn || busy || !name.trim()} onClick={() => void create()}>
            Create
          </button>
        </div>
      </div>

      <p className="hint" style={{ marginTop: 14 }}>
        More ways to compete: <Link to="/leagues">weekly leagues</Link> · <Link to="/simuls">simuls</Link> ·{' '}
        <Link to="/leaderboard">leaderboards</Link>
      </p>
    </div>
  )
}
