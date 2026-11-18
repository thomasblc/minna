// Phrases answered in code, without the model: faster, and never misread. Home Assistant does the
// same for fixed commands. Only whole, short utterances match, so "yes, and also text Sarah" goes
// to the model.

// The assistant's name around a short command is not part of it ("Jarvis, yes", "stop Jarvis").
const clean = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, ' ').replace(/\s+/g, ' ').trim()
  .replace(/^(?:(?:hey|ok|okay|dis) )?jarvis /, '').replace(/ jarvis$/, '')

// A yes is one of these words, optionally followed by one of the tails: "yes, send it", "ok go ahead".
const YES = /^(yes|yeah|yep|yup|sure|ok|okay|confirm|correct|right|please do|send it|send|do it|go ahead|oui|ouais|d accord|vas y|envoie|envoie le|c est bon)( please| send it| send| do it| go ahead| that s right| vas y| envoie| envoie le| merci)?$/
// Heard by the microphone, a send is only confirmed by a clear yes: "okay" or "right" from a TV or
// someone else in the room must not send a message.
const YES_SPOKEN = /^(yes|yeah|yep|oui|ouais|send it|go ahead|confirm|envoie|envoie le|vas y|vas y envoie)( please| send it| do it| go ahead| envoie| envoie le| vas y| merci)?$|^(ok|okay|sure|d accord|c est bon)( send it| go ahead| do it| envoie| envoie le| vas y)$/
const NO = /^(no|nope|don t|do not|cancel|cancel it|stop|never mind|nevermind|forget it|non|annule|laisse tomber)( thanks| thank you| don t send it| do not send it| merci| n envoie pas)?$/
const STOP = /^(stop|be quiet|quiet|shut up|enough|silence|tais toi|stop jarvis)$/
const TIME = /^(what time is it|what s the time|what is the time|quelle heure est il)$/
const DATE = /^(what s the date|what is the date|what day is it|what s today s date|quel jour sommes nous|on est quel jour)$/

/**
 * { kind: 'yes' | 'no' | 'stop' | 'time' | 'date' } or null. `pending` is true while an action waits
 * for an answer; `spoken` (live microphone) asks for a clear yes.
 */
export function fastpath (text, { pending = false, spoken = false } = {}) {
  const t = clean(text)
  if (!t) return null
  if (pending && (spoken ? YES_SPOKEN : YES).test(t)) return { kind: 'yes' }
  // A loose "okay" heard by the microphone: not enough to send, not a new request either.
  if (pending && spoken && YES.test(t)) return { kind: 'unclear' }
  if (pending && NO.test(t)) return { kind: 'no' }
  if (STOP.test(t)) return { kind: 'stop' }
  if (TIME.test(t)) return { kind: 'time' }
  if (DATE.test(t)) return { kind: 'date' }
  return null
}

export function fastAnswer (kind, now = new Date()) {
  if (kind === 'time') return `It's ${now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.`
  if (kind === 'date') return `It's ${now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}.`
  return ''
}
