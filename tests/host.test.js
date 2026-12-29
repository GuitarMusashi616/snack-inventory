// Runs scripts/host.js for real against a tiny stand-in server, in a temp folder.
// Windows is always faked here, so these tests never look at or change its settings.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { release, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

const HOST = resolve(import.meta.dirname, '../scripts/host.js')
const inWsl = process.platform === 'linux' && /microsoft/i.test(release())
const STAND_IN = `
import http from 'node:http'
http.createServer((req, res) => {
  res.end(req.url === '/api/health' ? '{"ok":true,"app":"snack-inventory"}' : '{}')
}).listen(process.env.PORT, '0.0.0.0')
`
const READY = { ip: '192.168.7.20', network: 'Private', proxy: true, firewall: true, reachable: true }

let dir, port, pidFile

function executable(path, body) {
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}

/** What the pretend Windows reports. */
const windowsSays = (state) => writeFileSync(join(dir, 'windows.json'), JSON.stringify(state))
const networkMode = (mode) => executable(join(dir, 'bin/wslinfo'), `echo ${mode}`)
const env = (extra) => ({
  ...process.env,
  PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
  PORT: String(port),
  SNACKS_SERVER: join(dir, 'server.mjs'),
  SNACKS_RUN_DIR: join(dir, 'run'),
  SNACKS_POWERSHELL: join(dir, 'powershell'),
  ...extra,
})

function host(args = [], extra = {}) {
  const result = spawnSync(process.execPath, [HOST, ...args], { encoding: 'utf8', env: env(extra), timeout: 40_000 })
  return { code: result.status, out: result.stdout + result.stderr }
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const saved = () => JSON.parse(readFileSync(pidFile, 'utf8'))

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'snacks-host-'))
  pidFile = join(dir, 'run/server.json')
  mkdirSync(join(dir, 'bin'))
  writeFileSync(join(dir, 'server.mjs'), STAND_IN)
  executable(join(dir, 'powershell'), `cat '${join(dir, 'windows.json')}'`)
  windowsSays(READY)
  networkMode('nat')
  const probe = net.createServer().listen(0)
  await new Promise((done) => probe.once('listening', done))
  port = probe.address().port
  await new Promise((done) => probe.close(done))
})

afterEach(() => {
  host(['stop'])
  rmSync(dir, { recursive: true, force: true })
})

