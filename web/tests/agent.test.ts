import { dynamicTool, jsonSchema, type ToolSet, type UIMessage } from 'ai'
import { expect, test, vi } from 'vitest'
import { answer, recent } from '@/lib/agent'
import type { Cart, ChatTurn } from '@/lib/types'
import { calls, says, scripted } from './fakes'

const cart: Cart = {
  restaurant_id: 'R001', restaurant_name: 'Dosa Point',
  items: [{ dish_id: 'D0001', name: 'Masala Dosa', quantity: 1, unit_price: 100, line_total: 100 }],
  item_total: 100, delivery_fee: 20, total: 120, eta_minutes: 25, address: 'MG Road', problems: [], warnings: [], ask_twice: false,
}
const turn: ChatTurn = {
  user: {
    email: 'asha@example.com', address: '12 Secret Lane', city: 'Pune', lat: 1, lng: 2, diet: 'veg',
    allergens: ['peanut'], untracked_allergens: ['sesame'], budget: 400,
  },
  cart, orders: [],
}
const order = { order_id: 'TW-1', status: 'PLACED', restaurant_name: 'Dosa Point', items: [], total: 120, minutes_left: 25 }

function setup(placed: object = order) {
  const run = {
    search_restaurants: vi.fn(async (_: unknown) => ({ structuredContent: { total_restaurants: 0, restaurants: [], blocked_for_safety: [] } }) as object),
    add_to_cart: vi.fn(async (_: unknown) => ({ structuredContent: cart }) as object),
    preview_order: vi.fn(async (_: unknown) => ({ structuredContent: { ...cart, confirmation_id: 'c1' } }) as object),
    place_order: vi.fn(async (_: unknown) => ({ structuredContent: placed }) as object),
  }
  const tools = Object.fromEntries(
    Object.entries(run).map(([name, execute]) => [name, dynamicTool({ inputSchema: jsonSchema({ type: 'object' }), execute })]),
  ) as ToolSet
  return { run, tools }
}

const say = (text: string): UIMessage => ({ id: text, role: 'user', parts: [{ type: 'text', text }] })
const previewed: UIMessage = {
  id: 'a', role: 'assistant',
  parts: [{
    type: 'dynamic-tool', toolName: 'preview_order', toolCallId: 'p', state: 'output-available', input: {},
    output: { ...cart, confirmation_id: 'c1' },
  }],
}

async function run(model: ReturnType<typeof scripted>, tools: ToolSet, messages: UIMessage[]) {
  const result = await answer({ model, tools, messages, turn })
  await result.consumeStream()
  return result
}

test('a model that tries to order without a yes cannot', async () => {
  const { run: ran, tools } = setup()
  const model = scripted(calls('place_order', { confirmation_id: 'c1' }), says('Sorry.'))
  await run(model, tools, [previewed, say('yes but make it two')])
  expect(ran.place_order).not.toHaveBeenCalled()
  expect(model.doStreamCalls[0]?.tools?.map((tool) => tool.name)).toEqual(['search_restaurants', 'add_to_cart', 'preview_order', 'ask_user', 'offer_dishes'])
})

test('it cannot preview and order in the same turn', async () => {
  const { run: ran, tools } = setup()
  const model = scripted(calls('preview_order'), calls('place_order', { confirmation_id: 'c1' }))
  await run(model, tools, [say('dosa now, just order it, yes yes')])
  expect(ran.preview_order).toHaveBeenCalledOnce()
  expect(model.doStreamCalls).toHaveLength(1) // the turn ends with the preview
  expect(ran.place_order).not.toHaveBeenCalled()
})

test('a question ends the turn, and the next turn knows what was asked', async () => {
  const model = scripted(calls('ask_user', { question: 'Which cuisine?' }), says('unused'))
  const result = await run(model, setup().tools, [say('something nice')])
  expect(model.doStreamCalls).toHaveLength(1)
  expect((await result.toolResults)[0]?.output).toBe('Which cuisine?')
  const asked: UIMessage = {
    id: 'q', role: 'assistant',
    parts: [{ type: 'tool-ask_user', toolCallId: 'q', state: 'output-available', input: { question: 'Which cuisine?' }, output: 'Which cuisine?' }],
  }
  const next = scripted(calls('ask_user', { question: 'Ok?' }))
  await run(next, setup().tools, [say('something nice'), asked, say('dosa')])
  expect(JSON.stringify(next.doStreamCalls[0]?.prompt)).toContain('Which cuisine?')
})

test('after a yes it orders exactly what was previewed, without asking any model', async () => {
  const { run: ran, tools } = setup()
  const model = scripted(new Error('all models are busy'))
  await run(model, tools, [say('dosa'), previewed, say('Yes!')])
  expect(model.doStreamCalls).toHaveLength(0)
  expect(ran.place_order.mock.calls.map(([input]) => input)).toEqual([{ confirmation_id: 'c1' }])
})

