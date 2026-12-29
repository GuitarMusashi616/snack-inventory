// Runs the web server in the background: start (default), stop, status.
// Also `setup` and `setup --remove`, the one-time Windows change that lets phones in.
//
// Environment, mostly for tests:
//   PORT             the server's port (default 4748)
//   SNACKS_RUN_DIR   where the pid file and log go (default data/run)
//   SNACKS_SERVER    the server file to run (default src/server.js)
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
  closeSync, mkdirSync, openSync, readFileSync, rmSync, rmdirSync, statSync, writeFileSync,
} from 'node:fs'
import net from 'node:net'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import QRCode from 'qrcode'
import { WINDOWS_PORT, isWslNat, lanAddress, runWindowsSetup, windowsState } from './network.js'

const ROOT = resolve(import.meta.dirname, '..')
const SERVER = resolve(ROOT, process.env.SNACKS_SERVER || 'src/server.js')
const RUN_DIR = resolve(ROOT, process.env.SNACKS_RUN_DIR || 'data/run')
const PID_FILE = join(RUN_DIR, 'server.json')
const LOG_FILE = join(RUN_DIR, 'server.log')
const LOCK = join(RUN_DIR, 'starting')
const PORT = Number(process.env.PORT || 4748)
const START_TIMEOUT = 15_000
const SETUP = 'npm run host -- setup'

/** A problem to show the user as is, without a stack trace. */
class Problem extends Error {}

// --- Which process is ours ---

/** The command line and start time of a process, or null if it's gone. */
function describeProcess(pid) {
  try {
    if (process.platform === 'linux') {
      const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ')
      // Field 22 is the start time. The name in field 2 can contain spaces, so count from after it.
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      if (fields[0] === 'Z') return null
      return { command, started: fields[19] }
    }
    const ps = (field) => execFileSync('ps', ['-ww', '-o', `${field}=`, '-p', String(pid)], { encoding: 'utf8' }).trim()
    return { command: ps('command'), started: ps('lstart') }
  } catch {
    return null
  }
}

/**
 * The server recorded in the pid file, or null. After a crash or restart the same pid can belong
 * to some other program, so the command and start time must both match what was recorded.
 */
function ourServer() {
  let saved
  try {
    saved = JSON.parse(readFileSync(PID_FILE, 'utf8'))
  } catch {
    return null
  }
  if (!Number.isInteger(saved?.pid) || saved.pid <= 1) return null
  const now = describeProcess(saved.pid)
  if (!now || now.command !== saved.command || now.started !== saved.started) return null
  return saved
}

const forget = () => rmSync(PID_FILE, { force: true })

async function healthy(port) {
  try {
    const reply = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) })
    return (await reply.json()).app === 'snack-inventory'
  } catch {
    return false
  }
}

function portIsFree(port) {
  return new Promise((done, fail) => {
    const probe = net.createServer()
    probe.once('error', (error) => {
      if (error.code === 'EADDRINUSE') done(false)
      else fail(new Problem(`Port ${port} can't be used: ${error.message}`))
    })
    probe.listen(port, '0.0.0.0', () => probe.close(() => done(true)))
  })
}

async function waitUntilGone(server, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    if (describeProcess(server.pid)?.started !== server.started) return true
  }
  return false
}

async function end(server) {
  const signal = (name) => {
    try {
      process.kill(server.pid, name)
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
    }
  }
  signal('SIGTERM')
  if (await waitUntilGone(server, 5000)) return
  signal('SIGKILL') // An open phone page can hold the server up. SQLite is safe to stop this way.
  if (!await waitUntilGone(server, 2000)) throw new Problem(`The app (process ${server.pid}) won't stop.`)
}

// --- Commands ---

async function start() {
  const running = ourServer()
  if (running && await healthy(running.port)) {
    console.log('Snack inventory is already running.')
    return showAddresses(running.port)
  }

  mkdirSync(RUN_DIR, { recursive: true })
  takeLock()
  let port
  try {
    port = await launch()
  } finally {
    rmdirSync(LOCK)
  }
  await showAddresses(port)
}

/** Stops two starts at the same moment from both launching a server. */
function takeLock() {
  try {
    if (Date.now() - statSync(LOCK).mtimeMs > START_TIMEOUT * 2) rmdirSync(LOCK) // Left by an interrupted start.
  } catch { /* No lock. */ }
  try {
    mkdirSync(LOCK)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    throw new Problem('Snack inventory is already starting. Try npm run status in a moment.')
  }
}

/**
 * The command that runs the server. systemd ends everything a Claude Code session or terminal
 * started when that session closes, detached or not, so where possible the server gets its own scope.
 */
function serverCommand() {
  const command = [process.execPath, SERVER]
  if (process.platform !== 'linux') return command
  const scope = ['systemd-run', '--user', '--scope', '--quiet', '--collect']
  const works = spawnSync(scope[0], [...scope.slice(1), 'true'], { stdio: 'ignore', timeout: 5000 }).status === 0
  return works ? [...scope, ...command] : command
}

