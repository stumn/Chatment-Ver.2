# Chatment を自分の PC で起動する（start-chatment.cmd から呼ばれる）
#   1. 接続先がローカルの MongoDB かを確かめる（値は表示しない）
#   2. すでに起動していれば、ブラウザを開くだけ
#   3. MongoDB が動いているかを確かめる
#   4. server フォルダから node index.js を別ウィンドウで起動（server/.env を読ませるため）
#   5. 準備ができたらブラウザを開く

$ErrorActionPreference = 'Stop'
$root      = $PSScriptRoot
$serverDir = Join-Path $root 'server'
$envFile   = Join-Path $serverDir '.env'
$distIndex = Join-Path $root 'client\dist\index.html'

function Stop-WithMessage([string]$message) {
  Write-Host ''
  Write-Host '----------------------------------------' -ForegroundColor Red
  Write-Host $message -ForegroundColor Red
  Write-Host '----------------------------------------' -ForegroundColor Red
  Write-Host ''
  Read-Host 'Enter キーを押すと閉じます'
  exit 1
}

# .env を読む（dotenv と同じく KEY=VALUE の形。値は画面に出さない）
function Read-DotEnv([string]$path) {
  $result = @{}
  if (-not (Test-Path $path)) { return $result }
  foreach ($line in Get-Content -LiteralPath $path -Encoding UTF8) {
    if ($line -match '^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)$') {
      $key = $Matches[1]
      $raw = $Matches[2].Trim()
      if ($raw -match '^(["''`])(.*?)\1') { $value = $Matches[2] }
      else { $value = ($raw -replace '\s+#.*$', '').Trim() }
      $result[$key] = $value
    }
  }
  return $result
}

# 接続文字列からホストの一覧を取り出す。ローカル以外なら $null
function Get-LocalMongoHosts([string]$uri) {
  if ($uri -notmatch '^mongodb://(.+)$') { return $null }   # mongodb+srv:// は必ず外部
  $rest = $Matches[1]
  $hostPart = ($rest -split '[/?]', 2)[0]
  $at = $hostPart.LastIndexOf('@')
  if ($at -ge 0) { $hostPart = $hostPart.Substring($at + 1) }
  $hosts = @()
  foreach ($h in ($hostPart -split ',')) {
    if ($h -match '^\[(.+)\](?::(\d+))?$') { $name = $Matches[1]; $port = $Matches[2] }
    elseif ($h -match '^([^:]+)(?::(\d+))?$') { $name = $Matches[1]; $port = $Matches[2] }
    else { return $null }
    if (-not $port) { $port = '27017' }
    $isLocal = ($name -ieq 'localhost') -or ($name -eq '::1') -or ($name -match '^127\.\d+\.\d+\.\d+$')
    if (-not $isLocal) { return $null }
    $hosts += [pscustomobject]@{ Name = $name; Port = [int]$port }
  }
  return $hosts
}

function Test-TcpPort([string]$hostName, [int]$port) {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $task = $client.ConnectAsync($hostName, $port)
    return ($task.Wait(1500) -and $client.Connected)
  } catch { return $false } finally { $client.Close() }
}

function Test-ChatmentHealth([int]$port) {
  try {
    $res = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/health" -TimeoutSec 2
    return ($res.status -eq 'ok')
  } catch { return $false }
}

Write-Host 'Chatment を起動しています...' -ForegroundColor Cyan

# ─── 前提の確認 ─────────────────────────────────────
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Stop-WithMessage 'Node.js が見つかりません。Node.js をインストールしてから、もう一度試してください。'
}
if (-not (Test-Path (Join-Path $serverDir 'node_modules'))) {
  Stop-WithMessage "server の部品（node_modules）がありません。`nserver フォルダで npm install を実行してください。"
}
if (-not (Test-Path $distIndex)) {
  Stop-WithMessage "ビルド済みの画面（client\dist）がありません。`nclient フォルダで npm run build を実行してください。"
}