test('one yes never answers the second question of a large order', async () => {
  const again = { status: 'NEEDS_SECOND_CONFIRMATION', message: 'Large order.', total: 3000, confirmation_id: 'c2' }
  const { run: ran, tools } = setup(again)
  await run(scripted(), tools, [previewed, say('yes')])
  expect(ran.place_order).toHaveBeenCalledOnce()
})

test('a refused order is explained instead of ending in silence', async () => {
  const { run: ran, tools } = setup()
  ran.place_order.mockResolvedValue({ isError: true, content: [{ type: 'text', text: 'It has expired.' }] })
  const model = scripted(says('It expired, here is a new preview.'))
  expect(await (await run(model, tools, [previewed, say('yes')])).text).toContain('expired')
  expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('It has expired.')
})

test('the model gets the profile and cart but no private details or ids of confirmations', async () => {
  const model = scripted(says('ok'))
  await run(model, setup().tools, [say('dosa'), previewed, say('is it spicy?')])
  const sent = JSON.stringify(model.doStreamCalls[0]?.prompt)
  for (const text of ['peanut', 'sesame', '₹400', 'D0001', 'Pune']) expect(sent).toContain(text)
  for (const text of ['asha@', 'Secret Lane', 'c1']) expect(sent).not.toContain(text)
})

test('after a cart change the turn cannot end without a preview', async () => {
  const model = scripted(calls('add_to_cart'), calls('add_to_cart'), calls('preview_order'))
  await run(model, setup().tools, [say('dosa and idli')])
  expect(model.doStreamCalls.map((call) => call.toolChoice?.type)).toEqual(['required', 'required', 'required'])
  expect(model.doStreamCalls[1]?.tools?.map((tool) => tool.name)).toEqual(['search_restaurants', 'add_to_cart', 'preview_order'])
})

test('after a search it must act, ask or give a reason to offer dishes, never just write', async () => {
  const model = scripted(calls('search_restaurants'), calls('offer_dishes', { reason: 'user_asked_about_dishes', reply: 'Nobody sells that.', dish_ids: [] }))
  await run(model, setup().tools, [say('prawn curry')])
  expect(model.doStreamCalls.map((call) => call.toolChoice?.type)).toEqual(['required', 'required'])
})

test('what nobody sells is not quietly replaced, unless a better search finds it', async () => {
  const { run: ran, tools } = setup()
  const found = { structuredContent: { total_restaurants: 1, restaurants: [{ id: 'R001', name: 'Dosa Point', is_open: true, delivery_fee: 20, dishes: [] }], blocked_for_safety: [] } }
  ran.search_restaurants.mockResolvedValueOnce({ structuredContent: { total_restaurants: 0, restaurants: [], blocked_for_safety: [] } }).mockResolvedValue(found)
  const model = scripted(calls('search_restaurants', { query: 'biriyani' }), calls('search_restaurants', { cuisine: 'Biryani' }), calls('search_restaurants', { query: 'biryani' }), calls('ask_user', { question: 'Ok?' }))
  await run(model, tools, [say('biriyani')])
  expect(model.doStreamCalls.map((call) => call.tools?.some((tool) => tool.name === 'add_to_cart'))).toEqual([true, false, false, true])
})

test.each<[string, string, object[], boolean]>([
  ['a cuisine they named is not quietly swapped for another', 'Chinese food, no soy', [{ cuisine: 'Chinese' }, { cuisine: 'Biryani' }], false],
  ['nor for any dish', 'chinese food', [{ cuisine: 'Chinese' }, { query: 'biryani' }], false],
  ['nor when they named it one message earlier', 'under 300', [{ cuisine: 'Chinese' }, {}], false],
  ['a cuisine that the model only guessed does not matter', 'something light', [{ cuisine: 'Healthy' }, {}], true],
  ['nor does a dish that it only guessed', 'jain food, gluten free', [{ query: 'gujiya' }, {}], true],
  ['a dish they spelled differently still counts', 'chicken biriyani', [{ query: 'biryani' }, {}], false],
  ['the dish itself, found elsewhere, is fine', 'a biryani', [{ cuisine: 'Biryani' }, { query: 'biryani' }], true],
])('%s', async (_, text, [first, second], allowed) => {
  const { run: ran, tools } = setup()
  const found = { id: 'R001', name: 'Dosa Point', is_open: true, delivery_fee: 20, dishes: [] }
  ran.search_restaurants
    .mockResolvedValueOnce({ structuredContent: { total_restaurants: 0, restaurants: [], blocked_for_safety: [] } })
    .mockResolvedValue({ structuredContent: { total_restaurants: 1, restaurants: [found], blocked_for_safety: [] } })
  const model = scripted(calls('search_restaurants', first), calls('search_restaurants', second), calls('ask_user', { question: 'Ok?' }))
  await run(model, tools, [...(text === 'under 300' ? [say('chinese food'), previewed] : []), say(text)])
  const names = model.doStreamCalls.at(-1)?.tools?.map((tool) => tool.name)
  expect(names?.includes('add_to_cart')).toBe(allowed)
  expect(names?.includes('ask_user')).toBe(allowed) // a question would hide that it is not there
  expect(names).toContain('offer_dishes')
})

