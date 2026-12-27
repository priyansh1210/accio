import { wordsIn } from './brief'

/** Words that say nothing about what the user wants, in English and Hinglish. A diet, a taste, a meal or a price is never in here. */
const VAGUE = new Set(wordsIn(`
  something anything some any thing nice good great tasty yummy delicious best food dish meal eat eating hungry
  i im m d me we us you u am are is can could would will like want need have get give bring order please pls plz
  to a an the for of and now today really very so just hi hello hey genie
  kuch kuchh accha acha achha acchi badhiya mast khana khaana khane khilao khila do dedo de dena mangao mangwao chahiye chaiye
  mujhe hume hai hain hoon hu bhi yaar bhai aaj bhook bhukh lagi
  कुछ अच्छा अच्छी खाना खाने खिलाओ दो चाहिए मुझे भूख लगी है हूँ भी भाई आज`))

/** These point at a dish, so they say nothing only while the cart is empty. */
const POINTING = new Set(wordsIn('make it that this them one two three four five double more another kar ise isko'))

/** True only if every word is empty of meaning. One word we do not know, and Genie decides for itself. */
export function nothingToGoOn(text: string, cartIsEmpty: boolean): boolean {
  return wordsIn(text).every((word) => VAGUE.has(word) || (cartIsEmpty && (POINTING.has(word) || /^\d+$/.test(word))))
}
