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

function home () {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-models-'))
  fs.mkdirSync(path.join(h, '.qvac', 'models'), { recursive: true })
  return { home: h, cache: path.join(h, '.qvac', 'models') }
}
const NAME = 'transcribepsy-250m-eu-sub.gguf'
const fake = (file, size) => { fs.writeFileSync(file, ''); fs.truncateSync(file, size) } // right size, wrong bytes

test('Jarvis\'s own download with wrong bytes is deleted and not loaded', async () => {
  const { home: h, cache } = home()
  const bad = path.join(cache, CACHE_NAMES[NAME][0]); fake(bad, MODELS[NAME].size)
  const { verifiedPath } = await modelsWithHome(h)
  await assert.rejects(verifiedPath(NAME, noDownload), (e) => e instanceof ModelCheckError && /did not match its checksum/.test(e.message))
  assert.equal(fs.existsSync(bad), false)
})
test('a download cut halfway is resumed, not deleted', async () => {
  const { home: h, cache } = home()
  const part = path.join(cache, CACHE_NAMES[NAME][0]); fake(part, 1000)
  let asked = null
  const { verifiedPath } = await modelsWithHome(h)
  await assert.rejects(verifiedPath(NAME, { downloadAsset: async (o) => { asked = o.assetSrc; assert.equal(fs.existsSync(part), true) } }), /did not finish/)
  assert.equal(asked, pinnedUrl(NAME))
  assert.equal(fs.existsSync(part), true)
})
test('the older resolve/main copy or another recipe\'s copy with wrong bytes is skipped, never deleted', async () => {
  const { home: h, cache } = home()
  const older = path.join(cache, CACHE_NAMES[NAME][1]); fake(older, MODELS[NAME].size)
  const other = path.join(cache, `0123456789abcdef_${NAME}`); fs.writeFileSync(other, 'not a model')
  let asked = null
  const { verifiedPath } = await modelsWithHome(h)
  await assert.rejects(verifiedPath(NAME, { downloadAsset: async (o) => { asked = o.assetSrc } }), /was not where the download/)
  assert.equal(asked, pinnedUrl(NAME)) // it downloads the pinned commit instead
  assert.equal(fs.existsSync(older), true)
  assert.equal(fs.existsSync(other), true)
})
test('a name or a path that is not in the manifest is refused', async () => {
  const { verifiedPath } = await modelsWithHome(home().home)
  await assert.rejects(verifiedPath('evil.gguf', noDownload), /not a model Jarvis knows/)
  await assert.rejects(verifiedPath('__proto__', noDownload), /not a model Jarvis knows/)
  const f = path.join(os.tmpdir(), `jarvis-unknown-${process.pid}.gguf`); fs.writeFileSync(f, 'x')
  await assert.rejects(verifiedPath(f, noDownload), /not a model Jarvis knows/)
})
// A real downloaded file, hard-linked into a temporary home: the check runs on the real bytes and
// can never delete the real file.
const REAL_CACHE = path.join(REAL_HOME, '.qvac', 'models')
const real = fs.existsSync(REAL_CACHE) ? fs.readdirSync(REAL_CACHE).find((f) => f.endsWith(`_${NAME}`) && fs.statSync(path.join(REAL_CACHE, f)).size === MODELS[NAME].size) : null
test('a real file already downloaded passes and is returned as a local path', { skip: !real }, async (t) => {
  const { home: h, cache } = home()
  const link = path.join(cache, CACHE_NAMES[NAME][1])
  try { fs.linkSync(path.join(REAL_CACHE, real), link) } catch { t.skip('no hard link possible from the real cache'); return }
  const { verifiedPath } = await modelsWithHome(h)
  assert.equal(await verifiedPath(NAME, noDownload), link)
})
