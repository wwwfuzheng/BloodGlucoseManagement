import { describe, expect, it } from 'vitest'
import { INSULINS } from '../../src/engine/insulins'
import { shortInsulinName } from '../../src/ui/insulinLabel'

describe('shortInsulinName', () => {
  it('shortens names', () => {
    expect(shortInsulinName(INSULINS.aspart)).toBe('门冬')
    expect(shortInsulinName(INSULINS.glargineU300)).toBe('来优时')
    expect(shortInsulinName(INSULINS.glargineU100)).toBe('来得时')
    expect(shortInsulinName(INSULINS.fasterAspart)).toBe('超速效门冬')
  })
})
