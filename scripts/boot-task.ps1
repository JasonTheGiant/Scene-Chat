<#
Scene Chat as a Windows boot task: Scene Chat (in live mode) starts when the PC starts, before anyone
signs in, so it can be reached from a phone while the PC waits at the sign-in screen. With Settings →
Connections → "How Scene Chat starts it" set to "In the background", it starts ComfyUI with no window too.

  powershell -ExecutionPolicy Bypass -File scripts\boot-task.ps1             set the task up (or again)
  powershell -ExecutionPolicy Bypass -File scripts\boot-task.ps1 -Status     what it is doing
  powershell -ExecutionPolicy Bypass -File scripts\boot-task.ps1 -Restart    start Scene Chat again
  powershell -ExecutionPolicy Bypass -File scripts\boot-task.ps1 -Remove     back to starting at sign-in

Setting it up and removing it ask for administrator rights (a Windows prompt). Setting it up also asks
for your Windows password once, in Windows' own dialog: a task that starts before anyone signs in runs
as you only with it, and Scene Chat needs that to read its saved keys and its certificate (they are
encrypted for your Windows account). The password goes to Windows' Task Scheduler, which keeps it;
Scene Chat never sees it. When you change your Windows password, run the setup again.

The task runs with no window. What Scene Chat prints goes to live-console.log in the repo folder (the
start before is kept as live-console.old.log), ComfyUI's output to comfyui-background.log in Scene
Chat's data folder. Double-clicking "Scene Chat (live).cmd" while it runs only opens the browser.
#>
# -Credential: the Windows account and password, when another setup script has asked for them already
param([switch]$Remove, [switch]$Status, [switch]$Restart, [string]$ForUser, [pscredential]$Credential)
$ErrorActionPreference = 'Stop'
$Name = 'Scene Chat'
$Repo = Split-Path -Parent $PSScriptRoot
$Launcher = Join-Path $Repo 'Scene Chat (live).cmd'
$Startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'Scene Chat.lnk'
$Data = if ($env:SCENECHAT_DATA) { $env:SCENECHAT_DATA } else { Join-Path $env:APPDATA 'Scene Chat' }
if (-not $ForUser) { $ForUser = "$env:USERDOMAIN\$env:USERNAME" }

function Test-Admin { ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) }
function Test-Listening([int]$Port) { [bool](Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) }
function Get-Task { Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue }

# Scene Chat's processes: the launcher started for the boot task or in a window, and everything under it,
# except ComfyUI when this app started it in the background (stopping Scene Chat does not stop ComfyUI)
function Get-SceneChatTree {
  $all = Get-CimInstance Win32_Process
  $roots = @($all | Where-Object { $_.Name -eq 'cmd.exe' -and $_.CommandLine -and $_.CommandLine.Contains('Scene Chat (live).cmd') })
  # and however else it was started: up from the server on port 5180 through node and cmd to the top
  $l = Get-NetTCPConnection -State Listen -LocalPort 5180 -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($l) {
    $p = $all | Where-Object { $_.ProcessId -eq $l.OwningProcess }
    while ($p) {
      $up = $all | Where-Object { $_.ProcessId -eq $p.ParentProcessId -and $_.Name -in 'node.exe', 'cmd.exe' }
      if (-not $up) { break }
      $p = $up
    }
    if ($p) { $roots += $p }
  }
  $keep = @()
  $rec = Join-Path $Data 'comfyui-background.json'
  if (Test-Path $rec) { try { $keep += (Get-Content $rec -Raw | ConvertFrom-Json).pid } catch {} }
  $out = @(); $queue = @($roots | ForEach-Object { $_.ProcessId })
  while ($queue.Count) {
    $id = $queue[0]; $queue = @($queue | Select-Object -Skip 1)
    if ($keep -contains $id -or $out -contains $id) { continue }
    $out += $id
    $queue += @($all | Where-Object { $_.ParentProcessId -eq $id } | ForEach-Object { $_.ProcessId })
  }
  $out
}
function Stop-SceneChat {
  $ids = Get-SceneChatTree
  foreach ($id in $ids) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
  for ($i = 0; $i -lt 20 -and (Test-Listening 5180); $i++) { Start-Sleep -Milliseconds 500 }
  "Stopped Scene Chat ($($ids.Count) processes)."
}
function Wait-SceneChat {
  Write-Host 'Waiting for Scene Chat to answer...' -NoNewline
  for ($i = 0; $i -lt 90; $i++) {
    if ((Test-Listening 5180) -and (Test-Listening 5443)) { Write-Host ' it does (ports 5180 and 5443).'; return $true }
    Start-Sleep 1; Write-Host '.' -NoNewline
  }
  Write-Host ' not after 90 s. See live-console.log in the repo folder.'
  $false
}
function Show-Status {
  $t = Get-Task
  if (-not $t) { 'No boot task. Scene Chat starts ' + $(if (Test-Path $Startup) { 'when you sign in (Startup shortcut).' } else { 'only when you start it.' }); return }
  $i = $t | Get-ScheduledTaskInfo
  "Boot task '$Name': $($t.State), runs as $($t.Principal.UserId)"
  "Last started $($i.LastRunTime), last result 0x{0:X}" -f $i.LastTaskResult
  "Scene Chat answers: $(Test-Listening 5180)    ComfyUI answers: $(Test-Listening 8188)"
}

