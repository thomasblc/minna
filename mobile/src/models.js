// Model files checked before every load against core/model-manifest.mjs (commit-pinned URL, size,
// SHA-256), as lib/models.mjs does on the Mac. The SDK caches a URL download in
// Documents/.qvac/models as <16 hex of sha256(url)>_<file>.
// - Jarvis's own download is the pinned-commit cache file: cut halfway, the SDK resumes it;
//   complete with the wrong bytes, it is deleted and nothing is loaded.
// - The file downloaded before pinning (resolve/main name) is loaded only if it matches; never deleted.
// - A file that cannot be hashed (no native fileSha256, a read error) is refused, never deleted.
import * as sdk from '@qvac/sdk'
import { Paths, File } from 'expo-file-system'
import { Platform } from 'react-native'
import { fileSha256 as sha256Of, log } from 'jarvis-native'
import { MODELS, CACHE_NAMES, pinnedUrl, nameOfHash, mismatch, missing, unfinished, cannotCheck, unknown } from '../../core/model-manifest.mjs'

const cacheDir = () => decodeURIComponent(Paths.document.uri.replace(/^file:\/\//, '')) + '.qvac/models/'
const file = (p) => new File('file://' + p)
// The hash, with its time in the log (the speed bench reads MODELCHECK lines).
async function fileSha256 (p) {
  const t0 = Date.now()
  const sha = await sha256Of(p)
  log(`MODELCHECK ${p.split('/').pop()} ${Date.now() - t0} ms`)
  return sha
}

// null: no file; 'short': smaller than published (a download cut halfway); false: wrong bytes;
// true: the published bytes. Throws when the file is there but cannot be hashed.
async function matches (p, m, name) {
  let f; try { f = file(p); if (!f.exists) return null } catch { return null }
  if (f.size < m.size) return 'short'
  if (f.size !== m.size) return false
  const sha = await fileSha256(p).catch(() => null)
  if (!sha) throw cannotCheck(name)
  return sha === m.sha256
}

// The local path of a published model, after its check; downloads (or resumes) the pinned commit.
export async function verifiedModel (name, onProgress) {
  const m = Object.hasOwn(MODELS, name) ? MODELS[name] : null
  if (!m?.repo) throw unknown(name)
  const [pinned, older] = CACHE_NAMES[name].map((n) => cacheDir() + n)
  if (await matches(pinned, m, name) === true) return pinned
  if (await matches(older, m, name) === true) return older
  const now = await matches(pinned, m, name)
  if (now === null || now === 'short') await sdk.downloadAsset({ assetSrc: pinnedUrl(name), ...(onProgress ? { onProgress } : {}) })
  const got = await matches(pinned, m, name)
  if (got === true) return pinned
  if (got === null) throw missing(name)
  if (got === 'short') throw unfinished(name)
  try { file(pinned).delete() } catch {}
  throw mismatch(name)
}

// A file copied by adb into the external folder (speed bench): loaded only if its hash is in the
// manifest. Not deleted on a mismatch: it is not Jarvis's file. Refused below Android 11, where
// other apps with storage access can write that folder (as the image model is).
export async function verifiedLocal (p) {
  const name = p.split('/').pop()
  if (Platform.OS === 'android' && Platform.Version < 30) throw unknown(name)
  const sha = await fileSha256(p).catch(() => null)
  if (!sha) throw cannotCheck(name)
  if (!nameOfHash(sha)) throw unknown(name)
  return p
}
