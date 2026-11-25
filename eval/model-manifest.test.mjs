// The model manifest and the check before every load (lib/models.mjs).
//   node --test eval/model-manifest.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MODELS, CACHE_NAMES, pinnedUrl, mainUrl, ModelCheckError } from '../core/model-manifest.mjs'

const short = (u) => crypto.createHash('sha256').update(u).digest('hex').slice(0, 16)
const REAL_HOME = os.homedir()

test('every downloadable file is pinned to a full commit, with a size and a SHA-256', () => {
  for (const [name, m] of Object.entries(MODELS)) {
    assert.match(m.sha256, /^[0-9a-f]{64}$/, name)
    assert.ok(Number.isInteger(m.size) && m.size > 1e6, name)
    if (!m.repo) continue
    assert.match(m.rev, /^[0-9a-f]{40}$/, name)
    assert.ok(pinnedUrl(name).includes(`/resolve/${m.rev}/`), name)
  }
})
test('the precomputed cache names are the SDK\'s (sha256 of the URL, 16 hex)', () => {
  for (const name of Object.keys(MODELS).filter((n) => MODELS[n].repo)) {
    assert.deepEqual(CACHE_NAMES[name], [`${short(pinnedUrl(name))}_${name}`, `${short(mainUrl(name))}_${name}`], name)
  }
})

// A fresh module instance whose cache is <home>/.qvac/models.
async function modelsWithHome (home) {
  const before = process.env.HOME
  process.env.HOME = home
  try { return await import(`../lib/models.mjs?home=${encodeURIComponent(home)}`) } finally { process.env.HOME = before }
}
const noDownload = { downloadAsset: async () => { throw new Error('no download in this test') } }

test('Jarvis\'s own cache file with wrong bytes is deleted and not loaded', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-models-'))
  const cache = path.join(home, '.qvac', 'models'); fs.mkdirSync(cache, { recursive: true })
  const name = 'transcribepsy-250m-eu-sub.gguf'
  const bad = path.join(cache, CACHE_NAMES[name][1])
  fs.writeFileSync(bad, ''); fs.truncateSync(bad, MODELS[name].size) // right size, wrong bytes
  const { verifiedPath } = await modelsWithHome(home)
  await assert.rejects(verifiedPath(name, noDownload), (e) => e instanceof ModelCheckError && /did not match its checksum/.test(e.message))
  assert.equal(fs.existsSync(bad), false)
})
test('another recipe\'s copy with the same name and wrong bytes is skipped, not deleted', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-models-'))
  const cache = path.join(home, '.qvac', 'models'); fs.mkdirSync(cache, { recursive: true })
  const name = 'transcribepsy-250m-eu-sub.gguf'
  const other = path.join(cache, `0123456789abcdef_${name}`)
  fs.writeFileSync(other, 'not a model')
  let asked = null
  const { verifiedPath } = await modelsWithHome(home)
  await assert.rejects(verifiedPath(name, { downloadAsset: async (o) => { asked = o.assetSrc } }), ModelCheckError)
  assert.equal(asked, pinnedUrl(name)) // it downloads the pinned commit instead
  assert.equal(fs.existsSync(other), true)
})
test('a name or a path that is not in the manifest is refused', async () => {
  const { verifiedPath } = await modelsWithHome(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-models-')))
  await assert.rejects(verifiedPath('evil.gguf', noDownload), /not a model Jarvis knows/)
  const f = path.join(os.tmpdir(), `jarvis-unknown-${process.pid}.gguf`); fs.writeFileSync(f, 'x')
  await assert.rejects(verifiedPath(f, noDownload), /not a model Jarvis knows/)
})
test('a real file already downloaded passes and is returned as a local path', { skip: !fs.readdirSync(path.join(REAL_HOME, '.qvac', 'models')).some((f) => f.endsWith('_transcribepsy-250m-eu-sub.gguf')) }, async () => {
  const { verifiedPath } = await modelsWithHome(REAL_HOME)
  const p = await verifiedPath('transcribepsy-250m-eu-sub.gguf', noDownload)
  assert.ok(p.startsWith(path.join(REAL_HOME, '.qvac', 'models')) && fs.existsSync(p))
})
