// The engine and gateway accept loopback connections only. Forward raw TCP
// inside Docker so HTTP, WebSocket, Host, Origin and cookies reach them intact.
import { createServer, connect } from 'node:net'
import { networkInterfaces } from 'node:os'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const gateway = process.argv[1].endsWith('/apps/friends/src/main.ts')
const port = gateway ? 18800 : 18792
// Local login validates the *actual* listener port against Host and Origin.
// Match the published host port, even when it differs from the Docker port.
const internal = gateway ? 18801 : Number(process.env.XIAOLING_PORT || port)
if (!Number.isInteger(internal) || internal < 1 || internal > 65535) throw Error('Invalid XIAOLING_PORT')
if (gateway) process.env.FRIENDS_PORT = String(internal)
else process.argv.push('--port', String(internal))

// Generate a private first-run login for each service. Never print it in logs.
if (process.env.WEB_ACCESS_PASSCODE === undefined && process.env.WEB_ACCESS_PASSCODE_HASH === undefined) {
  const path = gateway ? '/data/friends/login.key' : '/data/xiaoling/login.key'
  try {
    writeFileSync(path, randomBytes(24).toString('base64url') + '\n', { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  process.env.WEB_ACCESS_PASSCODE = readFileSync(path, 'utf8').trim()
  console.info('Local access passcode stored in %s', path)
}
// When the ports coincide, the engine owns 127.0.0.1. Bind the forwarder
// to each remaining IPv4 interface, covering the same addresses as 0.0.0.0.
const listenOn = internal !== port ? ['0.0.0.0'] : Object.values(networkInterfaces())
  .flat().filter(nic => nic.family === 'IPv4' && !nic.internal).map(nic => nic.address)
if (!listenOn.length) throw Error('Missing container network interface')
for (const host of listenOn) {
  createServer(client => {
    const upstream = connect(internal, '127.0.0.1')
    client.on('error', () => client.destroy()).on('close', () => upstream.destroy())
    upstream.on('error', () => upstream.destroy()).on('close', () => client.destroy())
    client.pipe(upstream).pipe(client)
  }).listen(port, host).unref()
}