test('start runs in the background, a second start reports it, and stop ends it', async () => {
  const first = host()
  assert.equal(first.code, 0, first.out)
  assert.match(first.out, /is running/)
  const { pid } = saved()
  const reply = await fetch(`http://127.0.0.1:${port}/api/health`)
  assert.equal((await reply.json()).app, 'snack-inventory')
  if (process.platform === 'linux') {
    const session = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[3]
    assert.equal(Number(session), pid, 'has its own session, so closing the terminal leaves it running')
    const scoped = spawnSync('systemd-run', ['--user', '--scope', '--quiet', '--collect', 'true']).status === 0
    if (scoped) {
      const group = (id) => readFileSync(`/proc/${id}/cgroup`, 'utf8')
      assert.notEqual(group(pid), group('self'), 'has its own systemd scope, so closing the session leaves it running')
    }
  }

  const second = host(['start'])
  assert.equal(second.code, 0)
  assert.match(second.out, /already running/)
  assert.equal(saved().pid, pid)
  assert.match(host(['status']).out, /is running/)

  assert.match(host(['stop']).out, /has stopped/)
  assert.equal(alive(pid), false)
  assert.equal(existsSync(pidFile), false)
  assert.match(host(['status']).out, /isn't running/)
  assert.match(host(['stop']).out, /isn't running/)
})

test('two starts at the same moment leave one server that stop can end', async () => {
  const both = [1, 2].map(() => new Promise((done) => {
    spawn(process.execPath, [HOST], { env: env(), stdio: 'ignore' }).once('exit', done)
  }))
  await Promise.all(both)
  assert.match(host(['stop']).out, /has stopped/)
  await assert.rejects(fetch(`http://127.0.0.1:${port}/api/health`))
})

test('stop never kills a process it cannot prove is the app', async () => {
  host()
  const real = saved()
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  // Another process running the very same command: only its start time gives it away.
  const twin = spawn(process.execPath, [join(dir, 'server.mjs')], { stdio: 'ignore', env: { ...process.env, PORT: '0' } })
  try {
    for (const pid of [other.pid, twin.pid]) {
      writeFileSync(pidFile, JSON.stringify({ ...real, pid, started: pid === twin.pid ? '1' : real.started }))
      host(['stop'])
      assert.ok(alive(pid))
    }
    writeFileSync(pidFile, 'not json')
    assert.match(host(['stop']).out, /didn't start it/)
    assert.ok(alive(real.pid))
  } finally {
    other.kill()
    twin.kill()
    writeFileSync(pidFile, JSON.stringify(real))
  }
})

test('says so when another program has the port', async () => {
  const other = http.createServer((req, res) => res.end('hello')).listen(port, '0.0.0.0')
  await new Promise((done) => other.once('listening', done))
  try {
    // Not spawnSync: this process has to answer the health check.
    const child = spawn(process.execPath, [HOST], { env: env() })
    let out = ''
    child.stderr.on('data', (chunk) => { out += chunk })
    const code = await new Promise((done) => child.once('close', done))
    assert.equal(code, 1)
    assert.match(out, new RegExp(`Port ${port} is being used by another program`))
    assert.equal(existsSync(pidFile), false)
  } finally {
    other.closeAllConnections()
    await new Promise((done) => other.close(done))
  }
})

test('a server that crashes on start is reported with its error', () => {
  writeFileSync(join(dir, 'server.mjs'), 'throw new Error("no fridge")')
  const { code, out } = host()
  assert.equal(code, 1)
  assert.match(out, /stopped while starting/)
  assert.match(out, /no fridge/)
  assert.equal(existsSync(pidFile), false)
})

test('WSL: shows the Windows address and QR code once set up', { skip: !inWsl }, () => {
  const { out } = host()
  assert.match(out, /http:\/\/192\.168\.7\.20:4747/)
  assert.match(out, /[█▀▄]{5}/)
  assert.doesNotMatch(out, /can't connect|may not connect/)

  windowsSays({ ...READY, network: 'Public' })
  assert.match(host(['status']).out, /choose Private/)
  windowsSays({ ...READY, reachable: false })
  assert.match(host(['status']).out, /isn't passing connections through/)
})

test('WSL: still starts before setup, and gives the command', { skip: !inWsl }, () => {
  windowsSays({ ...READY, proxy: false, firewall: false, reachable: null })
  const { code, out } = host()
  assert.equal(code, 0)
  assert.match(out, /Phones can't connect yet/)
  assert.match(out, /npm run host -- setup/)
  assert.doesNotMatch(out, /192\.168|█/)

  executable(join(dir, 'powershell'), 'exit 1')
  const broken = host(['status'])
  assert.equal(broken.code, 0)
  assert.match(broken.out, /Couldn't ask Windows/)
})

test('WSL: setup reports what really happened', { skip: !inWsl }, () => {
  // The first PowerShell call is the admin one and answers with its result. Later ones report the state.
  const answer = (result, state) => {
    windowsSays(state)
    rmSync(join(dir, 'asked'), { force: true })
    executable(join(dir, 'powershell'),
      `if [ -e '${dir}/asked' ]; then cat '${dir}/windows.json'; else touch '${dir}/asked'; echo ${result}; fi`)
  }
  const off = { ...READY, proxy: false, firewall: false, reachable: null }

  answer(0, READY)
  assert.match(host(['setup']).out, /Setup is done/)
  answer(0, off)
  assert.match(host(['setup', '--remove']).out, /Removed/)
  answer('cancelled', off)
  assert.match(host(['setup']).out, /Cancelled. Nothing was changed/)
  for (const [args, result, state] of [[[], 1, off], [[], 0, off], [['--remove'], 0, READY]]) {
    answer(result, state)
    const { code, out } = host(['setup', ...args])
    assert.equal(code, 1)
    assert.match(out, /didn't finish/)
  }
  assert.match(host(['setup', '--undo']).out, /isn't an option/)
})

test('outside WSL NAT, uses this machine and never calls Windows', () => {
  networkMode('mirrored')
  executable(join(dir, 'powershell'), `touch '${join(dir, 'called')}'`)
  const { code, out } = host()
  assert.equal(code, 0)
  assert.doesNotMatch(out, /:4747|setup/)
  assert.match(out, new RegExp(`http://[\\d.]+:${port}|isn't on a network`))
  assert.match(host(['setup']).out, /No setup needed/)
  assert.equal(existsSync(join(dir, 'called')), false)
})
