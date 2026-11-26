// What jarvis.log may hold. By default: events, tool names, timings, counts and errors. Never what
// the user said, replies, names, numbers, places, message bodies or wallet data.
// The debug switch lets content in for 24 hours: a launch with --debug-log=on. On Android that launch
// needs the one-time probe token; on iOS launch arguments only come from a paired Mac running a
// development build (Xcode or devicectl), there is no token check.
// --debug-log=off, or the 24 hours running out, turns it off and deletes the log on disk.
// Same rule as the Mac (server.js) and iOS: a hidden value is written as "(N chars)".
import { getState, setState, clearLog } from 'jarvis-native'

const KEY = 'log.content.until'
const DAY = 24 * 36e5
let until = 0

// Called once at launch with the value of --debug-log (or undefined).
export function debugLogSwitch (value) {
  until = Number(getState(KEY, 0)) || 0
  if (value === 'on') { until = Date.now() + DAY; setState(KEY, until); return }
  if (value === 'off' || (until && until <= Date.now())) { until = 0; setState(KEY, 0); clearLog() }
}
export const contentOn = () => until > Date.now()
// The value itself while the switch is on, else only its length.
export const hide = (text) => contentOn() ? text : `(${String(text ?? '').length} chars)`
