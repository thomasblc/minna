// Model files checked before every load against core/model-manifest.mjs (commit-pinned URL, size,
// SHA-256), as lib/models.mjs does on the Mac. The SDK caches a URL download in
// Documents/.qvac/models as <16 hex of sha256(url)>_<file>; the manifest lists both names (pinned
// commit, and the older resolve/main one) so a file already downloaded is kept after its check.
import * as sdk from '@qvac/sdk'
import { Paths, File } from 'expo-file-system'
import { fileSha256 } from 'jarvis-native'
import { MODELS, CACHE_NAMES, pinnedUrl, nameOfHash, mismatch, unknown } from '../../core/model-manifest.mjs'

const cacheDir = () => decodeURIComponent(Paths.document.uri.replace(/^file:\/\//, '')) + '.qvac/models/'
const file = (p) => new File('file://' + p)
const drop = (p) => { try { file(p).delete() } catch {} }

// null: no file; false: there, but wrong size or hash; true: the published bytes.
async function matches (p, m) {
  let f; try { f = file(p); if (!f.exists) return null } catch { return null }
  if (f.size !== m.size) return false
  return (await fileSha256(p)) === m.sha256
}

// The local path of a published model, after its check; downloads the pinned commit when missing.
export async function verifiedModel (name, onProgress) {
  const m = MODELS[name]
  if (!m?.repo) throw unknown(name)
  const ours = CACHE_NAMES[name].map((n) => cacheDir() + n)
  for (const p of ours) {
    const ok = await matches(p, m)
    if (ok) return p
    if (ok === false) { drop(p); throw mismatch(name) }
  }
  await sdk.downloadAsset({ assetSrc: pinnedUrl(name), ...(onProgress ? { onProgress } : {}) })
  if (await matches(ours[0], m)) return ours[0]
  drop(ours[0])
  throw mismatch(name)
}

// A file copied by adb into the external folder (speed bench): loaded only if its hash is in the
// manifest. Not deleted on a mismatch: it is not Jarvis's file.
export async function verifiedLocal (p) {
  const sha = await fileSha256(p)
  if (!sha || !nameOfHash(sha)) throw unknown(p.split('/').pop())
  return p
}
