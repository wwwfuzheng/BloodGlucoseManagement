import { describe, expect, it } from 'vitest'
import { curveMarkers, fmtError } from '../../src/ui/curve'
import { INSULINS } from '../../src/engine/insulins'
import type { InsulinId } from '../../src/engine/types'

describe('curve helpers', () => {
  it('fmtError', () => {
    expect(fmtError(0.44)).toBe('+0.4'); expect(fmtError(-1.26)).toBe('−1.3')
    expect(fmtError(0.04)).toBe('0.0'); expect(fmtError(-0.04)).toBe('0.0')
  })
  it('curveMarkers: bolus and meals inside the window, sorted; basal and unknown skipped', () => {
    const T = new Date(2026, 0, 5, 12).getTime(), H = 3_600_000
    const m = curveMarkers(
      [{ time: T - 2 * H, insulinId: 'aspart', units: 4.5 }, { time: T - 3 * H, insulinId: 'glargineU300', units: 20 },
       { time: T - 1 * H, insulinId: 'gone' as InsulinId, units: 2 }, { time: T - 20 * H, insulinId: 'aspart', units: 6 }],
      [{ time: T - 2.5 * H, totalCarbs: 44.6 }], INSULINS, T - 12 * H, T + 6 * H)
    expect(m).toEqual([{ t: T - 2.5 * H, text: '吃 45 克' }, { t: T - 2 * H, text: '门冬 4.5' }])
  })
})
