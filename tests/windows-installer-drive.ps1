# 本 fork：在真的 Windows 上操作安裝精靈（按鈕、輸入框），逐頁截圖並存下畫面文字，最後檢查捷徑、服務與登入。
# 由 .github/workflows/windows-installer.yml 執行，只測試，不發布。用法：-Old 舊版安裝檔 -New 新版安裝檔 -Out 輸出資料夾
param([string]$Old, [string]$New, [string]$Out)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
New-Item -ItemType Directory -Force $Out | Out-Null
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public class Ctl { public IntPtr H; public string Class; public string Text; public bool Enabled; public uint Pid; }
public static class W {
  delegate bool Cb(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Cb c, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, Cb c, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, StringBuilder l, uint f, uint t, out IntPtr r);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, string l, uint f, uint t, out IntPtr r);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Rt, B; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, ref R l);
  public static int ItemMiddle(IntPtr h, int i) { var r = new R(); SendMessage(h, 0x0198, (IntPtr)i, ref r); return (r.T + r.B) / 2; }
  static Ctl Info(IntPtr h) {
    var c = new StringBuilder(256); GetClassName(h, c, 256); var t = new StringBuilder(8192); IntPtr r;
    SendMessageTimeout(h, 0x000D, (IntPtr)8192, t, 2, 2000, out r); uint pid; GetWindowThreadProcessId(h, out pid);
    return new Ctl { H = h, Class = c.ToString(), Text = t.ToString(), Enabled = IsWindowEnabled(h), Pid = pid };
  }
  public static List<Ctl> Top() { var o = new List<Ctl>(); EnumWindows((h, l) => { if (IsWindowVisible(h)) o.Add(Info(h)); return true; }, IntPtr.Zero); return o; }
  public static List<Ctl> Kids(IntPtr p) { var o = new List<Ctl>(); EnumChildWindows(p, (h, l) => { if (IsWindowVisible(h)) o.Add(Info(h)); return true; }, IntPtr.Zero); return o; }
  public static void SetText(IntPtr h, string s) { IntPtr r; SendMessageTimeout(h, 0x000C, IntPtr.Zero, s, 2, 2000, out r); }
}
'@
[W]::SetProcessDPIAware() | Out-Null
$script:n = 0
$script:fail = @()
function Check([string]$name, [bool]$ok) { if ($ok) { Write-Host "ok   $name" } else { Write-Host "FAIL $name"; $script:fail += $name } }
# 只有簡體字型才有的常見字；看到任何一個就表示還有沒改到的文字
$cn = '[\u4e0e\u4e13\u4e1a\u4e2a\u4e3a\u4e49\u4e8e\u4ec5\u4ece\u4eec\u4f1a\u4f20\u5173\u5199\u51b5\u51c6\u5219\u521b\u5220\u522b\u529e\u52a1\u52a8\u5355\u5360\u5378\u5386\u538b\u53d1\u53d8\u542f\u54cd\u56fe\u573a\u5757\u5907\u590d\u5934\u5b9e\u5bf9\u5c06\u5c5e\u5e10\u5e93\u5e94\u5f00\u5f02\u5f3a\u5f55\u603b\u6267\u62a5\u62e9\u636e\u6570\u65ad\u65e0\u65e7\u65f6\u663e\u6743\u6761\u6765\u6784\u6807\u6837\u68c0\u6b22\u6ca1\u6d4b\u70b9\u72b6\u7801\u786e\u7b80\u7c7b\u7ea7\u7ec4\u7ec7\u7ed3\u7ed9\u7edc\u7edf\u7ee7\u7eed\u7f51\u8282\u88c5\u89c1\u89c8\u8ba1\u8ba4\u8bb0\u8bbe\u8bbf\u8bd5\u8be5\u8be6\u8bef\u8bf4\u8bf7\u8d25\u8d26\u8d44\u8f6f\u8f7d\u8f93\u8fc7\u8fd0\u8fd8\u8fd9\u8fdb\u8fde\u9009\u91ca\u94ae\u9519\u95ed\u95ee\u95f4\u9645\u9669\u987b\u9884\u9891\u9ed8]'
function Snap($h, [string]$tag) {
  $script:n++; $r = New-Object W+R; [W]::SetForegroundWindow($h) | Out-Null; Start-Sleep -Milliseconds 400
  [W]::GetWindowRect($h, [ref]$r) | Out-Null
  $w = $r.Rt - $r.L; $t = $r.B - $r.T; if ($w -lt 20 -or $t -lt 20) { return }
  $b = New-Object Drawing.Bitmap $w, $t; $g = [Drawing.Graphics]::FromImage($b)
  try { $g.CopyFromScreen($r.L, $r.T, 0, 0, $b.Size); $b.Save((Join-Path $Out ('{0:00}-{1}.png' -f $script:n, $tag))); if ($tag -match '^[35]') { $m = New-Object IO.MemoryStream; $b.Save($m, [Drawing.Imaging.ImageFormat]::Jpeg); Write-Host "IMG $($script:n)-$tag $([Convert]::ToBase64String($m.ToArray()))" } } catch { Write-Host "screenshot failed: $_" } finally { $g.Dispose(); $b.Dispose() }
}
# 操作一次精靈（或解除安裝），直到程式結束。$mode：upgrade 正常升級、recover 重設密碼
function Drive([string]$exe, [string]$procRx, [string]$tag, [string]$mode, [string]$pass, [bool]$twCheck) {
  Write-Host "== $tag"
  Start-Process $exe | Out-Null; $seen = @{}; $texts = @(); $idle = 0; $end = (Get-Date).AddMinutes(3)
  while ((Get-Date) -lt $end) {
    Start-Sleep -Milliseconds 700
    $ps = @(Get-Process | Where-Object { $_.ProcessName -match $procRx }); if (-not $ps) { $idle++; if ($idle -ge 5) { break }; continue }; $idle = 0
    $ids = $ps.Id
    $wins = @([W]::Top() | Where-Object { $ids -contains [int]$_.Pid -and $_.Class -notmatch 'TApplication|IME|tooltips' })
    # a message box disables the wizard under it, so the enabled window is the one to answer
    $win = $wins | Where-Object Enabled | Select-Object -First 1; if (-not $win) { continue }
    $kids = [W]::Kids($win.H)
    $txt = @($win.Text) + @($kids | Where-Object { $_.Class -notmatch 'Password' } | ForEach-Object { $_.Text }) | Where-Object { $_ }
    $key = (($txt | Where-Object { $_ -notmatch '^[A-Z]:\\|\d+(\.\d+)? ?[MG]B' }) -join "`n")
    if (-not $seen[$key]) {
      $seen[$key] = 1; if ($seen.Count -le 25) { Snap $win.H $tag; $texts += "--- $($script:n)"; $texts += $txt }
    }
    # every input on the settings page is a TPasswordEdit, the port (8686) too
    $all = @($kids | Where-Object { $_.Class -eq 'TPasswordEdit' -and $_.Enabled }); $pw = @($all | Where-Object { $_.Text -ne '8686' }); $cfg = $pw.Count -ne $all.Count
    if ($pw.Count -eq 2 -and ($mode -eq 'new' -or ($mode -eq 'recover' -and -not $cfg))) { foreach ($p in $pw) { [W]::SetText($p.H, $pass) } }
    if ($mode -eq 'recover' -and -not $seen['mode'] -and ($txt -match '現有資料的位置')) {
      $lb = $kids | Where-Object { $_.Class -eq 'TNewCheckListBox' } | Select-Object -First 1
      [W]::PostMessage($lb.H, 0x0100, [IntPtr]0x28, [IntPtr]0) | Out-Null; Start-Sleep -Milliseconds 300
      $y = [W]::ItemMiddle($lb.H, 1); $at = [IntPtr](($y -shl 16) -bor 40)
      [W]::PostMessage($lb.H, 0x0201, [IntPtr]1, $at) | Out-Null; [W]::PostMessage($lb.H, 0x0202, [IntPtr]0, $at) | Out-Null; Start-Sleep -Milliseconds 300
      [W]::PostMessage($lb.H, 0x0100, [IntPtr]0x20, [IntPtr]0) | Out-Null; [W]::PostMessage($lb.H, 0x0101, [IntPtr]0x20, [IntPtr]0) | Out-Null
      Start-Sleep -Milliseconds 500; $seen['mode'] = 1; Snap $win.H "$tag-choice"
    }
    $ck = $kids | Where-Object { $_.Class -eq 'TNewCheckBox' -and $_.Text -match '我是這台電腦' } | Select-Object -First 1
    if ($ck -and -not $seen['ck']) { $seen['ck'] = 1; [W]::PostMessage($ck.H, 0x00F5, [IntPtr]0, [IntPtr]0) | Out-Null; Start-Sleep -Milliseconds 500; Snap $win.H "$tag-confirm" }
    $btn = $kids | Where-Object { $_.Class -match 'Button' -and $_.Enabled -and $_.Text -match '^(下一步|安裝|安装|完成|&?Yes|是|&?OK|確定|确定)' } | Select-Object -First 1
    if ($btn) { [W]::PostMessage($btn.H, 0x00F5, [IntPtr]0, [IntPtr]0) | Out-Null; Start-Sleep -Milliseconds 500 }
  }
  Get-Process | Where-Object { $_.ProcessName -match 'msedge|iexplore' } | Stop-Process -Force -ErrorAction SilentlyContinue
  $file = Join-Path $Out "$tag.txt"; [IO.File]::WriteAllLines($file, [string[]]$texts, (New-Object Text.UTF8Encoding $true)); $texts | ForEach-Object { Write-Host "    $_" }
  Check "$tag 有結束" ((Get-Date) -lt $end)
  if ((Get-Date) -ge $end) { Write-Host '精靈停在上面最後一頁，後面不再測'; exit 1 }
  if ($twCheck) { $bad = @($texts | Where-Object { $_ -match $cn }); Check "$tag 沒有簡體字 $($bad -join ' | ')" ($bad.Count -eq 0) }
  return
}
$menu = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\x.erp'; $app = Join-Path $env:ProgramFiles 'x.erp'; $data = 'C:\ProgramData\XERP'
# x.erp 的背景工作名稱固定是 x.erp；只比對 'erp' 會連到 Windows 自己名稱含 erp 的工作（-match 不分大小寫）
function Tasks { @(Get-ScheduledTask | Where-Object { $_.TaskName -match 'erp' } | ForEach-Object { $_.TaskPath + $_.TaskName }) }
function Names { if (Test-Path $menu) { @(Get-ChildItem $menu | Sort-Object Name | ForEach-Object Name) } else { @() } }
function Ping { for ($i = 0; $i -lt 40; $i++) { try { return Invoke-RestMethod 'http://127.0.0.1:8686/api/ping' -TimeoutSec 3 } catch { Start-Sleep 1 } }; return $null }
function Login([string]$p) {
  try { $r = Invoke-RestMethod 'http://127.0.0.1:8686/api/portal/login' -Method Post -ContentType 'application/json' -Body (@{ username = 'admin'; password = $p } | ConvertTo-Json); return [bool]$r.token } catch { return $false }
}
$newVer = (Get-Item $New).BaseName -replace '^xerp-|-windows.*$'
$want = @('使用說明.lnk', '解除安裝 x.erp.lnk', '資料存放位置.lnk', '開啟 x.erp.url') | Sort-Object
$setupRx = '^xerp-.*setup'; $uninRx = '^(unins\d+|_iu14D2N|_unins)'
Check '安裝檔說明是繁體' ((Get-Item $New).VersionInfo.FileDescription.Trim() -eq 'x.erp 安裝程式')

