/**
 * Stale-chunk recovery. After a deploy, an already-open tab still holds
 * the old index.html chunk map; navigating to a lazy route then fails
 * with "Failed to fetch dynamically imported module" because the hashed
 * chunk was replaced. Reloading once fetches the fresh index and fixes
 * it, so do that automatically instead of showing an error screen.
 * A sessionStorage timestamp guards against reload loops: a second
 * chunk failure within 30s falls through to the normal error screen.
 */

const GUARD_KEY = 'fc.chunkReloadAt'
export const RELOAD_GUARD_MS = 30_000

const CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /loading chunk [\w-]+ failed/i,
  /chunkloaderror/i,
]

export function isChunkLoadError(err: unknown): boolean {
  const message =
    err instanceof Error ? `${err.name}: ${err.message}` : typeof err === 'string' ? err : ''
  return CHUNK_ERROR_PATTERNS.some((re) => re.test(message))
}

export function shouldAutoReload(now: number, lastReloadAt: number | null): boolean {
  return lastReloadAt === null || now - lastReloadAt > RELOAD_GUARD_MS
}

function lastReloadAt(): number | null {
  try {
    const raw = sessionStorage.getItem(GUARD_KEY)
    const n = raw === null ? NaN : Number(raw)
    return Number.isFinite(n) ? n : null
  } catch {
    return null
  }
}

/**
 * If err is a stale-chunk failure and the guard allows it, reload the
 * page and return true. The caller should render a neutral "updating"
 * state rather than an error screen when this returns true.
 */
export function recoverFromChunkError(err: unknown): boolean {
  if (!isChunkLoadError(err)) return false
  const now = Date.now()
  if (!shouldAutoReload(now, lastReloadAt())) return false
  try {
    sessionStorage.setItem(GUARD_KEY, String(now))
  } catch {
    /* private mode: still reload once, guard is best-effort */
  }
  window.location.reload()
  return true
}

/** Catch chunk failures that surface outside React's error boundary. */
export function installChunkRecovery(): void {
  window.addEventListener('vite:preloadError', (event) => {
    if (recoverFromChunkError(new Error('Failed to fetch dynamically imported module'))) {
      event.preventDefault()
    }
  })
  window.addEventListener('unhandledrejection', (event) => {
    recoverFromChunkError(event.reason)
  })
  window.addEventListener('error', (event) => {
    recoverFromChunkError(event.error ?? event.message)
  })
}
