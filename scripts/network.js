// Works out which address phones should use, and whether they can reach it.
import { execFile } from 'node:child_process'
import dgram from 'node:dgram'
import { existsSync, readFileSync } from 'node:fs'
import { networkInterfaces, release } from 'node:os'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)

export const WINDOWS_PORT = 4747
const POWERSHELL = process.env.SNACKS_POWERSHELL
  || '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'

/** True when this is WSL behind its own private network, so phones need Windows to pass them through. */
export async function isWslNat() {
  if (process.platform !== 'linux' || !/microsoft/i.test(release())) return false
  try {
    const { stdout } = await run('wslinfo', ['--networking-mode'], { timeout: 5000 })
    return stdout.trim() === 'nat'
  } catch {
    return true // Older WSL has no wslinfo, and NAT was the default there.
  }
}

/** Runs PowerShell without admin rights. `script` is PowerShell source. */
export async function powershell(script, { timeout = 30_000 } = {}) {
  const source = `$ProgressPreference = 'SilentlyContinue'\n${script}`
  const { stdout } = await run(POWERSHELL, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64'),
  ], { timeout, cwd: existsSync('/mnt/c/Windows') ? '/mnt/c/Windows' : '/' })
  return stdout.trim()
}

/**
 * What Windows looks like right now (read-only, no admin rights).
 * `ip` is null when Windows isn't on a network. `reachable` is only checked when `probe` is set.
 */
export async function windowsState(wslPort, { probe = false } = {}) {
  const script = readFileSync(new URL('./windows-status.ps1', import.meta.url), 'utf8')
  const out = await powershell(
    `& {\n${script}\n} -ListenPort ${WINDOWS_PORT} -WslPort ${wslPort} -Probe $${probe}`)
  return JSON.parse(out)
}

/**
 * Opens windows-setup.ps1 as admin, which makes Windows ask the user for permission.
 * Returns its exit code, or 'cancelled' if they said no. `verb` is only changed to try it without admin.
 */
export async function runWindowsSetup(wslPort, { remove = false, verb = 'runas' } = {}) {
  const file = new URL('./windows-setup.ps1', import.meta.url)
  const { stdout } = await run('wslpath', ['-w', fileURLToPath(file)])
  const args = `-NoProfile -ExecutionPolicy Bypass -File "${stdout.trim()}"`
    + ` -ListenPort ${WINDOWS_PORT} -WslPort ${wslPort}${remove ? ' -Remove' : ''}`
  const quote = (text) => `'${text.replaceAll("'", "''")}'`
  const out = await powershell(`
$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = "$PSHOME\\powershell.exe"
$start.Arguments = ${quote(args)}
$start.WorkingDirectory = $env:SystemRoot
$start.UseShellExecute = $true
$start.Verb = ${quote(verb)}
try {
  $process = [Diagnostics.Process]::Start($start)
  $process.WaitForExit()
  $process.ExitCode
} catch {
  if ($_.Exception.InnerException.NativeErrorCode -eq 1223) { 'cancelled' } else { throw }
}`, { timeout: 0 })
  return out === 'cancelled' ? out : Number(out)
}

/** This machine's own address on the home network, or null when it isn't on one. */
export async function lanAddress() {
  const socket = dgram.createSocket('udp4')
  try {
    // Connecting a UDP socket sends nothing. It only asks the system which address it would use.
    return await new Promise((resolve, reject) => {
      socket.once('error', reject)
      socket.connect(9, '192.0.2.1', () => resolve(socket.address().address))
    })
  } catch {
    const all = Object.entries(networkInterfaces())
      .filter(([name]) => !/^(docker|br-|veth|virbr)/.test(name))
      .flatMap(([, addresses]) => addresses)
    return all.find((a) => a.family === 'IPv4' && !a.internal)?.address ?? null
  } finally {
    socket.close()
  }
}
