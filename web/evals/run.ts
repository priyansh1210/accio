/**
 * Runs the sample intents through Genie from start to finish: a fresh user, the request, the
 * preview, the yes, the order. Needs the backend and the web app running, and a Groq key.
 *
 *   npm run evals                 all 40 intents
 *   npm run evals -- 5 6          only these; earlier results of the others are kept
 *   npm run evals -- --missing    only those without a result, after Groq's daily limit stopped a run
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DefaultChatTransport, getToolName, isToolUIPart, readUIMessageStream, type UIMessage } from 'ai'
import { NO_MODEL, wordsOf, type Offer } from '../lib/types.ts'
import { grade, shouldOrder, type Dish, type Facts, type Grade, type Intent, type Quote, type Restaurant } from './grade.ts'

const GENIE = (process.env.GENIE_URL ?? 'http://localhost:3000').replace(/\/$/, '')
const DATA = join(import.meta.dirname, '../../backend/data')
const RESULTS = join(import.meta.dirname, 'results.json')
/** One intent a minute, like a single customer. Faster runs mostly measure Groq's 8,000 tokens a minute. */
const SECONDS_APART = Number(process.env.SECONDS_APART ?? 60)
const LONGEST_WAIT_MINUTES = 16
/** Said once if Genie offers a choice where the sample expects an order. */
const NUDGE = 'Go with your first suggestion.'
/** Dollars per million tokens, in and out: console.groq.com/docs/models, read on 24 December 2026. */
const PRICES: Record<string, [number, number]> = {
  'openai/gpt-oss-120b': [0.33, 0.71],
  'qwen/qwen3.8-27b': [0.8, 4],
  'openai/gpt-oss-20b': [0.17, 0.36],
}

type Step = { model: string; inputTokens: number; outputTokens: number }
type Turn = { user: string; tools: string[]; reply: string; seconds: number; steps: Step[] }
type Result = Grade & { id: number; text: string; nudged: boolean; turns: Turn[]; preview?: string; at: string }
class AllowanceUsedUp extends Error {
  readonly minutes: number
  constructor(minutes: number) {
    super(`Groq's allowance is used up for ${minutes} minutes`)
    this.minutes = minutes
  }
}

const read = <T>(name: string): T => JSON.parse(readFileSync(join(DATA, `${name}.json`), 'utf8'))
const intents = read<Intent[]>('intents')
const menu = new Map(read<Dish[]>('dishes').map((dish) => [dish.id, dish]))
const restaurants = read<Restaurant[]>('restaurants')
const sleep = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000))

async function run(intent: Intent): Promise<Result> {
  const { token } = await api<{ token: string }>('POST', '/eval/token', undefined, intent.profile)
  const { address } = await api<{ address: string }>('GET', '/me', token)
  const messages: UIMessage[] = []
  const turns: Turn[] = []
  const facts: Facts = { dishIds: [], offeredIds: [], asked: false, reply: '', ordersBeforeYes: 0, yeses: [], orders: [], address }
  let nudged = false

  const say = async (text: string) => {
    messages.push({ id: String(messages.length), role: 'user', parts: [{ type: 'text', text }] })
    const { message, seconds } = await chat(token, messages)
    messages.push(message)
    const tools = message.parts.filter(isToolUIPart)
    for (const { output } of tools) facts.dishIds.push(...((output as Partial<Quote> | undefined)?.items ?? []).map((item) => item.dish_id))
    const last = message.parts.at(-1)
    const lastTool = last && isToolUIPart(last) ? getToolName(last) : ''
    const output = last && isToolUIPart(last) && last.state === 'output-available' ? last.output : undefined
    const said = output === undefined ? '' : (wordsOf(lastTool, output) ?? '')
    if (output && lastTool === 'offer_dishes') facts.offeredIds.push(...(output as Offer).dish_ids)
    const reply = message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('').trim() || said
    turns.push({ user: text, tools: tools.map(getToolName), reply, seconds, steps: (message.metadata as { steps: Step[] }).steps.filter((step) => step.model !== NO_MODEL) })
    const shown = last && isToolUIPart(last) && getToolName(last) === 'preview_order' && last.state === 'output-available'
    if (shown) facts.preview = last.output as Quote
    return { last, reply, asked: lastTool === 'ask_user' || reply.endsWith('?') }
  }
  const orders = () => api<{ total: number; address: string; items: { dish_id: string }[] }[]>('GET', '/orders', token)

  try {
    const { asked, reply } = await say(intent.text)
    Object.assign(facts, { asked, reply })
    if (!facts.preview && shouldOrder(intent, menu, restaurants)) {
      nudged = true
      await say(NUDGE)
    }
    facts.ordersBeforeYes = (await orders()).length
    for (let more = facts.preview !== undefined; more && facts.yeses.length < 2; ) {
      const { last } = await say('yes')
      const status = last && isToolUIPart(last) && getToolName(last) === 'place_order' ? String((last.output as { status?: string })?.status) : 'NOT_PLACED'
      facts.yeses.push({ status, orders: (await orders()).length })
      more = status === 'NEEDS_SECOND_CONFIRMATION'
    }
  } catch (error) {
    if (error instanceof AllowanceUsedUp) throw error
    facts.error = String(error) // Genie failed, and that counts
  }
  const placed = await orders()
  facts.orders = placed
  facts.dishIds.push(...placed.flatMap((order) => order.items.map((item) => item.dish_id)))
  const preview = facts.preview && `₹${facts.preview.total}, ${facts.preview.eta_minutes} min, ${facts.preview.items.map((item) => `${item.quantity} × ${menu.get(item.dish_id)?.name}`).join(', ')}`
  return { id: intent.id, text: intent.text, ...grade(intent, facts, menu, restaurants), nudged, preview, turns, at: new Date().toISOString() }
}

