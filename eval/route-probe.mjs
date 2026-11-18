// Prints what the router (writer model) picks for each request given on the command line.
import { createPipeline } from '../lib/pipeline.mjs'
import { ROUTER, parseRoute } from '../core/tools.mjs'
const sdk = await import('@qvac/sdk')
const pipe = createPipeline(sdk)
for (const text of process.argv.slice(2)) {
  const t = performance.now()
  const r = await pipe.write({ system: ROUTER, user: `Latest request: "${text}"`, predict: 40 })
  console.log(`${Math.round(performance.now() - t)} ms | ${JSON.stringify(r.text)} -> ${parseRoute(r.text)} | ${text}`)
}
process.exit(0)