async function launch() {
  const running = ourServer()
  if (running) {
    if (await healthy(running.port)) {
      console.log('Snack inventory is already running.')
      return running.port
    }
    throw new Problem(`Snack inventory is running but not answering. Run npm run stop, then try again.\nLog: ${LOG_FILE}`)
  }
  forget()

  if (await healthy(PORT)) {
    console.log('Snack inventory is already running, started some other way (perhaps npm start).')
    return PORT
  }
  if (!await portIsFree(PORT)) {
    throw new Problem(`Port ${PORT} is being used by another program, so Snack inventory can't start.\n`
      + `To see which one: ss -ltnp 'sport = :${PORT}'`)
  }

  const [file, ...args] = serverCommand()
  const log = openSync(LOG_FILE, 'w')
  const child = spawn(file, args, {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    detached: true, // Its own session, so closing the terminal doesn't stop it.
    stdio: ['ignore', log, log],
  })
  closeSync(log)
  let exited = false
  child.once('exit', () => { exited = true })
  child.once('error', () => { exited = true })
  child.unref()

  // systemd-run turns into the server, keeping its pid, so wait for that before recording the command.
  let server = null
  const record = () => {
    const details = child.pid && describeProcess(child.pid)
    if (!details?.command.startsWith(process.execPath)) return
    server = { pid: child.pid, port: PORT, ...details }
    writeFileSync(PID_FILE, JSON.stringify(server))
  }

  for (const end = Date.now() + START_TIMEOUT; !exited && Date.now() < end; await sleep(100)) {
    if (!server) record()
    if (server && await healthy(PORT) && !exited) {
      console.log('Snack inventory is running.')
      return PORT
    }
  }
  if (!exited && child.pid) await end(server ?? { pid: child.pid, ...describeProcess(child.pid) })
  forget()
  const tail = readFileSync(LOG_FILE, 'utf8').trim().split('\n').slice(-15).join('\n')
  throw new Problem(`Snack inventory ${exited ? 'stopped while starting' : "didn't answer in time"}.\n${tail}\nLog: ${LOG_FILE}`)
}

async function stop() {
  const server = ourServer()
  if (!server) {
    forget()
    if (await healthy(PORT)) {
      throw new Problem(`Snack inventory is running on port ${PORT}, but npm run host didn't start it.\n`
        + 'Stop it where it was started (Ctrl+C).')
    }
    console.log("Snack inventory isn't running.")
    return
  }
  await end(server)
  forget()
  console.log('Snack inventory has stopped.')
}

async function status() {
  const server = ourServer()
  const port = server?.port ?? PORT
  if (await healthy(port)) {
    console.log(server ? 'Snack inventory is running.' : 'Snack inventory is running, started some other way (perhaps npm start).')
    return showAddresses(port)
  }
  if (server) console.log(`Snack inventory is running but not answering. Run npm run stop, then npm run host.\nLog: ${LOG_FILE}`)
  else console.log("Snack inventory isn't running. Start it with npm run host.")
}

async function setup(options) {
  const remove = options.includes('--remove')
  const unknown = options.find((option) => option !== '--remove')
  if (unknown) throw new Problem(`"${unknown}" isn't an option. Use ${SETUP}, or ${SETUP} --remove.`)
  if (!await isWslNat()) {
    console.log('No setup needed: this computer can take connections from phones directly.')
    return
  }

  console.log('Windows will ask for permission. Choose Yes to continue.')
  const result = await runWindowsSetup(PORT, { remove })
  if (result === 'cancelled') throw new Problem('Cancelled. Nothing was changed.')
  const windows = await windowsState(PORT)
  const done = remove ? !windows.proxy && !windows.firewall : windows.proxy && windows.firewall
  if (result !== 0 || !done) {
    throw new Problem(`${remove ? 'Removing the setup' : 'The setup'} didn't finish (code ${result}).`)
  }

  if (remove) {
    console.log('Removed. Phones can no longer connect.')
    return
  }
  console.log('Setup is done. You only need to do this once.')
  await status()
}

// --- Addresses ---

async function showAddresses(port) {
  console.log(`\nOn this computer: http://localhost:${port}`)

  if (!await isWslNat()) {
    const ip = await lanAddress()
    if (ip) await showPhoneAddress(`http://${ip}:${port}`)
    else console.log("Phones can't connect: this computer isn't on a network.")
    return
  }

  let windows
  try {
    windows = await windowsState(port, { probe: true })
  } catch (error) {
    console.log(`Couldn't ask Windows for the phone address: ${error.message.split('\n')[0]}\nTry npm run status in a moment.`)
    return
  }
  if (!windows.proxy || !windows.firewall) {
    console.log("\nPhones can't connect yet. Windows needs a one-time setup, which asks for admin approval:\n"
      + `\n  ${port === 4748 ? '' : `PORT=${port} `}${SETUP}\n`)
    return
  }
  if (!windows.ip) {
    console.log("Phones can't connect: Windows isn't on a network.")
    return
  }
  await showPhoneAddress(`http://${windows.ip}:${WINDOWS_PORT}`)
  if (windows.network === 'Public') {
    console.log("Phones can't connect yet: Windows treats this Wi-Fi as public.\n"
      + 'In Windows, open Settings > Network & internet > Wi-Fi > your network, and choose Private.')
  }
  if (windows.reachable === false) {
    console.log("Windows isn't passing connections through to the app, so phones may not connect.\n"
      + `Try npm run status in a moment. If it stays this way, run ${SETUP} again.`)
  }
}

async function showPhoneAddress(url) {
  console.log(`On phones on the home Wi-Fi: ${url}\n`)
  console.log(await QRCode.toString(url, { type: 'utf8' }))
}

// --- Run ---

const commands = { start, stop, status, setup }
const [name = 'start', ...rest] = process.argv.slice(2)

try {
  if (!Object.hasOwn(commands, name)) {
    throw new Problem(`"${name}" isn't a command. Use one of: ${Object.keys(commands).join(', ')}.`)
  }
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Problem(`PORT must be a number from 1 to 65535.`)
  await commands[name](rest)
} catch (error) {
  console.error(error instanceof Problem ? error.message : error)
  process.exitCode = 1
}
