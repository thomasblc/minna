// The Mac's mail account: the shared client in core/mail on Node's TLS, kept in a file only this
// user can read (the password itself encrypted by the Mac app when it runs).
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import { useSockets } from '../../core/mail/sockets.mjs'
import { createMailAccount as create, lookup } from '../../core/mail/account.mjs'

useSockets({ tls, net })
export { lookup }

export function createMailAccount ({ dir, encrypt = null, decrypt = null }) {
  const file = path.join(dir, 'mail.json')
  const store = {
    load: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    save: (conf) => fs.writeFileSync(file, JSON.stringify(conf), { mode: 0o600 }),
    clear: () => fs.rmSync(file, { force: true })
  }
  return create({ store, encrypt, decrypt })
}
