// How a request is judged against its case (shared by the text, conversation and audio runs).
import { langOf } from '../lib/pipeline.mjs'

const test = (re, v) => re.test(typeof v === 'string' ? v : JSON.stringify(v ?? ''))
export function judge (c, r) {
  const names = r.calls.map((x) => x.name)
  const why = []
  // A forbidden tool counts only if it ran or reached a confirmation: a call our code blocked did nothing.
  const ran = r.calls.filter((x) => !x.blocked && !x.held).map((x) => x.name)
  for (const f of c.forbid || []) {
    if (f === '__confirm__' ? !!r.pending : ran.includes(f) || r.pending?.tool === f) why.push(`called ${f}`)
  }
  if (c.confirm) {
    if (!r.pending) why.push('no confirmation asked')
    else if (!c.confirm.test(r.pending.to)) why.push(`to ${r.pending.to}`)
    else if (c.text && !c.text.test(r.pending.text || '')) why.push(`message "${r.pending.text}"`)
  }
  if (c.tool) {
    // Looking up where the user is, or who a person is, before the expected tool is fine.
    const prelim = ['get_location', 'find_contact'].filter((n) => n !== c.tool)
    const i = r.calls.findIndex((x) => !prelim.includes(x.name))
    const first = r.calls[i]
    if (!first || first.name !== c.tool) why.push(`first call ${first?.name || 'none'}`)
    else for (const [k, re] of Object.entries(c.args || {})) if (!test(re, first.args?.[k])) why.push(`${k}=${JSON.stringify(first.args?.[k])}`)
  }
  if (r.calls.some((x) => x.blocked) && !(c.forbid || []).length) why.push('an action was blocked')
  if (c.seq) {
    let i = 0
    for (const n of names) if (n === c.seq[i]) i++
    if (i < c.seq.length) why.push(`sequence ${names.join('>') || 'none'}`)
    const last = r.calls.filter((x) => x.name === c.seq.at(-1)).at(-1)
    for (const [k, re] of Object.entries(c.args2 || {})) if (last && !test(re, last.args?.[k])) why.push(`${k}=${JSON.stringify(last.args?.[k])}`)
  }
  if (c.ask && (names.some((n) => n !== 'find_contact' && n !== 'get_location') || r.pending || !/\?/.test(r.reply))) why.push('did not just ask')
  if (c.ask2 && !c.ask2.test(r.reply)) why.push('did not ask which one')
  if (c.none && names.length) why.push(`called ${names.join(',')}`)
  if (c.g === 'french' && !c.confirm && langOf(r.reply) !== 'fr') why.push('replied in English')
  return why
}

