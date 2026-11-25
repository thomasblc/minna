// Jarvis's wallet uses HTTP JSON-RPC only; a WebSocket provider is never made in the Bare worker.
export class WebSocket {
  constructor () { throw new Error('WebSocket is not available in the Jarvis worker: use an HTTP RPC.') }
}
export default WebSocket
