// The Mac's friends: the shared P2P code in core/friends.mjs on Node, kept in JSON files.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import Hyperswarm from 'hyperswarm'
import hcrypto from 'hypercore-crypto'
import { createFriends as create } from '../core/friends.mjs'

export function createFriends ({ dir, ...rest }) {
  fs.mkdirSync(dir, { recursive: true })
  const file = (name) => path.join(dir, `${name}.json`)
  const store = {
    read: (name) => { try { return JSON.parse(fs.readFileSync(file(name), 'utf8')) } catch { return null } },
    write: (name, value) => fs.writeFileSync(file(name), JSON.stringify(value, null, 2), { mode: 0o600 })
  }
  return create({ ...rest, store, deps: { crypto, Hyperswarm, hcrypto } })
}
