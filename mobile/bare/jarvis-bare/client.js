// The app side: Metro-safe wrappers around the worker plugin (plugin.js).
import { loadModel, invokePlugin } from '@qvac/sdk'

let id = null
/** Starts the plugin once. modelSrc must name an existing local file (the plugin needs no model). */
export async function start (anchorPath) {
  if (id) return id
  id = await loadModel({ modelType: 'jarvis-bare', modelSrc: anchorPath, modelConfig: {} })
  return id
}
const call = (handler, params = {}) => invokePlugin({ modelId: id, handler, params })
export const ping = (host) => call('ping', host ? { host } : {})
export const mailLookup = (address) => call('mailLookup', { address })
export const mailConnect = (address, password) => call('mailConnect', { address, password })
export const mailRead = (conf, password, query) => call('mailRead', { conf, password, query })
export const mailSend = (conf, password, mail) => call('mailSend', { conf, password, mail })
export const mailWarm = (conf, password) => call('mailWarm', { conf, password })
export const mailClose = () => call('mailClose')
// identity: the P2P identity kept outside the worker (Android Keystore), or undefined (kept in dir).
export const friendsStart = (dir, name, busy = [], identity = undefined) => call('friendsStart', { dir, name, busy, ...(identity !== undefined ? { identity } : {}) })
export const friendsList = () => call('friendsList')
export const friendsInvite = (name) => call('friendsInvite', { name })
export const friendsAccept = (code, name) => call('friendsAccept', { code, name })
export const friendsRemove = (publicKey) => call('friendsRemove', { publicKey })
export const friendsRename = (publicKey, name) => call('friendsRename', { publicKey, name })
export const friendsRespondContact = (requestId, value, none = false) => call('friendsRespondContact', { requestId, value, none })
export const friendsAsk = (friend, intent, payload, ms) => call('friendsAsk', { friend, intent, payload, ms })
export const friendsWake = () => call('friendsWake')
export const friendsSuspend = () => call('friendsSuspend')
export const friendsResume = () => call('friendsResume')
// The wallet (test network): the recovery phrase comes from the vault for this one call only.
export const walletCreate = (net = 'sepolia') => call('walletCreate', { net })
export const walletAddress = (seed, net = 'sepolia') => call('walletAddress', { seed, net })
export const walletSendToken = (seed, token, to, amount, maxFee, net = 'sepolia') => call('walletSendToken', { seed, token, to, amount: String(amount), maxFee: String(maxFee), net })
