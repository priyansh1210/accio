/** What the backend sends. The Python TypedDicts in backend/app are the source of truth. */

export type User = {
  email: string | null
  address: string
  city: string
  lat: number
  lng: number
  diet: string
  allergens: string[]
  untracked_allergens: string[]
  budget: number | null
}

/** ordered_by and yours are only there in a group order: who gets how many, and how many of them this user can change. */
export type CartItem = { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; ordered_by?: string; yours?: number }

export type Group = { invite: string; is_host: boolean; host: string; people: string[] }

export type Cart = {
  restaurant_id: string | null
  restaurant_name: string | null
  items: CartItem[]
  item_total: number
  delivery_fee: number
  total: number
  eta_minutes: number
  address: string
  problems: string[]
  warnings: string[]
  ask_twice: boolean
}

export type Preview = Cart & { confirmation_id: string; expires_in_minutes: number }

export type Order = {
  order_id: string
  status: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED'
  restaurant_name: string
  items: { dish_id: string; name: string; unit_price: number; quantity: number; ordered_by?: string }[]
  total: number
  placed_at: string
  minutes_left: number
  rating: number | null
}

export type SecondConfirmation = { status: 'NEEDS_SECOND_CONFIRMATION'; message: string; total: number; confirmation_id: string }

export type Placed = Order | SecondConfirmation

export type Dish = {
  id: string
  name: string
  price: number
  veg_type: string
  jain_friendly: boolean
  spice_level: number
  rating: number
  eta_minutes: number | null
  blocked_reasons?: string[]
}

export type Restaurant = {
  id: string
  name: string
  cuisine: string
  rating: number
  is_open: boolean
  delivery_fee: number | null
  dishes: Dish[]
}

export type SearchResult = { total_restaurants: number; restaurants: Restaurant[]; blocked_for_safety: string[] }

export type ChatTurn = { user: User; group: Group | null; cart: Cart; orders: Order[] }

/** Dishes to choose from. Code wrote the text from what a search returned, so nothing in the list is made up. */
export type Offer = { text: string; dish_ids: string[] }

/** What Genie says to the user with this tool, if it is one for talking. */
export function wordsOf(tool: string, output: unknown): string | undefined {
  if (tool === 'ask_user') return String(output)
  return tool === 'offer_dishes' ? (output as Offer).text : undefined
}

/** The model id reported when a reply needed no model. */
export const NO_MODEL = 'none'
