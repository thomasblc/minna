// The TLS and TCP modules the mail client uses, set by the platform: Node's on the Mac
// (lib/mail/account.mjs), bare-tls and bare-net in the phone's Bare worker. No Node import here.
export const sockets = { tls: null, net: null }
export function useSockets (s) { Object.assign(sockets, s) }
