# 虚拟机开机自启（精简版：只跑代理 + agy 桥）
# DSH 已不在虚拟机内常驻：仅当存在 C:\dsh\start-dsh.txt 时才启动，供手工调试用。
# 关键原则：出口 IP 校验不通过，绝不启动 agy 桥。
$ErrorActionPreference = 'Continue'
$LOG = 'C:\dsh\boot.log'
$EXPECT_FILE = 'C:\dsh\expect-ip.txt'
$FAIL_FILE = 'C:\dsh\GATE-FAILED.txt'
$DSH_FLAG = 'C:\dsh\start-dsh.txt'

function Log($m) {
  $line = (Get-Date).ToString('HH:mm:ss') + '  ' + $m
  try { Add-Content -Path $LOG -Value $line -Encoding UTF8 } catch {}
}

function Test-Egress($expected) {
  $urls = @('https://api.ipify.org', 'https://ipinfo.io/geo', 'https://ifconfig.me/ip')
  foreach ($u in $urls) {
    $ip = ''
    try {
      $ip = (Invoke-WebRequest -Uri $u -TimeoutSec 12 -UseBasicParsing).Content.Trim()
      $ip = ($ip -split '\s+')[0]
    } catch {
      continue
    }
    if ($ip -eq $expected) { return @{ Ok = $true; Ip = $ip; Detail = 'match' } }
    if ($ip -ne '') { return @{ Ok = $false; Ip = $ip; Detail = 'mismatch' } }
  }
  return @{ Ok = $false; Ip = ''; Detail = 'unreachable' }
}

function Start-Tun {
  $psi = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
  $cjk = 'C:\dsh\hf-src'
  $ascii = 'C:\hf'
  if (-not (Test-Path (Join-Path $ascii 'tun-google.ps1'))) {
    if (Test-Path $ascii) { $null = cmd /c ('rmdir "{0}"' -f $ascii) }
    $null = cmd /c ('mklink /J "{0}" "{1}"' -f $ascii, $cjk)
    Log 'junction created'
  }
  $tun = Join-Path $ascii 'tun-google.ps1'
  if (-not (Test-Path $tun)) { Log 'tun missing'; return $false }
  Log 'tun launching'
  try {
    $p = Start-Process -FilePath $psi -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',$tun) -WindowStyle Hidden -PassThru
    Log ('tun pid ' + $p.Id)
    return $true
  } catch {
    Log ('tun err: ' + $_.Exception.Message)
    return $false
  }
}

function Wait-Mihomo($maxSec) {
  for ($i = 0; $i -lt $maxSec; $i = $i + 2) {
    if (Get-Process mihomo -ErrorAction SilentlyContinue) { return $true }
    Start-Sleep -Seconds 2
  }
  if (Get-Process mihomo -ErrorAction SilentlyContinue) { return $true }
  return $false
}

function Start-AgyAgent {
  $node = 'C:\dsh\nodejs\node.exe'
  $agent = 'C:\dsh\agy-bridge\agent.js'
  if (-not (Test-Path $agent)) { Log 'agent missing'; return }
  $running = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*agent.js*' })
  if ($running.Count -gt 0) { Log ('agent already running x' + $running.Count); return }
  try {
    Start-Process -FilePath $node -ArgumentList $agent -WindowStyle Hidden
    Log 'agent spawned'
  } catch {
    Log ('agent spawn err: ' + $_.Exception.Message)
  }
}

Log '===== boot start ====='
Log ('session=' + (Get-Process -Id $PID).SessionId)

# ---------- 1. 等 HGFS ----------
for ($i = 0; $i -lt 60; $i++) {
  if (Test-Path '\\vmware-host\Shared Folders\hostE') { break }
  Start-Sleep -Seconds 2
}
Log ('hgfs=' + (Test-Path '\\vmware-host\Shared Folders\hostE'))