if ($Status) { Show-Status; return }

if ($Restart) {
  if (-not (Get-Task)) { throw "There is no boot task '$Name'. Set it up first." }
  Stop-SceneChat
  Start-ScheduledTask -TaskName $Name
  [void](Wait-SceneChat)
  return
}

# setting up and removing need administrator rights: ask for them, and keep whose task it is
if (-not (Test-Admin)) {
  $argsOut = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-ForUser', "`"$ForUser`"")
  if ($Remove) { $argsOut += '-Remove' }
  Start-Process powershell.exe -Verb RunAs -ArgumentList $argsOut
  'A window with administrator rights was opened to go on.'
  return
}

try {
  if ($Remove) {
    if (Get-Task) {
      $running = Get-SceneChatTree
      Unregister-ScheduledTask -TaskName $Name -Confirm:$false
      "Removed the boot task. Scene Chat itself is still running ($($running.Count) processes) until the PC restarts or you stop it."
    } else { 'There was no boot task.' }
    # back to starting at sign-in, with no browser
    $sh = (New-Object -ComObject WScript.Shell).CreateShortcut($Startup)
    $sh.TargetPath = $Launcher; $sh.Arguments = '--boot'; $sh.WorkingDirectory = $Repo; $sh.WindowStyle = 7
    $sh.Description = 'Start Scene Chat at sign-in, no browser'; $sh.Save()
    'Scene Chat starts when you sign in again (Startup shortcut).'
    return
  }

  if (-not (Test-Path $Launcher)) { throw "Not found: $Launcher" }
  $cred = if ($Credential) { $Credential } else { Get-Credential -UserName $ForUser -Message "Your Windows password for $ForUser, so the task can start Scene Chat before you sign in. Windows' Task Scheduler keeps it; Scene Chat never sees it." }
  if (-not $cred) { 'Cancelled: nothing was changed.'; return }

  $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/d /c `"`"$Launcher`" --boot`"" -WorkingDirectory $Repo
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $trigger.Delay = 'PT30S' # the network (and Tailscale) first
  # no time limit (the default stops a task after 3 days), started again if it fails, at normal priority (a task's default is below normal)
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -StartWhenAvailable -Priority 4
  Register-ScheduledTask -TaskName $Name -Action $action -Trigger $trigger -Settings $settings -User $cred.UserName `
    -Password $cred.GetNetworkCredential().Password -RunLevel Limited -Force `
    -Description 'Starts Scene Chat when the PC starts, before anyone signs in (scripts\boot-task.ps1 in its folder).' | Out-Null
  "Boot task '$Name' set up: it runs as $($cred.UserName) from $Repo."

  # you may start, stop and restart it without administrator rights
  $sid = (New-Object Security.Principal.NTAccount($cred.UserName)).Translate([Security.Principal.SecurityIdentifier]).Value
  $svc = New-Object -ComObject Schedule.Service; $svc.Connect()
  $svc.GetFolder('\').GetTask($Name).SetSecurityDescriptor("D:(A;;FA;;;BA)(A;;FA;;;SY)(A;;FA;;;$sid)", 0)

  # the task replaces the Startup shortcut (both would start a copy)
  if (Test-Path $Startup) { Remove-Item $Startup -Force; 'Removed the Startup shortcut: the task starts Scene Chat from now on.' }

  # see it work now: Scene Chat moves from its window to the task
  $answer = Read-Host 'Stop the Scene Chat that runs now and start it from the boot task, to check it works? (y/n)'
  if ($answer -match '^y') {
    if (Test-Listening 5180) { Stop-SceneChat }
    Start-ScheduledTask -TaskName $Name
    if (Wait-SceneChat) { 'Done: Scene Chat runs from the boot task. Check it from your phone.' }
  } else { 'It starts from the task at the next restart.' }
} catch {
  Write-Host "Failed: $($_.Exception.Message)" -ForegroundColor Red
} finally {
  # a window of its own stays open to be read; called from another setup script, that one does
  if (-not $Credential -and $MyInvocation.InvocationName -ne '.') { Read-Host 'Press Enter to close' | Out-Null }
}
