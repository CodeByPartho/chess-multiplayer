import { COMPUTER_LEVELS } from './computerLevels'

/**
 * In-site arena tournaments: the user plays real games against engine
 * opponents presented as arena players, and the rest of the field plays
 * simulated rounds between the user's games so the standings move like a
 * live arena. Pure logic only — persistence lives in the page.
 */

export interface ArenaPlayer {
  id: string
  name: string
  rating: number
  points: number
  wins: number
  draws: number
  losses: number
  games: number
  streak: number
  isUser?: boolean
}

export interface ArenaMeta {
  id: string
  name: string
  clockLimitSec: number
  clockIncrementSec: number
  minutes: number
  rated: boolean
  variantName: string
  perfName: string
  startsAt: number
  finishesAt: number
  maxRating?: number
  nbPlayers: number
}

export interface ArenaState {
  meta: ArenaMeta
  players: ArenaPlayer[]
  /** opponent of the game currently in progress, if any */
  pendingOpponentId: string | null
  lastOpponentId: string | null
  userColorNext: 'w' | 'b'
  enteredAt: number
}

export type ArenaOutcome = 'win' | 'draw' | 'loss'

/** deterministic RNG from a string seed (mulberry32 over a simple hash) */
export function seededRng(seed: string): () => number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  let a = h >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const NAME_A = [
  'quiet', 'rapid', 'dark', 'swift', 'iron', 'golden', 'silent', 'brave', 'cosmic', 'velvet',
  'crimson', 'lucky', 'midnight', 'solar', 'storm', 'amber', 'frost', 'ember', 'onyx', 'willow',
  'harbor', 'summit', 'vector', 'zephyr', 'cobalt', 'maple', 'orbit', 'pioneer', 'quartz', 'raven',
]
const NAME_B = [
  'knight', 'bishop', 'rook', 'pawn', 'queen', 'gambit', 'castle', 'fork', 'pin', 'skewer',
  'endgame', 'opening', 'tactic', 'blitz', 'tempo', 'zugzwang', 'fianchetto', 'outpost', 'battery', 'sacrifice',
  'player', 'thinker', 'hunter', 'rider', 'wolf', 'fox', 'hawk', 'tiger', 'viper', 'falcon',
]

/** player-style usernames, unique within the arena and vs the user */
export function generateNames(seed: string, count: number, exclude: string[] = []): string[] {
  const rand = seededRng(seed)
  const taken = new Set(exclude.map((n) => n.toLowerCase()))
  const names: string[] = []
  let guard = 0
  while (names.length < count && guard++ < count * 200) {
    const a = NAME_A[Math.floor(rand() * NAME_A.length)]
    const b = NAME_B[Math.floor(rand() * NAME_B.length)]
    const style = rand()
    let name: string
    if (style < 0.4) name = `${a}_${b}`
    else if (style < 0.65) name = `${a}${b}${Math.floor(rand() * 90 + 10)}`
    else if (style < 0.85) name = `${a.charAt(0).toUpperCase()}${a.slice(1)}${b.charAt(0).toUpperCase()}${b.slice(1)}`
    else name = `${b}_${a}${Math.floor(rand() * 9 + 1)}`
    if (taken.has(name.toLowerCase())) continue
    taken.add(name.toLowerCase())
    names.push(name)
  }
  return names
}

function clampRating(r: number, maxRating?: number): number {
  const hi = maxRating !== undefined ? maxRating : 2900
  return Math.max(500, Math.min(hi, Math.round(r / 10) * 10))
}

/** field of arena opponents with ratings spread around the arena level */
export function generatePlayers(
  meta: ArenaMeta,
  userName: string,
  userRating: number,
): ArenaPlayer[] {
  const count = Math.max(12, Math.min(24, meta.nbPlayers || 16))
  const names = generateNames(meta.id, count, [userName])
  const rand = seededRng(`${meta.id}:ratings`)
  const center = meta.maxRating !== undefined ? meta.maxRating - 220 : Math.max(1400, Math.min(2100, userRating + 250))
  return names.map((name, i) => {
    // spread: a few near the user, the rest across the arena band
    const nearUser = i < 4
    const base = nearUser ? userRating + (rand() - 0.5) * 300 : center + (rand() - 0.5) * 900
    return {
      id: `p${i}`,
      name,
      rating: clampRating(base, meta.maxRating),
      points: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      games: 0,
      streak: 0,
    }
  })
}

/** arena scoring: win 2, draw 1, loss 0, +1 bonus on a winning streak (2+) */
export function scoreFor(outcome: ArenaOutcome, streakBefore: number): { points: number; streak: number } {
  if (outcome === 'win') {
    const streak = streakBefore + 1
    return { points: 2 + (streak >= 2 ? 1 : 0), streak }
  }
  if (outcome === 'draw') return { points: 1, streak: 0 }
  return { points: 0, streak: 0 }
}

