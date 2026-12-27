import { expect, test } from 'vitest'
import { situation } from '@/lib/brief'
import { mealAt, usual } from '@/lib/ideas'
import type { ChatTurn, Order } from '@/lib/types'

const order = (id: string, status: Order['status'], ...dishes: string[]): Order => ({
  order_id: id, status, restaurant_name: 'Dosa Point', total: 100, placed_at: '', minutes_left: 0, rating: null,
  items: dishes.map((dish) => ({ dish_id: dish, name: `Dish ${dish}`, unit_price: 100, quantity: 1 })),
})

test('the usual is what they order most often, and the newest if there is a tie', () => {
  expect(usual([order('3', 'DELIVERED', 'B'), order('2', 'DELIVERED', 'A'), order('1', 'DELIVERED', 'A')])?.dish_id).toBe('A')
  expect(usual([order('2', 'DELIVERED', 'B'), order('1', 'DELIVERED', 'A')])?.dish_id).toBe('B')
})

test('cancelled orders are nobody\'s usual', () => {
  expect(usual([order('3', 'CANCELLED', 'A'), order('2', 'CANCELLED', 'A'), order('1', 'PLACED', 'B')])?.dish_id).toBe('B')
  expect(usual([order('1', 'CANCELLED', 'A')])).toBeUndefined()
})

test('what a friend ate in a group order is not your usual', () => {
  const together = order('3', 'DELIVERED', 'A')
  together.items[0]!.ordered_by = 'Ravi × 1'
  expect(usual([together, { ...together, order_id: '2' }, order('1', 'DELIVERED', 'B')])?.dish_id).toBe('B')
})

test.each([
  ['2026-12-23T23:29Z', 'late night'], ['2026-12-23T23:30Z', 'breakfast'], ['2026-12-24T05:30Z', 'lunch'],
  ['2026-12-24T10:30Z', 'evening snack'], ['2026-12-24T13:30Z', 'dinner'], ['2026-12-24T17:30Z', 'late night'], ['2026-12-24T18:30Z', 'late night'],
])('%s is %s in India, wherever the server is', (time, meal) => {
  expect(mealAt(new Date(time))).toBe(meal)
})

test('Genie is told the usual from all orders, but only the last five in detail', () => {
  const orders = ['7', '6', '5', '4', '3'].map((id) => order(id, 'DELIVERED', `X${id}`)).concat(order('2', 'DELIVERED', 'A'), order('1', 'DELIVERED', 'A'))
  const user = { email: null, address: '', city: 'Pune', lat: 0, lng: 0, diet: 'veg', allergens: [], untracked_allergens: [], budget: null }
  const text = situation({ user, group: null, orders, cart: { items: [] } as unknown as ChatTurn['cart'] })
  expect(text).toContain('Their usual: A Dish A from Dosa Point')
  expect(text.match(/^- /gm)).toHaveLength(5)
})
