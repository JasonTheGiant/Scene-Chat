import { spawn } from 'node:child_process'

/**
 * API keys at rest. On Windows they are encrypted with DPAPI for the current Windows user
 * (via PowerShell's ProtectedData), so the key file is useless to other accounts or machines.
 * Plaintext only travels over stdin/stdout pipes, never the command line.
 */

const isWindows = process.platform === 'win32'

function powershell(script: string, input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true })
    let out = ''
    let err = ''
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (err += d))
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`DPAPI: ${err.trim().slice(0, 200)}`))))
    p.stdin.end(input)
  })
}

const PROTECT = `Add-Type -AssemblyName System.Security
$b = [Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd())
[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b, $null, 'CurrentUser'))`

const UNPROTECT = `Add-Type -AssemblyName System.Security
$b = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
[Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b, $null, 'CurrentUser')))`

export const encryptionAvailable = isWindows

export async function protect(plain: string): Promise<string> {
  if (!isWindows) return 'raw:' + plain
  return 'dpapi:' + (await powershell(PROTECT, plain))
}

/** Returns '' for values it cannot read (e.g. keys encrypted by the old Electron build). */
export async function unprotect(stored: string): Promise<string> {
  if (stored.startsWith('raw:')) return stored.slice(4)
  if (stored.startsWith('dpapi:') && isWindows) {
    try {
      return await powershell(UNPROTECT, stored.slice(6))
    } catch {
      return ''
    }
  }
  return ''
}
