import { mealAt, usual } from './ideas'
import type { Cart, ChatTurn, Dish, Order, Placed, Restaurant, SearchResult } from './types'

/**
 * Short text versions of tool results for the model. The raw JSON of one search is about 2,700
 * tokens and is sent again on every step, but the free plan allows 8,000 tokens a minute.
 */

const RESTAURANTS = 6
const DISHES_EACH = 4
const PAST_ORDERS = 5

/** Lower-case words without a plural s, as the backend's search compares them. */
export const wordsIn = (text: string) => text.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).map((word) => word.replace(/s$/, '')).filter(Boolean)

/** The words of a restaurant's name, without its number, if the search had all of them. */
export function namedRestaurant({ name }: Restaurant, wanted: Set<string>): string[] | undefined {
  const words = wordsIn(name).filter((word) => !/^\d+$/.test(word))
  return words.every((word) => wanted.has(word)) ? words : undefined
}

/** Sets, because this also runs on the history that the browser sends, and a forged name can be very long. */
export const sellsDish = ({ dishes }: Restaurant, wanted: Set<string>) =>
  dishes.some((dish) => {
    const words = new Set(wordsIn(dish.name))
    return [...wanted].every((word) => words.has(word))
  })

export function brief(tool: string, output: unknown, input?: unknown): string {
  switch (tool) {
    case 'search_restaurants':
      return search(output as SearchResult, new Set(wordsIn((input as { query?: string } | undefined)?.query ?? '')))
    case 'get_menu':
      return menu(output as Restaurant)
    case 'preview_order':
      return `The user now sees this preview:\n${cart(output as Cart)}`
    case 'place_order':
      return placed(output as Placed)
    case 'track_order':
    case 'cancel_order':
      return order(output as Order)
    default:
      return cart(output as Cart)
  }
}

function search({ total_restaurants, restaurants, blocked_for_safety }: SearchResult, wanted: Set<string>): string {
  if (restaurants.length === 0) {
    return blocked_for_safety.length
      ? `Nothing safe matches. Ruled out: ${blocked_for_safety.join('; ')}. Search by cuisine to find safe alternatives.`
      : 'Nothing matches. For something similar, search again without query, by cuisine or veg_only, and keep the limits the user stated.'
  }
  const shown = restaurants.slice(0, RESTAURANTS)
  // The backend also finds restaurants by a word in their name, and Biryani Express may well sell no biryani.
  const onlyInName = !restaurants.some((r) => sellsDish(r, wanted) || namedRestaurant(r, wanted))
  return [
    `${total_restaurants} restaurants match, best ${shown.length} shown:`,
    ...shown.flatMap((r) => [heading(r), ...r.dishes.slice(0, DISHES_EACH).map(dish)]),
    ...(onlyInName ? ['No dish is called that: these restaurants only have it in their name. If the user wants the dish, nobody sells one that fits. Search once more without query for something similar, then call offer_dishes.'] : []),
  ].join('\n')
}

function menu(restaurant: Restaurant): string {
  const safe = restaurant.dishes.filter((d) => !d.blocked_reasons?.length)
  const hidden = restaurant.dishes.length - safe.length
  return [heading(restaurant), ...safe.map(dish), ...(hidden ? [`${hidden} dishes are unsafe for this user`] : [])].join('\n')
}

function heading(r: Restaurant): string {
  const delivery = r.delivery_fee === null ? 'does not deliver to this user' : `delivery ₹${r.delivery_fee}`
  return `${r.id} ${r.name}: ${r.cuisine}, rated ${r.rating}, ${delivery}${r.is_open ? '' : ', CLOSED'}`
}

function dish(d: Dish): string {
  const type = d.jain_friendly ? `${d.veg_type}, jain` : d.veg_type
  const eta = d.eta_minutes === null ? '' : `, ${d.eta_minutes} min`
  return `- ${d.id} ${d.name}: ₹${d.price}, spice ${d.spice_level}/5, ${type}, rated ${d.rating}${eta}`
}

export function cart(c: Cart): string {
  if (c.items.length === 0) return 'The cart is empty.'
  return [
    `Cart from ${c.restaurant_id} ${c.restaurant_name}:`,
    ...c.items.map((i) => `- ${i.quantity} x ${i.dish_id} ${i.name}, ₹${i.unit_price} each${i.yours === undefined ? '' : `, ${i.yours} of them added by this user`}`),
    `Total ₹${c.total} with ₹${c.delivery_fee} delivery, ${c.eta_minutes} min`,
    ...[...c.problems, ...c.warnings],
  ].join('\n')
}

function order(o: Order): string {
  const items = o.items.map((i) => `${i.quantity} x ${i.dish_id} ${i.name}`).join(', ')
  const left = o.minutes_left > 0 ? `, ${o.minutes_left} min left` : ''
  const stars = o.rating ? `, the user rated it ${o.rating}/5` : ''
  return `${o.order_id} from ${o.restaurant_name}: ${o.status}${left}, ₹${o.total}, ${items}${stars}`
}

function placed(result: Placed): string {
  return result.status === 'NEEDS_SECOND_CONFIRMATION'
    ? `Not ordered yet. The user has been asked to confirm again: ${result.message}`
    : `Ordered. ${order(result)}`
}

/** Without the names: friends typed those, and the model of someone else need not read them. */
function together(isHost: boolean, now: Cart): string {
  return [
    'GROUP ORDER: the cart below holds the dishes of several people. The user can add dishes, and change or remove only what they added.',
    isHost ? 'The user is the host: they preview and order for everyone.' : 'The user is a guest: only the host can preview and order.',
    now.restaurant_id ? `Everything has to come from ${now.restaurant_id} ${now.restaurant_name}: call get_menu with that id instead of searching.` : '',
  ].join(' ')
}

export function situation({ user, group, cart: now, orders }: ChatTurn): string {
  const allergens = [...user.allergens, ...user.untracked_allergens.map((a) => `${a} (Twiggy cannot check this one)`)]
  const favourite = usual(orders)
  return [
    `City: ${user.city}. Diet: ${user.diet}. Allergens: ${allergens.join(', ') || 'none'}. Budget: ${user.budget === null ? 'not set' : `₹${user.budget}, which is not a limit: above it the app asks for a second yes`}.`,
    ...(group ? [together(group.is_host, now)] : []),
    cart(now),
    favourite ? `Their usual: ${favourite.dish_id} ${favourite.name} from ${favourite.restaurant_name}.` : 'They have no usual yet.',
    `It is time for: ${mealAt(new Date())}.`,
    orders.length ? `Past orders, newest first:\n${orders.slice(0, PAST_ORDERS).map((o) => `- ${order(o)}`).join('\n')}` : 'No past orders.',
  ].join('\n\n')
}
