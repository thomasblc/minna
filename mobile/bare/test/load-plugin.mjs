// Loads the worker plugin under Bare on the Mac, the way the phone's worker does, and pings.
import plugin from 'jarvis-bare/plugin'
console.log('plugin', plugin.modelType, Object.keys(plugin.handlers).join(','))
const r = await plugin.handlers.ping.handler({ host: 'imap.gmail.com' })
console.log('ping', JSON.stringify(r))
