param(
  [string]$Json
)
$ErrorActionPreference = 'Stop'
$DIR = 'E:\DSH\agy-bridge'
$PORT = 18899
$TOKEN_FILE = Join-Path $DIR 'token.txt'
$NODE = 'D:\nodejs\node.exe'
$SERVER = Join-Path $DIR 'server.js'

function Test-Bridge {
  try {
    $r = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/health" -f $PORT) -TimeoutSec 3 -UseBasicParsing
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}
if (-not (Test-Bridge)) {
  Start-Process -FilePath $NODE -ArgumentList @($SERVER) -WindowStyle Hidden | Out-Null
  for ($i=0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 400; if (Test-Bridge) { break } }
}
$token = (Get-Content $TOKEN_FILE -Raw).Trim()
$body = @{ prompt='usage'; model='gemini-4-hydrogen'; effort='high'; cwd='C:\Users\Administrator'; timeoutSec=60; argsOverride=@('usage') } | ConvertTo-Json -Compress
try {
  $resp = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/task" -f $PORT) -Method POST -Body ([Text.Encoding]::UTF8.GetBytes($body)) -ContentType 'application/json; charset=utf-8' -Headers @{ 'x-agy-token'=$token } -TimeoutSec 120 -UseBasicParsing
} catch {
  Write-Error ("agy usage 调用失败: " + $_.Exception.Message); exit 1
}
$d = $resp.Content | ConvertFrom-Json
if ($Json) { $resp.Content }
else {
  if ($d.stdout) { Write-Output $d.stdout }
  if (-not $d.ok) {
    if ($d.stderr) { [Console]::Error.WriteLine($d.stderr) }
    Write-Host ("[agy-usage] 失败 code=" + $d.code) -ForegroundColor Yellow
    exit 1
  }
}
exit 0