# ─── 接続先の確認（ローカルの DB でなければ止める）──────────
# dotenv は、すでに OS に設定されている環境変数を上書きしないので、そちらを優先して調べる
$dotenv = Read-DotEnv $envFile
$mongoUri = if ($env:MONGODB_URI) { $env:MONGODB_URI } elseif ($dotenv['MONGODB_URI']) { $dotenv['MONGODB_URI'] } else { 'mongodb://127.0.0.1:27017/chatment-v2' }
$portText = if ($env:PORT) { $env:PORT } elseif ($dotenv['PORT']) { $dotenv['PORT'] } else { '3005' }

$mongoHosts = Get-LocalMongoHosts $mongoUri
$mongoUri = $null   # 以降で使わない（誤って表示しないため）
if (-not $mongoHosts) {
  Stop-WithMessage "接続先のデータベースが、この PC（ローカル）ではありません。`n本番のデータを守るため、起動を止めました。`nserver\.env の MONGODB_URI を確かめてください（値はここには表示しません）。"
}
if ($portText -notmatch '^\d+$') {
  Stop-WithMessage 'server\.env の PORT が数字ではありません。確かめてください。'
}
$port = [int]$portText
# ?personal=1 は1人用モードの目印（2回目以降はログイン画面を出さない。client/src/hooks/useAuthSession.ts）
$url  = "http://localhost:$port/?personal=1#6b31dc68ec54d9b8115cc1d7"

# ─── すでに起動していれば、ブラウザだけ開く ─────────────────
if (Test-ChatmentHealth $port) {
  Write-Host 'Chatment はすでに起動しています。ブラウザを開きます。' -ForegroundColor Green
  Start-Process $url
  Start-Sleep -Seconds 2
  exit 0
}
if (Test-TcpPort '127.0.0.1' $port) {
  Stop-WithMessage "ポート $port を、Chatment 以外のプログラムが使っています。`nそのプログラムを止めるか、server\.env の PORT を変えてください。"
}

# ─── MongoDB が動いているか ─────────────────────────────
$mongo = $mongoHosts[0]
if (-not (Test-TcpPort $mongo.Name $mongo.Port)) {
  $svc = Get-Service -Name 'MongoDB' -ErrorAction SilentlyContinue
  $hint = if ($svc) { "Windows のサービス「MongoDB」の状態: $($svc.Status)" } else { 'Windows のサービス「MongoDB」は見つかりませんでした。' }
  Stop-WithMessage ("ローカルの MongoDB が動いていないようです（$($mongo.Name):$($mongo.Port) につながりません）。`n$hint`n`n" +
    "動かす方法: スタートメニューで「サービス」を開き、「MongoDB Server」を右クリックして「開始」。`n" +
    "（または、管理者の PowerShell で  Start-Service MongoDB ）")
}

# ─── サーバーを別ウィンドウで起動 ──────────────────────────
# server フォルダを作業フォルダにするので、server\.env が読まれる
# 止めるときは、このウィンドウで Ctrl+C（未保存の文書を保存してから終わる）
$title = 'Chatment server - Ctrl+C to stop'
$proc = Start-Process -FilePath 'cmd.exe' `
  -ArgumentList '/c', "title $title & node index.js || pause" `
  -WorkingDirectory $serverDir -PassThru

Write-Host 'サーバーの準備を待っています...'
$deadline = (Get-Date).AddSeconds(45)
while ((Get-Date) -lt $deadline) {
  if (Test-ChatmentHealth $port) {
    Write-Host "準備ができました。ブラウザで $url を開きます。" -ForegroundColor Green
    Start-Process $url
    Start-Sleep -Seconds 2
    exit 0
  }
  if ($proc.HasExited) {
    Stop-WithMessage 'サーバーが途中で終了しました。サーバーのウィンドウに出たエラーを確かめてください。'
  }
  Start-Sleep -Milliseconds 700
}
Stop-WithMessage "45 秒待っても、サーバーの準備ができませんでした。`nサーバーのウィンドウに出たメッセージを確かめてください。"