function applyOutcome(p: ArenaPlayer, outcome: ArenaOutcome): void {
  const s = scoreFor(outcome, p.streak)
  p.points += s.points
  p.streak = s.streak
  p.games += 1
  if (outcome === 'win') p.wins += 1
  else if (outcome === 'draw') p.draws += 1
  else p.losses += 1
}

/** expected score of a vs b from ratings (Elo curve) */
export function expectedScore(ratingA: number, ratingB: number): number {
  return 1 / (1 + 10 ** (-(ratingA - ratingB) / 400))
}

/** one simulated game between two arena players, rating-weighted */
export function simulateGame(a: ArenaPlayer, b: ArenaPlayer, rand: () => number): void {
  const exp = expectedScore(a.rating, b.rating)
  const drawP = 0.16
  const roll = rand()
  if (roll < drawP) {
    applyOutcome(a, 'draw')
    applyOutcome(b, 'draw')
  } else if (roll < drawP + (1 - drawP) * exp) {
    applyOutcome(a, 'win')
    applyOutcome(b, 'loss')
  } else {
    applyOutcome(a, 'loss')
    applyOutcome(b, 'win')
  }
}

/** a round of games among the field, optionally excluding some players */
export function simulateRound(players: ArenaPlayer[], rand: () => number, excludeIds: string[] = []): void {
  const pool = players.filter((p) => !p.isUser && !excludeIds.includes(p.id))
  // shuffle
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  for (let i = 0; i + 1 < pool.length; i += 2) {
    simulateGame(pool[i], pool[i + 1], rand)
  }
}

export function sortStandings(players: ArenaPlayer[]): ArenaPlayer[] {
  return [...players].sort((a, b) => b.points - a.points || b.wins - a.wins || b.rating - a.rating)
}

/** fresh arena state; a field that joined before you already has some games */
export function createArenaState(
  meta: ArenaMeta,
  user: { name: string; rating: number },
  now: number,
): ArenaState {
  const opponents = generatePlayers(meta, user.name, user.rating)
  const me: ArenaPlayer = {
    id: 'you',
    name: user.name,
    rating: user.rating,
    points: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    games: 0,
    streak: 0,
    isUser: true,
  }
  const players = [me, ...opponents]
  // joining mid-arena: the field has been playing, seed their standings
  const elapsedMin = Math.max(0, (now - meta.startsAt) / 60_000)
  const gameMinutes = Math.max(2, meta.clockLimitSec / 60)
  const rounds = Math.min(10, Math.floor(elapsedMin / gameMinutes))
  const rand = seededRng(`${meta.id}:seed-rounds`)
  for (let r = 0; r < rounds; r++) simulateRound(players, rand)
  return {
    meta,
    players,
    pendingOpponentId: null,
    lastOpponentId: null,
    userColorNext: 'w',
    enteredAt: now,
  }
}

/** pair the user with an arena player near their standing and rating */
export function pickOpponent(state: ArenaState, rand: () => number = Math.random): ArenaPlayer {
  const me = state.players.find((p) => p.isUser)!
  const standings = sortStandings(state.players)
  const myRank = standings.findIndex((p) => p.isUser)
  const scored = state.players
    .filter((p) => !p.isUser)
    .map((p) => {
      const rank = standings.findIndex((x) => x.id === p.id)
      const rankGap = Math.abs(rank - myRank)
      const ratingGap = Math.abs(p.rating - me.rating) / 100
      const repeat = p.id === state.lastOpponentId ? 6 : 0
      return { p, score: rankGap + ratingGap + repeat + rand() * 2 }
    })
    .sort((a, b) => a.score - b.score)
  return scored[0].p
}

/**
 * Record the user's finished game exactly once: score both players, then
 * the rest of the field plays a simulated round. Returns a new state.
 */
export function applyUserResult(
  state: ArenaState,
  opponentId: string,
  outcome: ArenaOutcome,
  rand: () => number = Math.random,
): ArenaState {
  const players = state.players.map((p) => ({ ...p }))
  const me = players.find((p) => p.isUser)!
  const opp = players.find((p) => p.id === opponentId)
  if (!opp) return state
  applyOutcome(me, outcome)
  applyOutcome(opp, outcome === 'win' ? 'loss' : outcome === 'loss' ? 'win' : 'draw')
  simulateRound(players, rand, [opponentId])
  return {
    ...state,
    players,
    pendingOpponentId: null,
    lastOpponentId: opponentId,
    userColorNext: state.userColorNext === 'w' ? 'b' : 'w',
  }
}

/** computer level whose strength matches an arena player's rating */
export function levelForRating(rating: number): number {
  let best = COMPUTER_LEVELS[0]
  for (const lvl of COMPUTER_LEVELS) {
    if (Math.abs(lvl.elo - rating) < Math.abs(best.elo - rating)) best = lvl
  }
  return best.level
}
