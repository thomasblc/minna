// "Jarvis" at the start of what TranscribePsy heard. Unlike "QVAC", Jarvis is a name the model
// knows, so a short list of spellings and sounds covers it. Only the start of a sentence counts:
// "I told Jarvis about it" stays asleep.

// What comes before the name. A quick "Hey" is often heard as "Pay", "K." or "A" (wake-probe, 8 voices).
const LEAD = new Set(['hey', 'hi', 'ok', 'okay', 'oh', 'hello', 'dis', 'eh', 'he', 'hay', 'pay', 'k', 'a', 'hei', 'yo'])
// Spellings heard for "Jarvis" with 8 voices (scripts/wake-probe.mjs): JavaS, Javis, Jervis, JARMIS,
// JORMIS, Jivas, Jarvie (French voice), and Sharvis (US voice Samantha, every time, eval/run-audio.mjs).
const NAMES = new Set(['jarvis', 'jarvys', 'jervis', 'jarviss', 'jarvas', 'javis', 'javas', 'jarvi', 'jarvie', 'jarviz', 'charvis', 'garvis', 'yarvis', 'jarbis', 'djarvis', 'jarviis', 'jarmis', 'jormis', 'jivas', 'jovis', 'sharvis', 'sharvys'])
// The same by sound: a j-like start, a vowel, "rv" (or "rm", heard once) or a v-like consonant,
// a vowel, then s. "James", "Jobs", "Java" and "Give" stay asleep.
const SOUND = /^(j|dj|dg|g|y|ch|sh)(a|o|e|i)(r[vmbw]|[vbw])(i|e|a|y)(s|z)$/
// Real names that are one sound away: they wake it only right after "hey" or "ok".
const AFTER_LEAD = new Set(['davis'])

const bare = (w) => String(w || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '')

function distance (a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  }
  return d[a.length][b.length]
}

// A real name one letter from Jarvis must not wake it ("Travis", "Harvis" is rare but "Davis" is not).
const NOT = new Set(['travis', 'davis', 'harvey', 'marvis', 'mavis', 'avis', 'service', 'chavis', 'gives', 'jeeves'])
const isName = (w) => NAMES.has(w) || (!NOT.has(w) && w.length >= 5 && w.length <= 8 && (SOUND.test(w) || (/^[jgdy]/.test(w) && distance(w, 'jarvis') <= 1)))

/** { wake, rest }: rest is what follows "Jarvis" (the request), without leading punctuation. */
export function wake (text) {
  const words = String(text || '').split(/\s+/).filter(Boolean)
  for (let i = 0; i < Math.min(2, words.length); i++) {
    const w = bare(words[i])
    if (isName(w) || (i === 1 && AFTER_LEAD.has(w))) return { wake: true, rest: words.slice(i + 1).join(' ').replace(/^[\s,.!?;:]+/, '').trim() }
    if (i === 0 && !LEAD.has(w)) break // only "Jarvis ..." or "Hey Jarvis ..."
  }
  return { wake: false, rest: String(text || '').trim() }
}
