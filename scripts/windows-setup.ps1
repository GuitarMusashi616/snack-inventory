# One-time Windows setup, so phones on the home Wi-Fi can reach the app inside WSL.
# Run it with "npm run host -- setup", and undo it with "npm run host -- setup --remove".
#
# It adds two things, and running it again just puts them back as they should be:
#   1. A port proxy: connections to this PC on 4747 go to 127.0.0.1:4748, which Windows shares with WSL.
#   2. A firewall rule: lets in TCP 4747, on Private networks only, from the local network only.
param([int]$ListenPort = 4747, [int]$WslPort = 4748, [switch]$Remove)

$ErrorActionPreference = 'Stop'
$ruleName = "SnackInventory-$ListenPort"
$target = "127.0.0.1/$WslPort"
$key = 'HKLM:\SYSTEM\CurrentControlSet\Services\PortProxy\v4tov4\tcp'

function Get-ProxyTarget {
  (Get-ItemProperty -Path $key -ErrorAction SilentlyContinue)."0.0.0.0/$ListenPort"
}
function Remove-Proxy {
  netsh interface portproxy delete v4tov4 listenaddress=0.0.0.0 listenport=$ListenPort | Out-Null
  if (Get-ProxyTarget) { throw "Couldn't remove the port proxy." }
}

try {
  $me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
  if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host 'This needs admin rights. Run it with: npm run host -- setup'
    exit 5
  }

  $current = Get-ProxyTarget
  $rule = Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue
  # The firewall rule has our name on it, so it also marks the port proxy as ours.
  $ours = $rule -or $current -eq $target

  if ($Remove) {
    if ($current -and $ours) { Remove-Proxy }
    if ($rule) { Remove-NetFirewallRule -Name $ruleName }
    Write-Host 'Removed. Phones can no longer reach Snack inventory.'
    exit 0
  }

  if ($current -and -not $ours) {
    throw "Port $ListenPort is already forwarded to $current by something else, so nothing was changed."
  }
  if (-not $current -and (Get-NetTCPConnection -State Listen -LocalPort $ListenPort -ErrorAction SilentlyContinue)) {
    throw "Port $ListenPort is being used by another Windows program, so nothing was changed."
  }
  # This Windows service does the forwarding. It normally runs all the time.
  if ((Get-Service iphlpsvc).Status -ne 'Running') { Start-Service iphlpsvc }

  if ($rule) { Remove-NetFirewallRule -Name $ruleName }
  New-NetFirewallRule -Name $ruleName -DisplayName "Snack inventory (TCP $ListenPort)" `
    -Description 'Lets phones on the home network open Snack inventory. Undo with: npm run host -- setup --remove' `
    -Direction Inbound -Action Allow -Protocol TCP -LocalPort $ListenPort `
    -Profile Private -RemoteAddress LocalSubnet | Out-Null
  try {
    netsh interface portproxy add v4tov4 listenaddress=0.0.0.0 listenport=$ListenPort connectaddress=127.0.0.1 connectport=$WslPort | Out-Null
    if ((Get-ProxyTarget) -ne $target) { throw "Couldn't add the port proxy." }
  } catch {
    if (-not $current) { Remove-NetFirewallRule -Name $ruleName }
    throw
  }
  Write-Host 'Done. Phones on the home Wi-Fi can now reach Snack inventory.'
  exit 0
} catch {
  Write-Host "Setup didn't work: $($_.Exception.Message)" -ForegroundColor Red
  Read-Host 'Press Enter to close' | Out-Null
  exit 1
}
