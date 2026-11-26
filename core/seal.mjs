// A yes confirms exactly what the card showed. When a tool returns an action to confirm (a message,
// an email, a payment, a calendar or contact change), the app seals it: a frozen copy with an id and
// its canonical text (every field, keys sorted). The app keeps id -> text of the cards it showed, and
// a yes runs an action only if its id is one of them and its text is still the same. A changed
// recipient, amount, text or time is a new action and needs a new yes.

let n = 0
const newId = () => `a${Date.now().toString(36)}${(n++).toString(36)}${Math.random().toString(36).slice(2, 8)}`

/** Every field, keys sorted, BigInt as text: two actions are the same only if this text is. */
export function canonical (v) {
  if (typeof v === 'bigint') return JSON.stringify(`${v}n`)
  if (v === undefined || typeof v === 'function' || typeof v === 'symbol') return 'null'
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  return `{${Object.keys(v).filter((k) => k !== 'sealId' && v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
}

function freeze (v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); for (const k of Object.keys(v)) freeze(v[k]) }
  return v
}

/** A frozen copy of `action` with a new `sealId`, and its text: { action, text }. */
export function seal (action) {
  const copy = JSON.parse(JSON.stringify(action, (k, v) => (typeof v === 'bigint' ? `${v}` : v)))
  copy.sealId = newId()
  return { action: freeze(copy), text: canonical(copy) }
}

/** True when `action` is a card that was shown (`shown`: Map sealId -> text) and has not changed. */
export function sameAsShown (action, shown) {
  if (!action || typeof action !== 'object' || typeof action.sealId !== 'string') return false
  const text = shown.get(action.sealId)
  return typeof text === 'string' && text === canonical(action)
}