Drive $Old $setupRx '1-old-install' 'new' 'old-pass-123456' $false
$p = Ping; Check "舊版已啟動 $($p.version)" ([bool]$p); Check '舊版密碼可登入' (Login 'old-pass-123456'); Write-Host "    old shortcuts: $((Names) -join ', ')"
Check '舊版有 4 個簡體捷徑' ((Names).Count -eq 4)

Drive $New $setupRx '2-upgrade' 'upgrade' '' $true
$p = Ping; Check "升級後版本 $($p.version)" ($p.version -eq $newVer); Check '升級後原密碼可登入' (Login 'old-pass-123456')
Check "升級後只剩繁體捷徑：$((Names) -join ', ')" (((Names) -join '|') -eq (($want) -join '|'))
Check '使用說明只剩繁體檔名' ((Test-Path "$app\使用說明.txt") -and -not (Test-Path "$app\使用说明.txt"))
Check "只有一個背景工作：$((Tasks) -join ', ')" (@(Get-ScheduledTask | Where-Object { $_.TaskName -eq 'x.erp' }).Count -eq 1)
Check '只有一條防火牆規則' (@(Get-NetFirewallRule | Where-Object { $_.DisplayName -match 'erp' -or $_.Name -match 'xerp' }).Count -eq 1)
Check '解除安裝清單只有一筆' (@(Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' | Where-Object { $_.DisplayName -eq 'x.erp' }).Count -eq 1)

Drive $New $setupRx '3-reset-password' 'recover' 'new-pass-654321' $true
$p = Ping; Check '重設後服務正常' ([bool]$p); Check '新密碼可登入' (Login 'new-pass-654321'); Check '舊密碼不能登入' (-not (Login 'old-pass-123456'))
Check '重設前有備份' (@(Get-ChildItem "$data\backups" -Filter 'admin-recovery-*' -ErrorAction SilentlyContinue).Count -ge 1)
Write-Host '    install.log（重設密碼這一段，不含密碼）：'; Get-Content "$data\install.log" -Tail 15 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "    $_" }
Write-Host "    資料夾裡的隱藏檔：$((@(Get-ChildItem $data -Force | Where-Object { $_.Name -like '.*' } | ForEach-Object Name)) -join ', ')"
Check '沒有留下暫存密碼' (@(Get-ChildItem $data -Force | Where-Object { $_.Name -match '^\.recovery-tmp|admin-password|recovery-state' }).Count -eq 0)

Drive "$app\unins000.exe" $uninRx '4-uninstall' 'upgrade' '' $true
Check "解除安裝後沒有捷徑：$((Names) -join ', ')" ((Names).Count -eq 0); Check "解除安裝後沒有背景工作：$((Tasks) -join ', ')" (@(Get-ScheduledTask | Where-Object { $_.TaskName -eq 'x.erp' }).Count -eq 0)
Check '解除安裝後資料保留' (@(Get-ChildItem $data -Filter '*.db').Count -ge 1)

# 這台是用完即丟的測試機：移開資料，測全新安裝
Rename-Item $data 'XERP-old'
Drive $New $setupRx '5-fresh-install' 'new' 'fresh-pass-123456' $true
$p = Ping; Check "全新安裝版本 $($p.version)" ($p.version -eq $newVer); Check '全新安裝密碼可登入' (Login 'fresh-pass-123456')
Check '全新安裝的捷徑' (((Names) -join '|') -eq (($want) -join '|'))
if ($script:fail.Count) { Write-Host "失敗 $($script:fail.Count) 項"; Get-Content "$data\install.log" -Tail 60 -ErrorAction SilentlyContinue; exit 1 }
Write-Host '全部通過'
