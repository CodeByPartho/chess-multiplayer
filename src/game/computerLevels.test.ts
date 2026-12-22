import { describe, expect, it } from 'vitest'
import { botAcceptsDraw } from './computerLevels'

describe('botAcceptsDraw', () => {
  it('accepts when the bot is level or worse', () => {
    expect(botAcceptsDraw({ cp: 0 }, 'b')).toBe(true)
    expect(botAcceptsDraw({ cp: 200 }, 'b')).toBe(true) // white is better, bot is black
    expect(botAcceptsDraw({ cp: -200 }, 'w')).toBe(true) // white (bot) is worse
    expect(botAcceptsDraw({ cp: 50 }, 'w')).toBe(true) // bot better by exactly the threshold
  })

  it('declines when the bot is clearly better', () => {
    expect(botAcceptsDraw({ cp: 300 }, 'w')).toBe(false)
    expect(botAcceptsDraw({ cp: -300 }, 'b')).toBe(false)
  })

  it('follows mate scores from the bot perspective', () => {
    expect(botAcceptsDraw({ mate: 3 }, 'w')).toBe(false) // bot (white) is mating
    expect(botAcceptsDraw({ mate: -3 }, 'w')).toBe(true) // bot is being mated
    expect(botAcceptsDraw({ mate: 2 }, 'b')).toBe(true) // white mates, bot is black
  })

  it('declines when there is no evaluation yet', () => {
    expect(botAcceptsDraw(null, 'w')).toBe(false)
  })
})

import { botReplyDelayMs, botReplyWaitMs } from './computerLevels'

describe('botReplyDelayMs', () => {
  it('keeps bullet and low-clock replies quick but past the move sound', () => {
    expect(botReplyDelayMs('bullet', 60_000, 0)).toBe(300)
    expect(botReplyDelayMs('bullet', 60_000, 1)).toBe(500)
    expect(botReplyDelayMs('rapid', 9_999, 0)).toBe(300)
    expect(botReplyDelayMs('blitz', 5_000, 0.5)).toBe(400)
  })
  it('paces blitz, rapid, classical and untimed like a human', () => {
    expect(botReplyDelayMs('blitz', 180_000, 0)).toBe(500)
    expect(botReplyDelayMs('blitz', 180_000, 1)).toBe(1100)
    expect(botReplyDelayMs('rapid', 600_000, 0)).toBe(700)
    expect(botReplyDelayMs('classical', null, 1)).toBe(1300)
    expect(botReplyDelayMs(null, null, 0)).toBe(700)
    expect(botReplyDelayMs(undefined, undefined, 0.5)).toBe(1000)
  })
  it('wait only tops up the engine think time', () => {
    expect(botReplyWaitMs('rapid', 600_000, 200, 0)).toBe(500)
    expect(botReplyWaitMs('rapid', 600_000, 900, 0)).toBe(0)
    expect(botReplyWaitMs('bullet', 60_000, 50, 0)).toBe(250)
  })
})
