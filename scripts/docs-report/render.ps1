# Renders docs/assets/report.png and report.tr.png from the two render-*.html copies that
# scripts/docs-report/capture.cjs wrote (the page background there is magenta, so the frame can be found).
# Windows only: uses the headless mode of Microsoft Edge and System.Drawing. With its own browser profile
# folder, so the user's Edge profile is never touched.
# usage: powershell -NoProfile -File scripts/docs-report/render.ps1 -Scratch <folder printed by capture.cjs>
param([string]$Scratch = '', [string]$RepoDir = (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent))
$ErrorActionPreference = 'Stop'
if (-not $Scratch -or -not (Test-Path (Join-Path $Scratch 'render-en.html'))) {
    throw "pass -Scratch <folder printed by capture.cjs> (it must contain render-en.html and render-tr.html)"
}
Add-Type -AssemblyName System.Drawing
$edge = @('C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe', 'C:\Program Files\Microsoft\Edge\Application\msedge.exe') | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edge) { throw 'Microsoft Edge not found' }
$profile = Join-Path $Scratch 'edge-profile'
# The page background is pure magenta; the frame's shadow only darkens it (green channel stays ~0).
# Every colour of the frame itself either has a high green channel or a low red one.
function Is-Magenta([System.Drawing.Color] $c) { return ($c.G -lt 40 -and $c.R -gt 60 -and $c.B -gt 60) }
foreach ($lang in 'en', 'tr') {
    $html = Join-Path $Scratch "render-$lang.html"
    $raw = Join-Path $Scratch "raw-$lang.png"
    if (Test-Path $raw) { Remove-Item $raw -Force }
    $url = 'file:///' + ($html -replace '\\', '/')
    $argList = @('--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--force-device-scale-factor=1', '--window-size=800,1400',
        "--user-data-dir=$profile", "--screenshot=$raw", $url)
    $p = Start-Process -FilePath $edge -ArgumentList $argList -PassThru -WindowStyle Hidden
    if (-not $p.WaitForExit(60000)) { try { $p.Kill() } catch {}; throw "Edge did not finish for $lang" }
    for ($i = 0; $i -lt 40 -and -not (Test-Path $raw); $i++) { Start-Sleep -Milliseconds 250 }
    if (-not (Test-Path $raw)) { throw "no screenshot for $lang" }
    $bmp = [System.Drawing.Bitmap]::FromFile($raw)
    # Frame = everything that is not magenta: height from the middle column, width from the middle row.
    $cx = [int]($bmp.Width / 2)
    $h = 0
    for ($y = $bmp.Height - 1; $y -ge 0; $y--) { if (-not (Is-Magenta $bmp.GetPixel($cx, $y))) { $h = $y + 1; break } }
    $cy = [int]($h / 2)
    $w = 0
    for ($x = $bmp.Width - 1; $x -ge 0; $x--) { if (-not (Is-Magenta $bmp.GetPixel($x, $cy))) { $w = $x + 1; break } }
    if ((Is-Magenta $bmp.GetPixel(0, $cy)) -or (Is-Magenta $bmp.GetPixel($cx, 0))) { $bmp.Dispose(); throw "frame does not start at 0,0 ($lang)" }
    $rect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
    # 32-bit alpha: the few magenta pixels left inside the rounded corners become transparent.
    $crop = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($crop)
    $g.DrawImage($bmp, 0, 0, $rect, [System.Drawing.GraphicsUnit]::Pixel)
    $g.Dispose()
    $corner = 24
    $right = $w - $corner
    $bottom = $h - $corner
    $corners = @(@(0, 0), @($right, 0), @(0, $bottom), @($right, $bottom))
    foreach ($c in $corners) {
        for ($yy = $c[1]; $yy -lt ($c[1] + $corner); $yy++) {
            for ($xx = $c[0]; $xx -lt ($c[0] + $corner); $xx++) {
                if (Is-Magenta $crop.GetPixel($xx, $yy)) { $crop.SetPixel($xx, $yy, [System.Drawing.Color]::Transparent) }
            }
        }
    }
    $out = Join-Path $RepoDir ('docs\assets\report' + $(if ($lang -eq 'tr') { '.tr' }) + '.png')
    $crop.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
    "{0}: frame {1}x{2} -> {3} ({4} bytes)" -f $lang, $w, $h, (Split-Path $out -Leaf), (Get-Item $out).Length
    $crop.Dispose(); $bmp.Dispose()
}
"done - check both pictures, update the alt texts in README.md / README.tr.md if the output changed, run npm test"
