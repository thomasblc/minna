// Which language the user spoke (fr or en), from common words and accents. No I/O: runs in Node, Bare and React Native.
const FR = new Set("le la les des est et que qui pour pas vous je ce dans sur avec du une un il elle au aux mais ou sont très plus peux quoi ici cette ces nous être votre vos ne c'est qu'est-ce quel quelle temps fait demain envoie dis message appelle écris ecris montre trouve rappelle cherche lis réponds reponds combien comment où quand mes mon ma moi j'ai aujourd'hui ce soir maison".split(' '))
const EN = new Set('the is are and what can this that for you it of to here does how which with there has have be on at your from or not my me will do send tell text message weather'.split(' '))
export function langOf (text) {
  const tokens = String(text).toLowerCase().match(/[\p{L}']+/gu) || []
  // Accents count only outside names: "What's André's number?" is English. A capitalised word
  // other than the first is taken for a name.
  const words = String(text).match(/[\p{L}']+/gu) || []
  const accents = words.filter((w, i) => i === 0 || w[0] === w[0].toLowerCase()).join(' ').match(/[çéèêàùœ]/gi) || []
  const fr = tokens.filter((t) => FR.has(t)).length + 2 * accents.length
  const en = tokens.filter((t) => EN.has(t)).length
  return fr > en ? 'fr' : 'en'
}
