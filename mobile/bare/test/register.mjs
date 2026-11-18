import plugin from 'jarvis-bare/plugin'
import { registerPlugins } from '@qvac/inference/plugins'
try { registerPlugins([plugin]); console.log('registered OK') } catch (e) { console.log('REGISTER ERROR', e?.message || e) }