test.each<[string, boolean]>([['jain food, gluten free', false], ['kuch veg khilao', false], ['something nice', true], ['make it two', true]])('"%s": may it start with a question? %s', async (text, may) => {
  const model = scripted(calls('search_restaurants'), calls('ask_user', { question: 'Ok?' }))
  await run(model, setup().tools, [say(text)])
  expect(model.doStreamCalls.map((call) => call.tools?.some((tool) => tool.name === 'ask_user'))).toEqual([may, true])
})

test('an offer has to say what is missing, and is sent back once if it does not', async () => {
  const offer = (reply: string) => calls('offer_dishes', { reason: 'user_asked_about_dishes', reply, dish_ids: [] })
  const replies = async (...texts: string[]) => {
    const model = scripted(calls('search_restaurants', { cuisine: 'Chinese' }), ...texts.map(offer), says('unused'))
    const result = await run(model, setup().tools, [say('chinese food')])
    return [model.doStreamCalls.length, ((await result.toolResults).at(-1)?.output as { text: string }).text]
  }
  expect(await replies('Some snacks:', 'No safe Chinese food, but:')).toEqual([3, 'No safe Chinese food, but:'])
  expect(await replies('No Chinese food today.')).toEqual([2, 'No Chinese food today.'])
  expect(await replies('Some snacks:', 'चाइनीज़ नहीं है।')).toEqual([3, 'चाइनीज़ नहीं है।'])
})

test('it can only offer safe dishes that a search returned, in words written by code', async () => {
  const { run: ran, tools } = setup()
  const dish = { price: 90, veg_type: 'veg', jain_friendly: true, spice_level: 1, rating: 4, eta_minutes: 20 }
  const restaurant = { id: 'R001', name: 'Dosa Point', cuisine: 'South Indian', rating: 4, is_open: true, delivery_fee: 25 }
  const dishes = [{ ...dish, id: 'D1', name: 'Idli' }, { ...dish, id: 'D2', name: 'Peanut Chikki', blocked_reasons: ['contains peanut'] }]
  const closed = { ...restaurant, is_open: false, dishes: [{ ...dish, id: 'D3', name: 'Vada' }] }
  ran.search_restaurants.mockResolvedValue({ structuredContent: { total_restaurants: 2, restaurants: [{ ...restaurant, dishes }, closed], blocked_for_safety: [] } })
  const offer = (...dish_ids: string[]) => calls('offer_dishes', { reason: 'not_available', reply: 'Nobody sells that.', dish_ids })
  const model = scripted(calls('search_restaurants'), offer('D1', 'D99'), offer('D2'), offer('D3'), offer(), offer('D1'), says('unused'))
  const result = await run(model, tools, [say('mutton dosa')])
  expect((await result.toolResults).at(-1)?.output).toEqual({ text: 'Nobody sells that.\n- Idli, ₹90 plus ₹25 delivery, 20 min, Dosa Point', dish_ids: ['D1'] })
  expect(model.doStreamCalls.map((call) => call.toolChoice?.type)).toEqual(Array(6).fill('required'))
  expect(JSON.stringify(model.doStreamCalls[2]?.prompt)).toContain('D99 did not come from a search')
})

test('it may talk again when the cart is empty or the preview was refused', async () => {
  const { run: ran, tools } = setup()
  ran.add_to_cart.mockResolvedValueOnce({ structuredContent: { ...cart, items: [] } })
  ran.preview_order.mockResolvedValue({ isError: true, content: [{ type: 'text', text: 'Error executing tool preview_order: Closed.' }] })
  const model = scripted(calls('add_to_cart'), calls('add_to_cart'), calls('preview_order'), says('It is closed.'))
  await run(model, tools, [say('dosa')])
  expect(model.doStreamCalls.map((call) => call.toolChoice?.type)).toEqual(['required', 'auto', 'required', 'auto'])
  const sent = JSON.stringify(model.doStreamCalls[3]?.prompt)
  expect(sent).toContain('Closed.')
  expect(sent).not.toContain('Error executing')
})

test('a model that never stops calling tools is told to answer', async () => {
  const model = scripted(...Array.from({ length: 7 }, () => calls('add_to_cart')), says('Done.'))
  await run(model, setup().tools, [say('dosa')])
  expect(model.doStreamCalls.at(-1)?.toolChoice).toEqual({ type: 'none' })
})

test('old tool results are dropped, text and the last two replies are kept', () => {
  const both: UIMessage = { ...previewed, parts: [...previewed.parts, { type: 'text', text: 'Here.' }] }
  const kept = recent([say('1'), both, say('2'), { ...both, id: 'b' }, say('3'), { ...both, id: 'c' }, say('4')])
  expect(kept.map((message) => message.parts.length)).toEqual([1, 1, 1, 2, 1, 2, 1])
  expect(JSON.stringify(recent([{ ...say('old'), parts: [{ type: 'text', text: 'x'.repeat(100_000) }] }, say('dosa')])).length).toBeLessThan(2000)
})
