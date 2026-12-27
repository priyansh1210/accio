import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { dynamicTool, jsonSchema, type ToolSet, type UIMessage } from 'ai'
import { expect, test, vi } from 'vitest'
import { answer, recent } from '@/lib/agent'
import { brief, situation } from '@/lib/brief'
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
  group: null, cart, orders: [],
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

async function run(model: ReturnType<typeof scripted>, tools: ToolSet, messages: UIMessage[], group: ChatTurn['group'] = null) {
  const result = await answer({ model, tools, messages, turn: { ...turn, group } })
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
  const found = { structuredContent: { total_restaurants: 1, restaurants: [{ id: 'R001', name: 'Hub 1', is_open: true, delivery_fee: 20, dishes: [{ id: 'D1', name: 'Veg Dum Biryani' }] }], blocked_for_safety: [] } }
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
  ['one of a cuisine is still that cuisine', 'a dessert under 150', [{ cuisine: 'Desserts' }, {}], false],
  ['"chinese" is not a way to spell chicken', 'chinese food', [{ cuisine: 'Chinese' }, { query: 'chicken' }], false],
  ['"vegetarian" does not ask for a veg thali', 'a vegetarian dinner', [{ query: 'veg thali' }, {}], true],
  ['nor does "veg" on its own', 'kuch veg khilao', [{ query: 'veg thali' }, {}], true],
  ['but "veg thali" does', 'veg thali', [{ query: 'veg thali' }, {}], false],
  ['what they wrote in Hindi cannot be compared, so the search counts', 'प्रॉन करी चाहिए', [{ query: 'prawn curry' }, {}], false],
])('%s', async (_, text, [first, second], allowed) => {
  const { run: ran, tools } = setup()
  const found = { id: 'R001', name: 'Hub 1', is_open: true, delivery_fee: 20, dishes: [{ id: 'D1', name: 'Hyderabadi Chicken Biryani' }] }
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

// Evals 13 and 30: Genie said that it found nothing, and then listed exactly what they had asked for.
test.each<[string, string, object[], object, boolean]>([
  ['"food" is not the name of a dish', 'jain food, gluten free', [{ query: 'jain food, gluten free' }, {}], { name: 'Jeera Rice' }, true],
  ['nor are two diets', 'jain and gluten free', [{ query: 'jain gluten free' }, {}], { name: 'Jeera Rice' }, true],
  ['nor is a meal or a taste', 'a light spicy lunch', [{ query: 'light spicy lunch' }, {}], { name: 'Jeera Rice' }, true],
  ['but a dish next to such a word still counts', 'prawn curry for lunch', [{ query: 'prawn curry lunch' }, {}], { name: 'Jeera Rice' }, false],
  ['a dessert was found, whatever its name is', 'a dessert under 150', [{ query: 'desert', max_total: 150 }, { max_total: 150 }], { name: 'Fruit Custard (Special)' }, true],
  ['also if the cuisine came back empty', 'a dessert under 150', [{ cuisine: 'Desserts', max_total: 150 }, { max_total: 150 }], { name: 'Gulab Jamun' }, true],
  ['nor is a whole sentence', 'something spicy under 300 in 30 minutes', [{ query: 'something spicy under 300 in 30 minutes' }, {}], { name: 'Jeera Rice' }, true],
  ['a sentence about a dessert is about a dessert', 'a dessert under 150', [{ query: 'a dessert under 150', max_total: 150 }, { max_total: 150 }], { name: 'Fruit Custard' }, true],
  ['something else is still no dessert', 'a dessert under 150', [{ query: 'dessert', max_total: 150 }, { max_total: 150 }], { name: 'Jeera Rice' }, false],
  ['nor is one above their limit', 'a dessert under 150', [{ query: 'dessert', max_total: 150 }, {}], { name: 'Fruit Custard' }, false],
  ['nor one from a closed restaurant', 'a dessert under 150', [{ query: 'dessert', max_total: 150 }, { max_total: 150 }], { name: 'Fruit Custard', is_open: false }, false],
])('%s', async (_, text, [first, second], { name, is_open = true }: { name?: string; is_open?: boolean }, sold) => {
  const { run: ran, tools } = setup()
  const restaurant = { id: 'R001', name: 'Hub 1', is_open, delivery_fee: 20, dishes: [{ id: 'D1', name, price: 100, eta_minutes: 30 }] }
  ran.search_restaurants
    .mockResolvedValueOnce({ structuredContent: { total_restaurants: 0, restaurants: [], blocked_for_safety: [] } })
    .mockResolvedValue({ structuredContent: { total_restaurants: 1, restaurants: [restaurant], blocked_for_safety: [] } })
  const model = scripted(calls('search_restaurants', first), calls('search_restaurants', second), calls('offer_dishes', { reason: 'user_asked_about_dishes', reply: 'Have a look.', dish_ids: [] }))
  const result = await run(model, tools, [say(text)])
  expect(model.doStreamCalls.at(-1)?.tools?.some((tool) => tool.name === 'add_to_cart')).toBe(sold)
  const { text: reply } = (await result.toolResults).at(-1)?.output as { text: string }
  expect(reply.startsWith('I found nothing for')).toBe(!sold)
})

test('every dish on the menu is still missed by name', async () => {
  const dishes: { name: string }[] = JSON.parse(readFileSync(join(import.meta.dirname, '../../backend/data/dishes.json'), 'utf8'))
  const names = [...new Set(dishes.map(({ name }) => name.replace(/ \(.*/, '')))]
  expect(names.length).toBeGreaterThan(40)
  for (const name of names) {
    const model = scripted(calls('search_restaurants', { query: name }), calls('offer_dishes', { reason: 'user_asked_about_dishes', reply: 'Sorry.', dish_ids: [] }))
    const result = await run(model, setup().tools, [say(`${name} please`)])
    expect((await result.toolResults).at(-1)?.output).toMatchObject({ text: `I found nothing for "${name.toLowerCase()}" that fits you. Sorry.` })
  }
})

test.each<[string, string, string, boolean]>([
  ['a restaurant with the dish in its name does not sell it', 'Biryani for two', 'biryani', false],
  ['the restaurant they named is what they asked for', 'order from Biryani Express 31', 'Biryani Express 31', true],
  ['also without its number', 'something from biryani express', 'biryani express', true],
  ['but not if only the model named it', 'Biryani for two', 'Biryani Express 31', false],
])('%s', async (_, text, query, allowed) => {
  const { run: ran, tools } = setup()
  const restaurant = { id: 'R031', name: 'Biryani Express 31', is_open: true, delivery_fee: 20, dishes: [{ id: 'D1', name: 'Rasmalai (Large)' }] }
  ran.search_restaurants.mockResolvedValue({ structuredContent: { total_restaurants: 1, restaurants: [restaurant], blocked_for_safety: [] } })
  const model = scripted(calls('search_restaurants', { query }), calls('ask_user', { question: 'Ok?' }))
  await run(model, tools, [say(text)])
  expect(model.doStreamCalls.at(-1)?.tools?.some((tool) => tool.name === 'add_to_cart')).toBe(allowed)
})

test.each<[string, boolean]>([['jain food, gluten free', false], ['kuch veg khilao', false], ['something spicy', true], ['make it two', true]])('"%s": may it start with a question? %s', async (text, may) => {
  const model = scripted(calls('search_restaurants'), calls('ask_user', { question: 'Ok?' }))
  await run(model, setup().tools, [say(text)])
  expect(model.doStreamCalls.map((call) => call.tools?.some((tool) => tool.name === 'ask_user'))).toEqual([may, true])
})

test('with nothing to go on, the first message can only be answered with a question', async () => {
  const offered = async (messages: UIMessage[], now = cart) => {
    const model = scripted(calls('ask_user', { question: 'What do you feel like?' }))
    await (await answer({ model, tools: setup().tools, messages, turn: { ...turn, cart: now } })).consumeStream()
    expect(model.doStreamCalls[0]?.toolChoice).toEqual({ type: 'required' })
    return model.doStreamCalls[0]?.tools?.map((tool) => tool.name)
  }
  const asked: UIMessage = { id: 'q', role: 'assistant', parts: [{ type: 'tool-ask_user', toolCallId: 'q', state: 'output-available', input: { question: 'What?' }, output: 'What?' }] }
  const empty = { ...cart, items: [] }
  expect(await offered([say('something nice')])).toEqual(['ask_user'])
  expect(await offered([say('make it two')], empty)).toEqual(['ask_user'])
  expect(await offered([say('make it two')])).toContain('add_to_cart') // the dish in the cart
  expect(await offered([say('something nice'), asked, say('anything')], empty)).toContain('add_to_cart') // one question is enough
})

test('a reply in letters the user did not write in is sent back once', async () => {
  const hindi = 'आपको क्या पसंद है?'
  const ask = (question: string) => calls('ask_user', { question })
  const offer = (reply: string) => calls('offer_dishes', { reason: 'user_asked_about_dishes', reply, dish_ids: [] })
  const answers = async (messages: UIMessage[], ...script: ReturnType<typeof calls>[]) => {
    const model = scripted(...script)
    const last = (await (await run(model, setup().tools, messages)).toolResults).at(-1)?.output
    expect(model.doStreamCalls.map((call) => call.toolChoice?.type)).toEqual(model.doStreamCalls.map(() => 'required')) // never free to just write
    return [model.doStreamCalls.length, typeof last === 'string' ? last : (last as { text: string }).text]
  }
  expect(await answers([say('something nice')], ask(hindi), ask('What do you like?'))).toEqual([2, 'What do you like?'])
  expect(await answers([say('is it spicy')], ask(hindi), ask('Which dish?'))).toEqual([2, 'Which dish?'])
  expect(await answers([say('show me curries')], offer(hindi), offer('None today.'))).toEqual([2, 'None today.'])
  expect(await answers([say('reply in Hindi please')], ask(hindi), ask(hindi))).toEqual([2, hindi]) // it insists, so there is a reason
  expect(await answers([say('कुछ अच्छा खिलाओ')], ask(hindi))).toEqual([1, hindi])
  expect(await answers([say('कुछ अच्छा खिलाओ'), previewed, say('ok')], ask(hindi))).toEqual([1, hindi])
})

const cartTool = (input: object) => calls('add_to_cart', { dish_id: 'D0001', ...input })

test('the last cart change is followed by the preview, without asking a model', async () => {
  const { run: ran, tools } = setup()
  const model = scripted(cartTool({ more_to_change: true }), cartTool({ more_to_change: false }), says('unused'))
  await run(model, tools, [say('dosa and idli')])
  expect(model.doStreamCalls).toHaveLength(2)
  expect(ran.preview_order).toHaveBeenCalledOnce()
  expect(ran.add_to_cart.mock.calls.map(([input]) => input)).toEqual([{ dish_id: 'D0001' }, { dish_id: 'D0001' }]) // the backend refuses arguments it does not know
})

const shared = { ...cart, items: [{ ...cart.items[0]!, quantity: 3, ordered_by: 'Asha × 1, Ravi × 2', yours: 2 }] }
const guest = { invite: 'secret-invite', is_host: false, host: 'Asha', people: ['Asha', 'Ravi'] }

test('in a group order, a guest adds dishes but never gets a preview', async () => {
  const { run: ran, tools } = setup()
  ran.add_to_cart.mockResolvedValue({ structuredContent: shared })
  const model = scripted(cartTool({ more_to_change: false }), says('unused'))
  const result = await run(model, tools, [say('a dosa')], guest)
  expect(ran.preview_order).not.toHaveBeenCalled()
  expect(model.doStreamCalls).toHaveLength(1) // code says where the dish went
  expect((await result.toolResults).at(-1)?.output).toContain('Your host orders for everyone')
  expect(model.doStreamCalls[0]?.tools?.map((tool) => tool.name)).not.toContain('preview_order')
})

test('a guest who took out all their dishes is not told that they are in the order', async () => {
  const { run: ran, tools } = setup()
  ran.add_to_cart.mockResolvedValue({ structuredContent: { ...shared, items: [{ ...shared.items[0], yours: 0 }] } })
  const model = scripted(cartTool({ more_to_change: false }), says('Done, yours are out.'))
  expect(await (await run(model, tools, [say('remove mine')], guest)).text).toBe('Done, yours are out.')
})

test('the host of a group order gets the preview of everything', async () => {
  const { run: ran, tools } = setup()
  ran.add_to_cart.mockResolvedValue({ structuredContent: { ...shared, items: [{ ...shared.items[0], yours: 0 }] } })
  await run(scripted(cartTool({ more_to_change: false })), tools, [say('a dosa')], { ...guest, is_host: true })
  expect(ran.preview_order).toHaveBeenCalledOnce()
})

test('Genie knows its part in a group order, but no names and no invite', () => {
  const told = (is_host: boolean, now: Cart) => situation({ ...turn, cart: now, group: { ...guest, is_host } })
  expect(told(false, shared)).toMatch(/guest: only the host.*come from R001 Dosa Point/)
  expect(told(false, shared)).toContain('3 x D0001 Masala Dosa, ₹100 each, 2 of them added by this user')
  expect(told(true, shared)).toContain('The user is the host')
  expect(told(false, { ...cart, restaurant_id: null, restaurant_name: null, items: [] })).not.toContain('come from')
  expect(told(false, shared)).not.toMatch(/Asha|Ravi|secret-invite/)
  expect(situation({ ...turn })).not.toMatch(/GROUP|added by/)
})

test('a model that sends null instead of arguments still gets its answer', async () => {
  const { run: ran, tools } = setup()
  const parts = calls('preview_order').map((part) => (part.type === 'tool-call' ? { ...part, input: 'null' } : part))
  await run(scripted(parts), tools, [say('dosa')])
  expect(ran.preview_order.mock.calls.map(([input]) => input)).toEqual([{}])
})

test('models are told to say whether more changes follow, on top of what the MCP server asks for', async () => {
  const { tools } = setup()
  const inputSchema = jsonSchema({ type: 'object', properties: { dish_id: { type: 'string' } }, required: ['dish_id'], additionalProperties: false })
  const model = scripted(calls('ask_user', { question: 'Ok?' }))
  await run(model, { ...tools, add_to_cart: dynamicTool({ inputSchema, execute: async () => ({}) }) }, [say('dosa')])
  const schema = (name: string) => model.doStreamCalls[0]?.tools?.flatMap((tool) => (tool.type === 'function' && tool.name === name ? tool.inputSchema : []))[0]
  expect(schema('add_to_cart')).toMatchObject({ properties: { dish_id: { type: 'string' }, more_to_change: { type: 'boolean' } }, required: ['dish_id', 'more_to_change'], additionalProperties: false })
  expect(JSON.stringify(schema('search_restaurants'))).not.toContain('more_to_change')
})

test('if one of several cart changes was refused, the model hears about it before the preview', async () => {
  const { run: ran, tools } = setup()
  ran.add_to_cart.mockResolvedValueOnce({ isError: true, content: [{ type: 'text', text: 'Contains peanut.' }] })
  const both = [...cartTool({ more_to_change: true }).slice(0, 1), ...cartTool({ more_to_change: false })]
  const model = scripted(both, calls('preview_order'))
  await run(model, tools, [say('chikki and dosa')])
  expect(JSON.stringify(model.doStreamCalls[1]?.prompt)).toContain('Contains peanut.')
})

test('code says what is missing, whatever the model writes', async () => {
  const reply = async (text: string, search: object, written: string) => {
    const model = scripted(calls('search_restaurants', search), calls('offer_dishes', { reason: 'user_asked_about_dishes', reply: written, dish_ids: [] }), says('unused'))
    const result = await run(model, setup().tools, [say(text)])
    expect(model.doStreamCalls).toHaveLength(2)
    return ((await result.toolResults).at(-1)?.output as { text: string }).text
  }
  // Eval 3: "no safe curry" is not the same as no prawn curry.
  expect(await reply('I want prawn curry', { query: 'prawn curry' }, 'No safe curry for you.')).toBe('I found nothing for "prawn curry" that fits you. No safe curry for you.')
  expect(await reply('Biryani for two', { query: 'biryani' }, 'A few biryani-like options:')).toBe('I found nothing for "biryani" that fits you. A few biryani-like options:')
  expect(await reply('chinese खाना', { cuisine: 'Chinese' }, 'चाइनीज़ नहीं है।')).toBe('I found nothing for "chinese" that fits you. चाइनीज़ नहीं है।')
  expect(await reply('something light', { max_spice: 1 }, 'Nothing light today.')).toBe('Nothing light today.')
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

// Eval 20: asked for a dessert under 150, Genie offered Pani Puri for 136 plus 30 delivery and wrote that it fits the price.
test.each<[string, string, string, [string, number][], string, string[]]>([
  ['no dessert means no list, not a snack instead', 'a dessert under 150', 'dessert', [['Pani Puri', 100]], 'I found nothing for "dessert" that fits you. Try another dish, or change what you asked for.', []],
  ['also if the search was the whole sentence', 'a dessert under 150', 'a dessert under 150', [['Pani Puri', 100]], 'I found nothing for "a dessert under 150" that fits you. Try another dish, or change what you asked for.', []],
  ['a dessert above the limit is shown as that', 'a veg dessert under 150', 'veg dessert', [['Pani Puri', 100], ['Gulab Jamun', 121]], 'I found nothing for "veg dessert" that fits you. The closest I found costs more than ₹150 with delivery:', ['Gulab Jamun']],
  ['so is any other dish', 'a snack under 150', 'snack', [['Pani Puri', 136]], 'The closest I found costs more than ₹150 with delivery:', ['Pani Puri']],
  ['but only if nothing stays within it, delivery included', 'a snack under 150', 'snack', [['Pani Puri', 121], ['Dabeli', 120]], 'This fits the price:', ['Dabeli']],
  ['a dish with "sweet" in its name is not a dessert', 'sweet corn soup', 'sweet corn soup', [['Pani Puri', 100]], 'I found nothing for "sweet corn soup" that fits you. This fits the price:', ['Pani Puri']],
])('%s', async (_, text, query, dishes, reply, offered) => {
  const { run: ran, tools } = setup()
  const restaurant = { id: 'R001', name: 'Hub 1', is_open: true, delivery_fee: 30, dishes: dishes.map(([name, price]) => ({ id: name, name, price, eta_minutes: 30 })) }
  ran.search_restaurants
    .mockResolvedValueOnce({ structuredContent: { total_restaurants: 0, restaurants: [], blocked_for_safety: [] } })
    .mockResolvedValue({ structuredContent: { total_restaurants: 1, restaurants: [restaurant], blocked_for_safety: [] } })
  const offer = calls('offer_dishes', { reason: 'not_available', reply: 'This fits the price:', dish_ids: dishes.map(([name]) => name) })
  const result = await run(scripted(calls('search_restaurants', { query, max_total: 150 }), calls('search_restaurants', {}), offer), tools, [say(text)])
  const output = (await result.toolResults).at(-1)?.output as { text: string; dish_ids: string[] }
  expect(output.text.split('\n')[0]).toBe(reply)
  expect(output.dish_ids).toEqual(offered)
  expect(output.text.split('\n')).toHaveLength(1 + offered.length)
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

const seven = (...call: Parameters<typeof calls>) => Array.from({ length: 7 }, () => calls(...call))

test('a model that never stops searching does not get the last word: code lists what was found', async () => {
  const last = async (text: string, search: object, found: boolean) => {
    const { run: ran, tools } = setup()
    const dish = { id: 'D1', name: 'Masala Dosa', price: 90, eta_minutes: 20 }
    const restaurant = { id: 'R001', name: 'Hub 1', is_open: true, delivery_fee: 25, dishes: [dish] }
    ran.search_restaurants.mockImplementation(async (input) => {
      const restaurants = found && !(input as { cuisine?: string }).cuisine ? [restaurant] : []
      return { structuredContent: { total_restaurants: restaurants.length, restaurants, blocked_for_safety: [] } }
    })
    const model = scripted(calls('search_restaurants', search), ...seven('search_restaurants').slice(1), says('Try our Mutton Dosa!'))
    const result = await run(model, tools, [say(text)])
    expect(model.doStreamCalls).toHaveLength(7) // no model was asked for the eighth step
    return ((await result.toolResults).at(-1)?.output as { text: string }).text
  }
  const listed = '\n- Masala Dosa, ₹90 plus ₹25 delivery, 20 min, Hub 1'
  const long = 'spicy '.repeat(20)
  expect(await last('a dosa', { query: 'dosa' }, true)).toBe(`The closest I found for "a dosa":${listed}`)
  expect(await last(long, {}, true)).toBe(`The closest I found for your wish:${listed}`)
  expect(await last('chinese food', { cuisine: 'Chinese' }, true)).toBe(`I found nothing for "chinese" that fits you. The closest:${listed}`)
  expect(await last(`a dhosa ${long}`, { query: 'dosa' }, false)).toBe('I found nothing for "dosa" that fits you. Try another dish, or change what you asked for.')
  expect(await last('jaldi kuch bhi', {}, false)).toBe('I found nothing for "jaldi kuch bhi". Try another dish, or change what you asked for.')
})

test('the closest dishes come from the latest search, one per restaurant', async () => {
  const { run: ran, tools } = setup()
  const place = (id: string, ...names: string[]) => ({ id, name: `Hub ${id}`, is_open: true, delivery_fee: 25, dishes: names.map((name) => ({ id: name, name, price: 90, eta_minutes: 20 })) })
  const result = (...restaurants: object[]) => ({ structuredContent: { total_restaurants: restaurants.length, restaurants, blocked_for_safety: [] } })
  ran.search_restaurants.mockResolvedValue(result()).mockResolvedValueOnce(result(place('1', 'Rasmalai'))).mockResolvedValueOnce(result(place('2', 'Jeera Rice', 'Idli'), place('3', 'Lemon Rice')))
  const answered = await run(scripted(...seven('search_restaurants')), tools, [say('biryani')])
  expect(((await answered.toolResults).at(-1)?.output as { dish_ids: string[] }).dish_ids).toEqual(['Jeera Rice', 'Lemon Rice'])
})

test('the model is told when a search only found restaurants with that word in their name', async () => {
  const told = async (query: string, dish: string) => {
    const { run: ran, tools } = setup()
    const restaurant = { id: 'R031', name: 'Biryani Express 31', is_open: true, delivery_fee: 20, dishes: [{ id: 'D1', name: dish }] }
    ran.search_restaurants.mockResolvedValue({ structuredContent: { total_restaurants: 1, restaurants: [restaurant], blocked_for_safety: [] } })
    const model = scripted(calls('search_restaurants', { query }), calls('ask_user', { question: 'Ok?' }))
    await run(model, tools, [say(query || 'something light')])
    return JSON.stringify(model.doStreamCalls[1]?.prompt).includes('No dish is called that')
  }
  expect(await told('biryani', 'Rasmalai')).toBe(true)
  expect(await told('biryani', 'Veg Dum Biryani')).toBe(false)
  expect(await told('biryani express', 'Rasmalai')).toBe(false)
  expect(await told('', 'Rasmalai')).toBe(false)
})

test('a model that never stops changing the cart ends with a preview', async () => {
  const { run: ran, tools } = setup()
  const model = scripted(...seven('add_to_cart'), says('Done.'))
  await run(model, tools, [say('dosa')])
  expect(model.doStreamCalls).toHaveLength(7)
  expect(ran.preview_order).toHaveBeenCalledOnce()
})

test('if the preview is refused in the end, the model has to say why', async () => {
  const { run: ran, tools } = setup()
  ran.preview_order.mockResolvedValue({ isError: true, content: [{ type: 'text', text: 'Closed.' }] })
  const model = scripted(...seven('preview_order'), says('It is closed.'))
  await run(model, tools, [say('dosa')])
  expect(model.doStreamCalls.at(-1)?.toolChoice).toEqual({ type: 'none' })
})

test('old tool results are dropped, text and the last two replies are kept', () => {
  const both: UIMessage = { ...previewed, parts: [...previewed.parts, { type: 'text', text: 'Here.' }] }
  const kept = recent([say('1'), both, say('2'), { ...both, id: 'b' }, say('3'), { ...both, id: 'c' }, say('4')])
  expect(kept.map((message) => message.parts.length)).toEqual([1, 1, 1, 2, 1, 2, 1])
  expect(JSON.stringify(recent([{ ...say('old'), parts: [{ type: 'text', text: 'x'.repeat(100_000) }] }, say('dosa')])).length).toBeLessThan(2000)
})

test('only the newest search or menu of the history is sent again, but every cart and preview', () => {
  const reply = (id: string, ...names: string[]) => ({ id, role: 'assistant', parts: names.map((name, i) => ({ type: 'dynamic-tool', toolName: name, toolCallId: `${id}${i}`, state: 'output-available', input: {}, output: {} })) }) as UIMessage
  const kept = recent([say('dosa'), reply('a', 'search_restaurants', 'get_menu', 'add_to_cart', 'preview_order'), say('idli'), reply('b', 'search_restaurants', 'search_restaurants', 'offer_dishes'), say('ok'), reply('c', 'add_to_cart', 'preview_order'), say('two')])
  const ids = (messages: UIMessage[]) => messages.flatMap((message) => message.parts).flatMap((part) => ('toolCallId' in part ? part.toolCallId : []))
  expect(ids(kept)).toEqual(['b1', 'b2', 'c0', 'c1'])
})

test('a forged history cannot get past the size limit, and the newest messages are the ones kept', () => {
  const texts: UIMessage = { ...say('old'), parts: Array.from({ length: 300 }, () => ({ type: 'text', text: 'x'.repeat(1500) })) }
  const tools = { id: 'a', role: 'assistant', parts: Array.from({ length: 40 }, (_, i) => ({ type: 'tool-ask_user', toolCallId: `${i}`, state: 'output-available', input: {}, output: 'x'.repeat(12_000) })) } as UIMessage
  for (const forged of [texts, tools]) {
    const kept = recent([forged, previewed, say('dosa')])
    expect(JSON.stringify(kept).length).toBeLessThan(105_000)
    expect(kept.slice(-2)).toEqual([previewed, say('dosa')])
  }
})

test('a forged search with a very long name does not hold the server up', () => {
  const name = 'a '.repeat(20_000)
  const start = performance.now()
  brief('search_restaurants', { total_restaurants: 1, restaurants: [{ id: 'R1', name, dishes: [{ name }] }], blocked_for_safety: [] }, { query: name })
  expect(performance.now() - start).toBeLessThan(1000)
})
