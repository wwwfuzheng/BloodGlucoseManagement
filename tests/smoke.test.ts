import { expect, it } from 'vitest'

it('fake-indexeddb is installed', () => {
  expect(typeof indexedDB.open).toBe('function')
})
