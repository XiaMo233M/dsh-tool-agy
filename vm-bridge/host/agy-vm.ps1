param(
  [Parameter(Mandatory = $true)][string]$Task,
  [string]$Model = 'hydrogen',
  [string]$Effort = 'high',
  [string]$Cwd = 'E:\destop',
  [int]$TimeoutSec = 900,
  [switch]$NoStart
)

$ErrorActionPreference = 'Stop'
$DIR = 'E:\DSH\agy-bridge'
$PORT = 18899
$TOKEN_FILE = Join-Path $DIR 'token.txt'
$NODE = 'D:\nodejs\node.exe'
$SERVER = Join-Path $DIR 'server.js'

$modelMap = @{
  'neon' = 'gemini-4-neon'
  'hydrogen' = 'gemini-4-hydrogen'
  'carbon' = 'gemini-4-carbon'
  'claude-sonnet' = 'claude-sonnet-5-5'
  'claude-opus' = 'claude-opus-5-5'
}
$modelId = $Model
if ($modelMap.ContainsKey($Model.ToLower())) { $modelId = $modelMap[$Model.ToLower()] }

function Test-Bridge {
  try {
    $r = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/health" -f $PORT) -TimeoutSec 3 -UseBasicParsing
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

if (-not (Test-Bridge)) {
  if ($NoStart) { throw "agy 桥服务未运行，且指定了 -NoStart" }
  Write-Host '[agy-vm] 启动桥服务...' -ForegroundColor DarkGray
  Start-Process -FilePath $NODE -ArgumentList @($SERVER) -WindowStyle Hidden | Out-Null
  $ok = $false
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 400
    if (Test-Bridge) { $ok = $true; break }
  }
  if (-not $ok) { throw "agy 桥服务启动失败，请检查 $DIR\server.log" }
}

$token = (Get-Content $TOKEN_FILE -Raw).Trim()
$body = @{
  prompt = $Task
  model = $modelId
  effort = $Effort
  cwd = $Cwd
  timeoutSec = $TimeoutSec
} | ConvertTo-Json -Depth 5 -Compress

$t0 = Get-Date
try {
  $resp = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/task" -f $PORT) -Method POST -Body ([Text.Encoding]::UTF8.GetBytes($body)) -ContentType 'application/json; charset=utf-8' -Headers @{ 'x-agy-token' = $token } -TimeoutSec ($TimeoutSec + 120) -UseBasicParsing
} catch {
  Write-Error ("agy 桥调用失败: " + $_.Exception.Message)
  exit 1
}
$sec = [math]::Round(((Get-Date) - $t0).TotalSeconds, 1)
$data = $resp.Content | ConvertFrom-Json

if ($data.ok) {
  if ($data.stdout) { Write-Output $data.stdout }
  Write-Host ("[agy-vm] ok · {0} · {1}s" -f $modelId, $sec) -ForegroundColor DarkGray
  exit 0
} else {
  if ($data.stdout) { Write-Output $data.stdout }
  $err = $data.stderr
  if (-not $err) { $err = $data.error }
  if ($err) { [Console]::Error.WriteLine($err) }
  Write-Host ("[agy-vm] 失败 · code={0} · {1}s" -f $data.code, $sec) -ForegroundColor Yellow
  exit 1
}
