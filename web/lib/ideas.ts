import type { Order } from './types'

export type Usual = { dish_id: string; name: string; restaurant_name: string }

/** The dish they order most, the latest one if there is a tie. Cancelled orders do not count. */
export function usual(orders: Order[]): Usual | undefined {
  const counts = new Map<string, Usual & { times: number }>()
  for (const { status, restaurant_name, items } of orders) {
    if (status === 'CANCELLED') continue
    for (const { dish_id, name, ordered_by } of items) {
      if (ordered_by) continue // in a group order it may be the dish of a friend
      const seen = counts.get(dish_id) ?? { dish_id, name, restaurant_name, times: 0 }
      counts.set(dish_id, { ...seen, times: seen.times + 1 })
    }
  }
  const best = [...counts.values()].reduce<(Usual & { times: number }) | undefined>((a, b) => (a && a.times >= b.times ? a : b), undefined)
  return best && { dish_id: best.dish_id, name: best.name, restaurant_name: best.restaurant_name }
}

export type Meal = 'breakfast' | 'lunch' | 'evening snack' | 'dinner' | 'late night'

export function mealAt(date: Date): Meal {
  // Every Twiggy city is in India, wherever the server or the browser is.
  const hour = Number(date.toLocaleString('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }))
  if (hour < 5 || hour >= 23) return 'late night'
  if (hour < 11) return 'breakfast'
  if (hour < 16) return 'lunch'
  return hour < 19 ? 'evening snack' : 'dinner'
}
