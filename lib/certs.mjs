// A phone browser only opens the camera and the microphone on an https page. The demo makes its
// own self-signed certificate for this computer's network addresses, once, with openssl. The
// phone warns that the certificate is not trusted; accept it once and the page works.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** This computer's IPv4 addresses, home and office networks (192.168, 10, 172.16) first: a VPN's
 * 100.64/10 address is no use to a phone on the same Wi-Fi. */
export function lanAddresses () {
  const home = (ip) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
  return Object.values(os.networkInterfaces()).flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address)
    .sort((x, y) => Number(home(y)) - Number(home(x)))
}

export function ensureCert (dir, addresses) {
  const key = path.join(dir, 'key.pem')
  const cert = path.join(dir, 'cert.pem')
  const stamp = path.join(dir, 'addresses.txt')
  const want = ['127.0.0.1', ...addresses].sort().join(',')
  let have = ''
  try { have = fs.readFileSync(stamp, 'utf8') } catch {}
  if (!fs.existsSync(key) || !fs.existsSync(cert) || have !== want) {
    fs.mkdirSync(dir, { recursive: true })
    const san = ['DNS:localhost', ...want.split(',').map((a) => `IP:${a}`)].join(',')
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '825',
      '-keyout', key, '-out', cert, '-subj', '/CN=QVAC Jarvis (local)', '-addext', `subjectAltName=${san}`], { stdio: 'ignore' })
    fs.writeFileSync(stamp, want)
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) }
}
