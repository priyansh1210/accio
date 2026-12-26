import { expect, test } from 'vitest'
import { readProfile } from '@/components/profile-fields'
import type { User } from '@/lib/types'

const user: User = {
  email: null, address: '12 MG Road', city: 'Pune', lat: 18.6, lng: 73.9, diet: 'veg', allergens: [], untracked_allergens: [], budget: null,
}

function filled(changes: Record<string, string> = {}) {
  const form = new FormData()
  for (const [name, value] of Object.entries({ address: '12 MG Road', city: 'Pune', diet: 'jain', allergens: 'peanut, , egg', budget: '', ...changes })) form.set(name, value)
  return form
}

test('saving the profile keeps the exact position, unless they moved', () => {
  expect(readProfile(filled(), user)).toEqual({ address: '12 MG Road', city: 'Pune', diet: 'jain', allergens: ['peanut', 'egg'], budget: null, lat: 18.6, lng: 73.9 })
  for (const moved of [readProfile(filled({ city: 'Delhi' }), user), readProfile(filled({ address: '1 New Road' }), user), readProfile(filled())]) {
    expect(moved).not.toHaveProperty('lat')
    expect(moved).not.toHaveProperty('lng')
  }
})