# ---------- 2. 腾出 D: ----------
$d = Get-CimInstance Win32_LogicalDisk -ErrorAction SilentlyContinue | Where-Object { $_.DeviceID -eq 'D:' }
if ($d -and $d.DriveType -eq 5) {
  try {
    $sh = New-Object -ComObject Shell.Application
    $sh.Namespace(17).ParseName('D:\').InvokeVerb('Eject')
    Log 'cd ejected'
  } catch {
    Log ('cd eject err: ' + $_.Exception.Message)
  }
  Start-Sleep -Seconds 2
  $null = cmd /c 'mountvol D: /D 2>&1'
  Log 'mountvol D: removed'
}

# ---------- 3. 映射宿主机磁盘 ----------
$maps = @(
  @{ Drive = 'E'; Share = '\\vmware-host\Shared Folders\hostE'; Probe = 'E:\destop' },
  @{ Drive = 'D'; Share = '\\vmware-host\Shared Folders\hostD'; Probe = 'D:\nodejs' },
  @{ Drive = 'F'; Share = '\\vmware-host\Shared Folders\hostF'; Probe = 'F:\VM' },
  @{ Drive = 'G'; Share = '\\vmware-host\Shared Folders\hostG'; Probe = 'G:\' },
  @{ Drive = 'H'; Share = '\\vmware-host\Shared Folders\hostH'; Probe = 'H:\' }
)
foreach ($m in $maps) {
  $ok = $false
  for ($i = 0; $i -lt 20; $i++) {
    if (Test-Path $m.Probe) { $ok = $true; break }
    $null = cmd /c ('net use {0}: /delete /y 2>&1' -f $m.Drive)
    $null = cmd /c ('net use {0}: "{1}" /persistent:no 2>&1' -f $m.Drive, $m.Share)
    Start-Sleep -Seconds 2
    if (Test-Path $m.Probe) { $ok = $true; break }
  }
  Log ('map ' + $m.Drive + ':= ' + $ok)
}

# ---------- 4. 期望出口 IP ----------
$expected = '198.88.215.125'
if (Test-Path $EXPECT_FILE) {
  $txt = ''
  try { $txt = (Get-Content $EXPECT_FILE -Raw).Trim() } catch {}
  if ($txt -ne '') { $expected = $txt }
} else {
  Set-Content -Path $EXPECT_FILE -Value $expected -Encoding UTF8
}
Log ('expect ip = ' + $expected)

# ---------- 5. 拉起 TUN ----------
if (Get-Process mihomo -ErrorAction SilentlyContinue) {
  Log 'mihomo already running'
} else {
  $null = Start-Tun
  Log ('mihomo up = ' + (Wait-Mihomo 180))
}

# ---------- 6. 出口闸门 ----------
$gated = $false
for ($round = 1; $round -le 2; $round++) {
  for ($i = 1; $i -le 12; $i++) {
    $r = Test-Egress $expected
    Log ('gate r' + $round + ' try' + $i + ' ip=' + $r.Ip + ' ' + $r.Detail)
    if ($r.Ok) { $gated = $true; break }
    Start-Sleep -Seconds 10
  }
  if ($gated) { break }
  if ($round -eq 1) {
    Log 'gate failed, restarting tun'
    Get-Process mihomo -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 4
    $null = Start-Tun
    Log ('mihomo up = ' + (Wait-Mihomo 180))
  }
}

if (-not $gated) {
  $msg = '未启动 agy 桥：出口 IP 校验未通过（期望 ' + $expected + '）。请检查代理链路后重跑 C:\dsh\boot.ps1。'
  Log ('GATE FAILED - ' + $msg)
  try { Set-Content -Path $FAIL_FILE -Value ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $msg) -Encoding UTF8 } catch {}
  try { $null = cmd /c 'msg * "agy 桥未启动：代理出口校验失败"' } catch {}
  Log '===== boot aborted ====='
  exit 2
}

Log 'gate passed'
try { Remove-Item $FAIL_FILE -Force -ErrorAction SilentlyContinue } catch {}

# ---------- 7. agy 桥（虚拟机唯一常驻服务）----------
Start-AgyAgent
Start-Sleep -Seconds 4
$agent = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*agent.js*' })
Log ('agent running = ' + $agent.Count)

# ---------- 8. DSH（默认不启动，仅调试用）----------
if (Test-Path $DSH_FLAG) {
  $port = 10725
  if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
    Log 'dsh already listening'
  } else {
    $env:DSH_HOME = 'C:\dsh\DSH\testhome'
    $node = 'C:\dsh\nodejs\node.exe'
    $bin  = 'C:\dsh\DSH\versions\0.2.2-rc.5\node_modules\@deepseek-ai\dsh\lib\bin.js'
    $outLog = 'C:\dsh\dsh-web.log'
    if (Test-Path $outLog) { Remove-Item $outLog -Force -ErrorAction SilentlyContinue }
    try {
      Start-Process -FilePath $node -ArgumentList @($bin,'--profile','0.2.2-rc.5','--port',"$port",'--no-open') -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError 'C:\dsh\dsh-web.err' | Out-Null
      Log 'dsh spawned'
    } catch {
      Log ('dsh spawn err: ' + $_.Exception.Message)
    }
  }
} else {
  Log 'dsh disabled (no start-dsh.txt)'
}

Log '===== boot done ====='
exit 0
