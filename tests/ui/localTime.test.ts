import { expect, it } from 'vitest'
import { toLocalInput } from '../../src/ui/localTime'

it('toLocalInput', () => {
  expect(toLocalInput(new Date(2026, 0, 5, 9, 7, 42).getTime())).toBe('2026-01-05T09:07')
})
