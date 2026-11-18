import tls from 'bare-tls'
console.log('connecting')
const s = tls.connect({ host: 'imap.gmail.com', port: 993, servername: 'imap.gmail.com' }, () => console.log('secure'))
s.on('data', (d) => { console.log('data', String(d).slice(0, 60)); s.destroy() })
s.on('error', (e) => console.log('error', e.message))
s.on('close', () => console.log('close'))
setTimeout(() => console.log('timer 8s'), 8000)
