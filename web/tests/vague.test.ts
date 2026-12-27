import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { nothingToGoOn } from '@/lib/vague'

test.each([
  'something nice', 'Something nice!', 'I am hungry', "I'm hungry, get me some good food please", 'order food', 'anything', 'hi', 'hello genie',
  'kuch accha khilao', 'bhook lagi hai yaar', 'kuch bhi', 'कुछ अच्छा खिलाओ', '???',
])('"%s" gives nothing to go on, whatever is in the cart', (text) => {
  expect([nothingToGoOn(text, true), nothingToGoOn(text, false)]).toEqual([true, true])
})

test.each(['make it two', 'Make it 2 please', 'I want two of them', 'order it', 'one more', 'do kar do'])('"%s" refers to nothing only if the cart is empty', (text) => {
  expect([nothingToGoOn(text, true), nothingToGoOn(text, false)]).toEqual([true, false])
})

test.each([
  'something spicy', 'something nice under 300', 'veg food', 'kuch veg khilao', 'food without onion', 'a good lunch', 'something light', 'jaldi kuch bhi',
  'my usual', 'the same again', 'surprise me', 'suggest something', 'what can you do', 'where is my order', 'something nice for breakfast', 'something meaty', 'yes',
])('"%s" is left to Genie', (text) => {
  expect(nothingToGoOn(text, true)).toBe(false)
})

test('no dish, cuisine or restaurant on the menu counts as vague', () => {
  const read = (name: string): { name: string; cuisine?: string }[] => JSON.parse(readFileSync(join(import.meta.dirname, `../../backend/data/${name}.json`), 'utf8'))
  const names = [...read('dishes'), ...read('restaurants')].flatMap(({ name, cuisine }) => [name, cuisine ?? name])
  expect(names.length).toBeGreaterThan(3000)
  expect(names.filter((name) => nothingToGoOn(`I want ${name}`, true))).toEqual([])
})
