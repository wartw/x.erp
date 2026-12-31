# 构建 Windows 安装包：dist\xerp-<版本>-windows-x64-setup.exe
# 需要：Windows、本机已安装 Node.js（x64，会把 node.exe 一起打进安装包）、Inno Setup 6（winget install JRSoftware.InnoSetup）
$ErrorActionPreference = 'Stop'
$Root  = Split-Path $PSScriptRoot -Parent
$Win   = $PSScriptRoot
$Stage = Join-Path $Win 'build'
$Dist  = Join-Path $Root 'dist'
$Utf8Bom = New-Object Text.UTF8Encoding $true
function Step($m) { Write-Host "==> $m" -ForegroundColor Cyan }

$Version = [regex]::Match((Get-Content (Join-Path $Root 'src\server.js') -Raw), "const VERSION = '([\d.]+)'").Groups[1].Value
if (-not $Version) { throw '讀不到 src\server.js 裡的 VERSION' }

$Iscc = @("$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe", "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $Iscc) { throw '找不到 Inno Setup 6，請先執行：winget install JRSoftware.InnoSetup' }
$Node = (Get-Command node).Source
$NodeVer = (& $Node -p process.version) + " " + (& $Node -p process.arch)
if ($NodeVer -notmatch 'x64$') { throw "需要 x64 的 Node.js，目前是 $NodeVer" }
if ([int]($NodeVer -replace '^v(\d+).*', '$1') -lt 22) { throw "需要 Node.js 22.13 以上，目前是 $NodeVer" }

# ---------- 1. 暂存 ----------
Step "Staging x.erp $Version (Node $NodeVer)"
Remove-Item $Stage -Recurse -Force -ErrorAction SilentlyContinue
$App = Join-Path $Stage 'app'
New-Item -ItemType Directory -Force -Path $App, $Dist | Out-Null
Copy-Item $Node (Join-Path $App 'node.exe')
$NodeLicense = Join-Path (Split-Path $Node) 'LICENSE'
if (Test-Path $NodeLicense) { Copy-Item $NodeLicense (Join-Path $App 'node-LICENSE.txt') }
else {  # Node.js 安裝目錄裡沒有 LICENSE 時，從官方倉庫取對應版本的（MIT 要求隨程式附帶許可宣告）
  $tag = & $Node -p process.version
  Invoke-WebRequest -UseBasicParsing -Uri "https://raw.githubusercontent.com/nodejs/node/$tag/LICENSE" -OutFile (Join-Path $App 'node-LICENSE.txt')
}
Copy-Item (Join-Path $Root 'src\server.js'), (Join-Path $Root 'src\portal.js'), (Join-Path $Root 'src\open-api.js'), (Join-Path $Root 'src\gap-features.js'), (Join-Path $Root 'src\tax-money.js'), (Join-Path $Root 'src\currency.js'), (Join-Path $Root 'src\security-config.js'), (Join-Path $Root 'src\ledger-paths.js'), (Join-Path $Root 'src\inventory-overview.js'), (Join-Path $Root 'src\special-materials.js'), (Join-Path $Root 'src\help-tw.json'), (Join-Path $Root 'src\accounting.js'), (Join-Path $Root 'src\agri-grain.js'), (Join-Path $Root 'src\ecommerce-analytics.js'), (Join-Path $Root 'src\backup-offsite.js'), (Join-Path $Root 'src\notify-chat.js'), (Join-Path $Root 'src\zip-lite.js'), (Join-Path $Root 'src\login-guard.js'), (Join-Path $Root 'src\branding.js'), (Join-Path $Root 'src\category-tree.js'), (Join-Path $Root 'src\maintenance-admin.js'), (Join-Path $Root 'src\client-ip.js'), (Join-Path $Root 'src\archive.js'), (Join-Path $Root 'src\auth-factors.js'), (Join-Path $Root 'src\auth-policy.js'), (Join-Path $Root 'src\social-login.js'), (Join-Path $Root 'src\public-image-sanitize.js'), (Join-Path $Root 'src\qr-svg.js'), (Join-Path $Root 'src\self-update.js'), (Join-Path $Root 'src\xlsx-cell-patch.js'), (Join-Path $Root 'src\index.html') $App
Copy-Item (Join-Path $Root 'src\vendor') $App -Recurse
Copy-Item (Join-Path $Root 'extensions') $App -Recurse  # fork: browser extension, downloadable from Settings
Copy-Item (Join-Path $Win 'xerp-service.ps1'), (Join-Path $Win 'win-admin-recovery.js') $App
Copy-Item (Join-Path $Win 'ChineseTraditional.isl') $Stage

$readme = @"
x.erp $Version（Windows 版）

【開啟】
這台電腦：開始功能表 → x.erp → 開啟 x.erp，或用瀏覽器開啟 http://127.0.0.1:連接埠/
同一網路的其他電腦：用瀏覽器開啟 http://本機IP:連接埠/（在命令提示字元執行 ipconfig 可以查本機 IP）
預設連接埠是 8686，帳號是 admin，密碼是安裝時設定的密碼。

【執行方式】
x.erp 在背景執行（工作排程器裡名為「x.erp」的工作，以 SYSTEM 身分開機自動啟動，異常結束 1 分鐘後自動重啟）。
不需要登入 Windows，也不需要保持任何視窗開啟。不連網際網路也能使用。
安裝時已在 Windows 防火牆開放這個連接埠，只允許同一網路的電腦連線。請不要把連接埠直接開放到網際網路。

【資料】
全部資料都在 C:\ProgramData\XERP：
  erp.db       資料庫（有多家公司時，另有 registry.db 和 companies\）
  backups\     每日自動備份（保留 30 天）；重設管理員密碼前會先備份到 backups\admin-recovery-*\
  logs\        執行記錄
升級（直接執行新版安裝檔）和解除安裝都不會刪除資料。

【常見問題】
打不開頁面：用瀏覽器開啟 http://127.0.0.1:連接埠/api/ping，看到 {"ok":true,"app":"XERP",...} 表示服務正常；
  否則請查看 C:\ProgramData\XERP\logs 和 install.log。
連接埠被佔用：重新執行安裝檔，在「服務設定」換一個連接埠。
忘記管理員密碼：
  - 還有其他管理員帳號：用另一個管理員帳號，到「系統設定 → 使用者管理」重設。
  - 忘記唯一的管理員密碼：以這台電腦的 Windows 管理員身分重新執行安裝檔。偵測到現有資料時，預設是「正常升級（保留原使用者名稱和密碼）」；
    需要重設時，請自己選「保留資料並重設管理員密碼」，核對帳號並勾選確認，再設定至少 12 碼的新密碼。
    重設前會自動停止服務並備份，只更改所選管理員的密碼並讓舊的登入失效，其他帳號、角色、資料和附件都會保留。
    已停用的管理員帳號不會被重新啟用；中途失敗會自動還原。系統沒有任何遠端免登入的重設方式。

問題與更新：https://github.com/wartw/x.erp （Issues 與 Releases）
"@
[IO.File]::WriteAllText((Join-Path $App '使用說明.txt'), ($readme -replace "`r?`n", "`r`n"), $Utf8Bom)

# ---------- 2. 图标（与飞牛版相同的图案，打成多尺寸 .ico） ----------
Step 'Generating icon'
Add-Type -AssemblyName System.Drawing
function New-IconPng($size) {
  $bmp = New-Object Drawing.Bitmap $size, $size
  $g = [Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'AntiAliasGridFit'; $g.Clear([Drawing.Color]::Transparent)
  $m = [math]::Round($size * 0.06); $w = $size - 2 * $m; $r = [math]::Max(2, [math]::Round($w * 0.24))
  $path = New-Object Drawing.Drawing2D.GraphicsPath
  $path.AddArc($m, $m, $r, $r, 180, 90); $path.AddArc($m + $w - $r, $m, $r, $r, 270, 90)
  $path.AddArc($m + $w - $r, $m + $w - $r, $r, $r, 0, 90); $path.AddArc($m, $m + $w - $r, $r, $r, 90, 90); $path.CloseFigure()
  $rect = New-Object Drawing.Rectangle $m, $m, $w, $w
  $brush = New-Object Drawing.Drawing2D.LinearGradientBrush $rect, ([Drawing.Color]::FromArgb(99, 102, 241)), ([Drawing.Color]::FromArgb(6, 182, 212)), 45
  $g.FillPath($brush, $path)
  $font = New-Object Drawing.Font 'Arial', ([float]($size * 0.55)), ([Drawing.FontStyle]::Bold), ([Drawing.GraphicsUnit]::Pixel)
  $fmt = New-Object Drawing.StringFormat; $fmt.Alignment = 'Center'; $fmt.LineAlignment = 'Center'
  $g.DrawString('X', $font, [Drawing.Brushes]::White, (New-Object Drawing.RectangleF 0, ([float]($size * 0.03)), $size, $size), $fmt)
  $ms = New-Object IO.MemoryStream
  $bmp.Save($ms, [Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
  return ,$ms.ToArray()
}
# ICO 文件：头 + 目录 + 每个尺寸一张 PNG
$sizes = 16, 24, 32, 48, 64, 128, 256
$pngs = $sizes | ForEach-Object { ,(New-IconPng $_) }
$out = New-Object IO.MemoryStream; $bw = New-Object IO.BinaryWriter $out
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]; $d = $pngs[$i]
  $bw.Write([byte]($s % 256)); $bw.Write([byte]($s % 256)); $bw.Write([byte]0); $bw.Write([byte]0)
  $bw.Write([uint16]1); $bw.Write([uint16]32); $bw.Write([uint32]$d.Length); $bw.Write([uint32]$offset)
  $offset += $d.Length
}
foreach ($d in $pngs) { $bw.Write($d) }
$bw.Flush(); [IO.File]::WriteAllBytes((Join-Path $Stage 'xerp.ico'), $out.ToArray())

# ---------- 3. 编译安装包（.iss 统一转成带 BOM 的 UTF-8，Inno 才能正确读中文） ----------
Step 'Compiling installer'
$iss = Join-Path $Stage 'xerp.iss'
[IO.File]::WriteAllText($iss, [IO.File]::ReadAllText((Join-Path $Win 'xerp.iss'), [Text.Encoding]::UTF8), $Utf8Bom)
& $Iscc /Q "/DAppVersion=$Version" "/DStageDir=$Stage" "/DOutDir=$Dist" $iss
if ($LASTEXITCODE -ne 0) { throw "ISCC 失敗（$LASTEXITCODE）" }
$exe = Join-Path $Dist "xerp-$Version-windows-x64-setup.exe"
Step ("Done: $exe ({0:N1} MB)" -f ((Get-Item $exe).Length / 1MB))
