import { execFile } from 'child_process'
import { join } from 'path'
import { promisify } from 'util'

// Windows spawns a successor which inherits both log pipes. The ChildProcess
// 'close' event follows the entire chain, but child.kill only knows its first PID.
export async function stopWindowsSuccessor(
  core: string,
  address: string,
  secret: string
): Promise<void> {
  if (!secret || !address) throw new Error('Missing Windows controller identity')
  const script = `
$ErrorActionPreference = 'Stop'
$match = @(Get-CimInstance Win32_Process -Filter "Name='mihomo.exe'" | Where-Object {
  $_.ExecutablePath -eq $env:LITE_CORE -and
  $_.CommandLine.Contains('-ext-ctl ' + $env:LITE_ADDRESS + ' ') -and
  $_.CommandLine.EndsWith('-secret ' + $env:LITE_TOKEN)
})
if ($match.Count -gt 1) { throw 'Ambiguous controller owner' }
foreach ($item in $match) {
  $process = Get-Process -Id $item.ProcessId -ErrorAction SilentlyContinue
  if ($null -ne $process) {
    $null = $process.Handle
    if ($process.Path -ne $env:LITE_CORE -or [Math]::Abs(($process.StartTime - $item.CreationDate).TotalMilliseconds) -gt 1) { throw 'Process changed' }
    $process.Kill()
    $null = $process.WaitForExit(1000)
  }
}
`
  await promisify(execFile)(
    join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    ),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      windowsHide: true,
      timeout: 2500,
      env: { ...process.env, LITE_CORE: core, LITE_ADDRESS: address, LITE_TOKEN: secret }
    }
  )
}