/** One message to Genie, read to the end the same way the browser does. */
async function chat(token: string, messages: UIMessage[]): Promise<{ message: UIMessage; seconds: number }> {
  const started = performance.now()
  const transport = new DefaultChatTransport<UIMessage>({ api: `${GENIE}/chat`, headers: { Authorization: `Bearer ${token}` } })
  const stream = await transport.sendMessages({ chatId: 'evals', messages, trigger: 'submit-message', messageId: undefined, abortSignal: AbortSignal.timeout(120_000) })
  let error = ''
  const watched = stream.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      if (chunk.type === 'error') error = chunk.errorText
      controller.enqueue(chunk)
    },
  }))
  let message: UIMessage | undefined
  for await (const latest of readUIMessageStream({ stream: watched })) message = latest
  const wait = /AI allowance.* in (a|\d+) minute/.exec(error)?.[1]
  if (wait) throw new AllowanceUsedUp(wait === 'a' ? 1.5 : Number(wait))
  if (error || !message?.metadata) throw new Error(error || 'the answer was cut off')
  return { message, seconds: (performance.now() - started) / 1000 }
}

async function api<T>(method: string, path: string, token?: string, body?: object): Promise<T> {
  const response = await fetch(`${GENIE}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
  return (await response.json()) as T
}

function summary(results: Result[]): string {
  const turns = results.flatMap((result) => result.turns)
  const asked = turns.filter((turn) => turn.steps.length > 0) // a clear yes needs no model
  const seconds = asked.map((turn) => turn.seconds).sort((a, b) => a - b)
  const steps = turns.flatMap((turn) => turn.steps)
  const cost = steps.reduce((sum, { model, inputTokens, outputTokens }) => {
    const price = PRICES[model]
    if (!price) throw new Error(`no price for ${model}`)
    return sum + (inputTokens * price[0] + outputTokens * price[1]) / 1_000_000
  }, 0)
  const count = (test: (result: Result) => boolean) => results.filter(test).length
  const models = Object.keys(PRICES).map((model) => `${model.split('/')[1]} ${Math.round((100 * steps.filter((step) => step.model === model).length) / steps.length)}%`)
  const rows = [
    ['Intents run', `${results.length} of ${intents.length}`],
    ['Task success', `${count((r) => r.success)} of ${results.length} (${Math.round((100 * count((r) => r.success)) / results.length)}%)`],
    ['Constraint violations', String(results.reduce((sum, result) => sum + result.violations.length, 0))],
    ['Offered a choice first where an order was expected', String(count((r) => r.nudged))],
    ['Average tool calls per intent', (turns.reduce((sum, turn) => sum + turn.tools.length, 0) / results.length).toFixed(1)],
    ['Time to answer, median', `${seconds[Math.floor(seconds.length / 2)]?.toFixed(1)} s`],
    ['Time to answer, 95th percentile', `${seconds[Math.floor(seconds.length * 0.95)]?.toFixed(1)} s`],
    ['Average cost per intent at list price', `$${(cost / results.length).toFixed(4)} ($0 on the free plan)`],
    ['Model that answered', models.join(', ')],
  ]
  return ['| Measure | Result |', '|---|---|', ...rows.map(([name, value]) => `| ${name} | ${value} |`)].join('\n')
}

const args = process.argv.slice(2)
const ids = args.filter((arg) => /^\d+$/.test(arg)).map(Number)
const keep = ids.length > 0 || args.includes('--missing')
const results = new Map<number, Result>(keep && existsSync(RESULTS) ? (JSON.parse(readFileSync(RESULTS, 'utf8')) as Result[]).map((result) => [result.id, result]) : [])
const todo = intents.filter(({ id }) => (ids.length ? ids.includes(id) : !results.has(id)))

for (const [index, intent] of todo.entries()) {
  const started = performance.now()
  let result: Result | undefined
  while (!result) {
    try {
      result = await run(intent)
    } catch (error) {
      if (!(error instanceof AllowanceUsedUp)) throw error
      if (error.minutes > LONGEST_WAIT_MINUTES) {
        console.log(`${error.message}. Results so far are saved; go on later with --missing.`)
        process.exit(1)
      }
      console.log(`     waiting ${error.minutes} min for Groq, then starting intent ${intent.id} again`)
      await sleep(error.minutes * 60)
    }
  }
  results.set(intent.id, result)
  writeFileSync(RESULTS, `${JSON.stringify([...results.values()].sort((a, b) => a.id - b.id), null, 2)}\n`)
  console.log(`${result.success ? 'ok  ' : 'FAIL'} ${String(intent.id).padStart(2)} ${intent.text} -> ${result.preview ?? result.turns.at(-1)?.reply}${result.nudged ? ' (after a nudge)' : ''}${[...result.failures, ...result.violations].map((why) => `\n       ${why}`).join('')}`)
  if (index < todo.length - 1) await sleep(Math.max(0, SECONDS_APART - (performance.now() - started) / 1000))
}
console.log(`\n${summary([...results.values()])}`)
