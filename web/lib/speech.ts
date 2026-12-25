import { getToolName, isToolUIPart, type UIMessage } from 'ai'
import { textOf } from './consent'
import { wordsOf, type Placed, type Preview } from './types'

/** What Genie says out loud: its text, or the card that the user would otherwise have to read. */
export function spoken(message: UIMessage): string {
  const last = message.parts.filter(isToolUIPart).at(-1)
  const text = textOf(message).trim()
  if (text || last?.state !== 'output-available') return text
  const name = getToolName(last)
  switch (name) {
    case 'preview_order': {
      const { items, restaurant_name, total, eta_minutes, warnings } = last.output as Preview
      const dishes = items.map(({ quantity, name }) => `${quantity} ${name}`).join(', ')
      return `${dishes}, from ${restaurant_name}. ${total} rupees in total, in ${eta_minutes} minutes. ${[...warnings, 'Shall I place the order?'].join(' ')}`
    }
    case 'place_order': {
      const result = last.output as Placed
      return result.status === 'NEEDS_SECOND_CONFIRMATION'
        ? `Nothing is ordered yet. Do you really want to pay ${result.total} rupees?`
        : `Ordered! It arrives in ${result.minutes_left} minutes.`
    }
    default:
      return wordsOf(name, last.output) ?? ''
  }
}
