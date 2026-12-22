import { describe, expect, it } from 'vitest'
import { isChunkLoadError, shouldAutoReload } from './chunkRecovery'

describe('chunk recovery', () => {
  it('recognises stale-chunk errors across browsers', () => {
    expect(
      isChunkLoadError(
        new TypeError(
          'Failed to fetch dynamically imported module: https://playfreechess-5a7.pages.dev/assets/ComputerPage-BGtED1yg.js',
        ),
      ),
    ).toBe(true)
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true)
    expect(isChunkLoadError(new Error('Loading chunk 42 failed'))).toBe(true)
    expect(isChunkLoadError('ChunkLoadError: Loading chunk failed')).toBe(true)
  })

  it('does not treat ordinary errors as chunk failures', () => {
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false)
    expect(isChunkLoadError(null)).toBe(false)
    expect(isChunkLoadError(undefined)).toBe(false)
    expect(isChunkLoadError(42)).toBe(false)
  })

  it('reloads once, then waits out the guard window', () => {
    const now = 1_000_000
    expect(shouldAutoReload(now, null)).toBe(true)
    expect(shouldAutoReload(now, now - 5_000)).toBe(false)
    expect(shouldAutoReload(now, now - 30_000)).toBe(false)
    expect(shouldAutoReload(now, now - 30_001)).toBe(true)
  })
})
