// Weather (Open-Meteo), place names (Nominatim) and keyless web search. Only fetch: runs in Node,
// Bare and React Native, so the Mac and the phone share it.
const UA = 'qvac-jarvis-prototype/0.1'
// AbortSignal.timeout is missing on some runtimes (Hermes): same behaviour, by hand.
const timeoutSignal = (ms) => {
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) return AbortSignal.timeout(ms)
  const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal
}
/** @returns {Promise<any>} */
async function getJson (url, opts = {}) {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json', ...(opts.headers || {}) }, signal: timeoutSignal(opts.timeout || 8000) })
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`)
  return r.json()
}

// ---- weather: Open-Meteo (no key; free for non-commercial use) -------------------------------------
const WMO = { 0: 'clear sky', 1: 'mostly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'freezing fog', 51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'heavy freezing rain', 71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains', 80: 'light showers', 81: 'showers', 82: 'heavy showers', 85: 'snow showers', 86: 'heavy snow showers', 95: 'thunderstorm', 96: 'thunderstorm with hail', 99: 'thunderstorm with heavy hail' }
// A town looked up once per session, a forecast reused for 15 minutes (Open-Meteo updates hourly):
// "weather here" right after launch, or asked twice, answers with no network wait.
const places = new Map()
const forecasts = new Map()
const FRESH_MS = 15 * 60e3
async function geocode (name) {
  const k = String(name).trim().toLowerCase()
  if (places.has(k)) return places.get(k)
  const p = await geocodeNow(name)
  if (p) places.set(k, p)
  return p
}
async function geocodeNow (name) {
  const j = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=en&format=json`)
  const g = j.results?.[0]
  if (!g) return null
  return { lat: g.latitude, lon: g.longitude, label: [g.name, g.admin1, g.country].filter(Boolean).join(', ') }
}
/** WMO code -> the icon family the page draws. */
export const skyOf = (code) => (code <= 1 ? 'sun' : code === 2 ? 'partly' : code === 3 ? 'cloud' : code < 50 ? 'fog' : code < 70 || (code >= 80 && code < 85) ? 'rain' : code < 90 ? 'snow' : 'storm')
export async function weather ({ city, date }, ctx) {
  let place = null
  if (city) place = await geocode(city)
  // The weather is said for the town, never the street ("Limassol", not the full address).
  else if (ctx.location) place = { lat: ctx.location.lat, lon: ctx.location.lon, label: (ctx.place && townOf(ctx.place)) || 'where you are' }
  else if (ctx.homeCity) place = await geocode(ctx.homeCity)
  if (!place) return { text: city ? `No place called "${city}" was found.` : 'The location is not available. Ask the user which city.' }
  const fk = `${place.lat.toFixed(2)},${place.lon.toFixed(2)}`
  const hit = forecasts.get(fk)
  const j = hit && Date.now() - hit.at < FRESH_MS ? hit.j : await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}&current=temperature_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=16`)
  if (!hit || hit.j !== j) forecasts.set(fk, { at: Date.now(), j })
  const days = j.daily?.time || []
  const want = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? date : days[0]
  const i = days.indexOf(want)
  if (i < 0) return { text: `${place.label}: no forecast for ${date} (forecasts go up to ${days.at(-1)}).` }
  const d = j.daily
  const label = new Date(`${want}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
  const now = i === 0 && j.current ? ` Now: ${Math.round(j.current.temperature_2m)} degrees, ${WMO[j.current.weather_code] || 'unknown'}.` : ''
  // The card: the asked day and the two after it, like a phone's weather app.
  const card = {
    type: 'weather',
    place: place.label.split(',')[0],
    now: i === 0 && j.current ? { temp: Math.round(j.current.temperature_2m), desc: WMO[j.current.weather_code] || '', sky: skyOf(j.current.weather_code) } : null,
    days: [i, i + 1, i + 2].filter((k) => k < days.length).map((k) => ({ label: k === 0 ? 'Today' : k === 1 ? 'Tomorrow' : new Date(`${days[k]}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long' }), desc: WMO[d.weather_code[k]] || '', sky: skyOf(d.weather_code[k]), min: Math.round(d.temperature_2m_min[k]), max: Math.round(d.temperature_2m_max[k]), rain: d.precipitation_probability_max[k] ?? 0 }))
  }
  // Said the way a person says it: "Tomorrow in Nairobi: mostly clear, between 14 and 28 degrees...".
  const town = place.label.split(',')[0]
  const when = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : `On ${label}`
  const nowSaid = i === 0 && j.current ? ` Right now it's ${Math.round(j.current.temperature_2m)} degrees.` : ''
  return { text: `${when} in ${town}: ${WMO[d.weather_code[i]] || 'unknown'}, between ${Math.round(d.temperature_2m_min[i])} and ${Math.round(d.temperature_2m_max[i])} degrees, with a ${d.precipitation_probability_max[i] ?? 0}% chance of rain.${nowSaid} (Open-Meteo)`, card }
}

// ---- location: the browser's position, named by OpenStreetMap's Nominatim (1 request a second max) --
let rev = { key: '', label: '' }
export async function placeName (loc) {
  if (!loc) return null
  const key = `${loc.lat.toFixed(3)},${loc.lon.toFixed(3)}`
  if (rev.key === key) return rev.label
  try {
    const j = await getJson(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${loc.lat}&lon=${loc.lon}&zoom=17&addressdetails=1&accept-language=en`)
    const a = j.address || {}
    const street = [a.road, a.house_number].filter(Boolean).join(' ')
    const town = a.city || a.town || a.village || a.municipality || ''
    rev = { key, label: [street, [a.postcode, town].filter(Boolean).join(' '), a.country].filter(Boolean).join(', ') }
  } catch { rev = { key, label: `${loc.lat.toFixed(4)}, ${loc.lon.toFixed(4)}` } }
  return rev.label
}

// ---- web search with no key, the way the QV.AC app does it -------------------------------------------
// Several engines are asked in parallel (DuckDuckGo's and Brave's public result pages, plus the
// Wikipedia API), each with an 8 s limit; the results are merged by position, duplicates dropped,
// and the best page is opened for the sentences that answer the question. Two differences with a
// scraper: Jarvis says who it is (an honest User-Agent, never a browser's), and an engine that
// refuses it is simply counted as failed and left alone for COOLDOWN_MS, never worked around.
const UA_APP = 'qvac-jarvis-prototype/0.1 (local assistant)'
const ENGINE_TIMEOUT_MS = 8000
const COOLDOWN_MS = 15 * 60e3
const refusedUntil = {}
const decode = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim()
async function getText (url, opts = {}) {
  const r = await fetch(url, { method: opts.method || 'GET', body: opts.body, headers: { 'user-agent': UA_APP, accept: 'text/html,application/json', ...(opts.headers || {}) }, redirect: 'follow', signal: timeoutSignal(opts.timeout || ENGINE_TIMEOUT_MS) })
  if (!r.ok || r.status === 202) throw Object.assign(new Error(`${new URL(url).host} answered ${r.status}`), { refused: [202, 403, 429].includes(r.status) })
  return (await r.text()).slice(0, 2_000_000)
}
const STOP = new Set('the a an of in on at to for is are was were who what when where which how did does do this that and or with by from about'.split(' '))
const words = (s) => (String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => w.length > 1 && !STOP.has(w))
/** The sentences of a text that share the most words with the question, in their original order. */
function bestSentences (text, query, n = 5) {
  const q = new Set(words(query))
  const sentences = String(text).replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).filter((s) => s.length > 30 && s.length < 400)
  const scored = sentences.map((s, i) => ({ s, i, n: words(s).filter((w) => q.has(w)).length })).filter((x) => x.n > 0)
  return scored.sort((a, b) => b.n - a.n || a.i - b.i).slice(0, n).sort((a, b) => a.i - b.i).map((x) => x.s).join(' ')
}
const ENGINES = {
  async duckduckgo (query) {
    const html = await getText('https://html.duckduckgo.com/html/', { method: 'POST', body: `q=${encodeURIComponent(query)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } })
    if (!/result__a/.test(html)) throw Object.assign(new Error('duckduckgo refused'), { refused: true })
    const links = [...html.matchAll(/<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)]
    const snippets = [...html.matchAll(/<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => decode(m[1]))
    return links.map((m, i) => {
      let url = m[1]
      const u = /uddg=([^&]+)/.exec(url); if (u) url = decodeURIComponent(u[1])
      return { title: decode(m[2]), url, snippet: snippets[i] || '' }
    }).filter((r) => /^https?:\/\//.test(r.url) && !/duckduckgo\.com/.test(r.url))
  },
  async brave (query) {
    const html = await getText(`https://search.brave.com/search?q=${encodeURIComponent(query)}&source=web`)
    const blocks = html.split(/<div[^>]*class="snippet[^"]*"[^>]*data-type="web"/).slice(1)
    if (!blocks.length) throw Object.assign(new Error('brave refused'), { refused: true })
    return blocks.map((b) => {
      const url = /href="(https?:\/\/[^"]+)"/.exec(b)?.[1]
      return {
        title: decode(/class="title[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(b)?.[1]),
        url: url ? decode(url) : null,
        snippet: decode(/class="generic-snippet[^"]*"[^>]*>\s*<div[^>]*class="content[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(b)?.[1])
      }
    }).filter((r) => r.url && r.title && !/brave\.com/.test(r.url))
  },
  async wikipedia (query) {
    const s = JSON.parse(await getText(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=2&format=json`))
    const titles = (s.query?.search || []).map((x) => x.title)
    if (!titles.length) return []
    // The whole article: the fact asked for (a score, the current holder) is often in the body.
    const e = JSON.parse(await getText(`https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exlimit=2&titles=${encodeURIComponent(titles.join('|'))}&format=json`))
    return Object.values(e.query?.pages || {}).filter((p) => p.extract).map((p) => {
      const intro = p.extract.split(/\n\n|\n==/)[0].replace(/\s+/g, ' ').slice(0, 1200)
      const best = bestSentences(p.extract, query)
      return { title: p.title, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}`, snippet: best && !intro.includes(best.slice(0, 60)) ? `${intro} ... ${best}` : intro }
    })
  }
}
/** Every engine at once; merged by position (an earlier engine first on a tie), duplicates dropped. */
export async function webSearch (query, max = 6) {
  const names = Object.keys(ENGINES).filter((n) => (refusedUntil[n] || 0) <= Date.now())
  const settled = await Promise.allSettled(names.map((n) => ENGINES[n](query)))
  const summary = {}
  const lists = settled.map((s, i) => {
    const n = names[i]
    if (s.status === 'fulfilled') { summary[n] = s.value.length ? 'ok' : 'empty'; return s.value.slice(0, max) }
    summary[n] = s.reason?.refused ? 'refused' : 'failed'
    if (s.reason?.refused) refusedUntil[n] = Date.now() + COOLDOWN_MS
    return []
  })
  const seen = new Set(); const merged = []
  for (let pos = 0; pos < max; pos++) {
    for (const list of lists) {
      const r = list[pos]
      if (!r) continue
      const key = r.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')
      if (!seen.has(key)) { seen.add(key); merged.push(r) }
    }
  }
  return { results: merged.slice(0, max), summary }
}
/** A result page's sentences that answer the question (the QV.AC app reads pages with a separate fetch tool). */
async function readPage (url, query) {
  const html = await getText(url, { timeout: 6000 })
  const body = html.replace(/<(script|style|nav|header|footer|aside|noscript|svg|form)[\s\S]*?<\/\1>/gi, ' ')
  const text = [...body.matchAll(/<(p|li|td|h[1-3])[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => decode(m[2])).filter((t) => t.length > 40).join(' ')
  return bestSentences(text, query)
}
export async function search ({ query }) {
  const { results, summary } = await webSearch(query)
  if (!results.length) {
    const all = Object.values(summary)
    return all.length && all.every((s) => s === 'refused' || s === 'failed')
      ? `Web search is unavailable right now (every engine failed). Say so; do not answer from memory as if it were current.`
      : `Nothing found on the web for "${query}".`
  }
  const host = (u) => new URL(u).hostname.replace(/^www\./, '')
  const top = results.find((r) => !/wikipedia\.org/.test(r.url))
  const page = top ? await readPage(top.url, query).catch(() => '') : ''
  const lines = results.map((r, i) => `${i + 1}. ${r.title} (${host(r.url)})${r.snippet ? `: ${r.snippet.slice(0, 400)}` : ''}`)
  const used = Object.entries(summary).filter(([, s]) => s === 'ok').map(([n]) => n).join(', ')
  return `Web results for "${query}" (${used || 'no engine'}):\n${lines.join('\n')}${page ? `\nFrom ${host(top.url)}: ${page}` : ''}`
}

/** "Via Nassa 5, 6900 Lugano, Switzerland" -> "Lugano": the part with the postcode, without it. */
export function townOf (address) {
  const parts = String(address).split(',').map((x) => x.trim())
  return parts.find((x) => /\d{3,}/.test(x) && /\p{L}{3,}/u.test(x))?.replace(/[\d-]+/g, '').trim() || parts.at(-2) || null
}
