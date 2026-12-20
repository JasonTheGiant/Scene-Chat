/**
 * A reply without a tool call hands the turn back to the owner. Some models end a progress report
 * with what they are about to do ("I'll start by searching for the plain models.") and call nothing,
 * which stops the work after every reply: the owner has to write "continue" each time (seen
 * 2026-12-04 with a 31b model on OpenRouter, three times in one session). Such a reply is recognised
 * here, and the session tells the model to go on instead of handing back (session.ts `steps`).
 *
 * What counts: the close of the reply says, in the first person, that the writer is about to do
 * something, and does not leave the next move to the owner. A question, an offer that waits for a
 * yes, a wait for someone else, or "I am finished" is a handing back and is left alone. So is a
 * report that only says what was done.
 */

/** "I'll", "I will", "Let me", "Let's", "I'm going to": the writer is about to act. ("Let me know" is the owner's move.) */
const INTENT = /\b(?:I['’]ll|I will|I shall|I['’]m (?:now )?going to|I am (?:now )?going to|let me(?! know)|let['’]s|I (?:now )?need to|I['’]m (?:now )?(?:starting|proceeding|moving on|going ahead))\b/gi

/**
 * What may follow that and still be no announcement of work: a promise to remember, a summary, a
 * wait. Everything else counts as work. The list is of what does not count, because a miss here
 * costs the owner a "continue" (the fault this file is for), and a false alarm costs one short
 * reply saying that the work is done.
 */
const NOT_WORK =
  /^(?:\s+(?:now|then|just|also|first|next|simply|quickly|immediately|be sure to|make sure to))*\s+(?:keep|remember|note|bear|summari[sz]e|recap|wait|be|leave|stop|hold|pause|let you|explain|describe|outline|report back|conclude|end|finish here|assume|say|mention|point out|flag|stand by|hand|defer|refrain|avoid|skip|know|ask|hear|have to (?:wait|ask|stop))\b/i

/** The next move is the owner's, or someone else's: a question, a condition on them, an offer, a wait, an ending. */
const THEIRS =
  /\?|\b(?:if you(?:['’]d| would)? (?:like|want|prefer|agree|approve|confirm)|once you|when you|after you|let me know|tell me|say the word|your (?:call|decision|go-ahead|approval|confirmation|answer|choice)|would you|do you want|shall I|should I|want me to|up to you|before I (?:start|begin|proceed|go|continue|download)|wait(?:ing)? (?:for|on|until)|until the \w+|once the \w+|after which|will be able to|I(?:['’]m| am) (?:now )?(?:finished|done|blocked|stuck)|cannot (?:go on|continue|proceed)|can['’]t (?:go on|continue|proceed))\b/i

/** The close of a reply: its last paragraph, or the last few sentences of a long one. */
function closeOf(text: string): string {
  const paragraphs = text
    .trim()
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
  let close = paragraphs[paragraphs.length - 1] ?? ''
  // a closing line as short as "I'll start now." leans on the paragraph before it for whose move it is
  if (close.length < 80 && paragraphs.length > 1) close = `${paragraphs[paragraphs.length - 2]}\n${close}`
  return close.slice(-700)
}

/** The reply ends by saying that the writer is about to do more work, and calls for nobody's answer. */
export function announcesMoreWork(text: string): boolean {
  const close = closeOf(text)
  if (!close || THEIRS.test(close)) return false
  // the announcement is in the last sentences: an "I'll" early in a long closing paragraph is part of the account
  const sentences = close.split(/(?<=[.!:;])\s+|\n+/).filter((s) => s.trim())
  return sentences.slice(-3).some((s) => [...s.matchAll(INTENT)].some((m) => !NOT_WORK.test(s.slice(m.index + m[0].length))))
}

/** What the model is told then. It reads as a message of the owner's turn, marked as the lab's own. */
export const GO_ON =
  '(automatic) You wrote what you would do next and called no tool. A reply without a tool call ends your turn: nothing more happens until the owner writes again. If there is work left that you can do yourself, do it now, by calling the tool in this reply. That does not cover a step the owner asked to see or to decide first (adopting a workflow or a model for the app, a large download, deleting something): for such a step, say in one line that it waits for them. If you are finished, or cannot go on without the owner, say so in one line.'
