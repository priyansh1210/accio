import type { UIMessage } from 'ai'
import { expect, test } from 'vitest'
import { spoken } from '@/lib/speech'

const reply = (toolName: string, output: unknown, text = ''): UIMessage => ({
  id: 'a', role: 'assistant',
  parts: [{ type: 'dynamic-tool', toolName, toolCallId: 't', state: 'output-available', input: {}, output }, { type: 'text', text }],
})
const preview = { restaurant_name: 'Dosa Point', items: [{ name: 'Masala Dosa', quantity: 2 }], total: 420, eta_minutes: 25, warnings: ['The total of ₹420 is above your budget of ₹400.'] }

test('someone who only listens hears the price, the warnings and the question', () => {
  const heard = spoken(reply('preview_order', preview))
  for (const words of ['2 Masala Dosa', 'Dosa Point', '420 rupees', '25 minutes', 'above your budget', 'Shall I place the order?']) expect(heard).toContain(words)
})

test('nothing sounds ordered until it is', () => {
  expect(spoken(reply('place_order', { status: 'NEEDS_SECOND_CONFIRMATION', total: 2500 }))).toMatch(/^Nothing is ordered yet.*2500/)
  expect(spoken(reply('place_order', { status: 'PLACED', minutes_left: 25 }))).toMatch(/^Ordered!.*25 minutes/)
})

test('questions and written answers are read out as they are', () => {
  expect(spoken(reply('ask_user', 'Which cuisine?'))).toBe('Which cuisine?')
  expect(spoken(reply('offer_dishes', { text: 'Nobody sells that.', dish_ids: [] }))).toBe('Nobody sells that.')
  expect(spoken(reply('search_restaurants', {}, 'It has peanuts.'))).toBe('It has peanuts.')
  expect(spoken(reply('search_restaurants', {}))).toBe('')
})
