# Reports, as JSON, whether Windows is set up to pass phones through to WSL.
# Read-only, and needs no admin rights. Run by scripts/network.js.
param([int]$ListenPort, [int]$WslPort, [bool]$Probe)

# The real network card that leads to the router, which skips VPN and WSL adapters.
$cards = @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object Status -eq 'Up')
$route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
  Where-Object { $cards.ifIndex -contains $_.ifIndex } |
  Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1
$ip = $null
$network = $null
if ($route) {
  $ip = Get-NetIPAddress -InterfaceIndex $route.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object AddressState -eq 'Preferred' | Select-Object -First 1 -ExpandProperty IPAddress
  $network = [string](Get-NetConnectionProfile -InterfaceIndex $route.ifIndex -ErrorAction SilentlyContinue |
    Select-Object -First 1).NetworkCategory
}

# The registry, because netsh prints its table in the Windows display language.
$key = 'HKLM:\SYSTEM\CurrentControlSet\Services\PortProxy\v4tov4\tcp'
$target = (Get-ItemProperty -Path $key -ErrorAction SilentlyContinue)."0.0.0.0/$ListenPort"
$rule = Get-NetFirewallRule -Name "SnackInventory-$ListenPort" -ErrorAction SilentlyContinue
$proxy = $target -eq "127.0.0.1/$WslPort"
$firewall = [bool]($rule -and [string]$rule.Enabled -eq 'True')

# WSL can take a moment to share a newly opened port with Windows, so try a few times.
$reachable = $null
if ($Probe -and $proxy -and $ip) {
  $reachable = $false
  foreach ($try in 1..5) {
    try {
      $reply = Invoke-RestMethod -UseBasicParsing -TimeoutSec 2 "http://${ip}:$ListenPort/api/health"
      if ($reply.app -eq 'snack-inventory') { $reachable = $true; break }
    } catch { }
    Start-Sleep -Milliseconds 500
  }
}

@{ ip = $ip; network = $network; proxy = $proxy; proxyTarget = $target; firewall = $firewall; reachable = $reachable } |
  ConvertTo-Json -Compress
