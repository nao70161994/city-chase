# Draws the app icons into icons/. Run on Windows: powershell -ExecutionPolicy Bypass -File tools/make-icons.ps1
Add-Type -AssemblyName System.Drawing

$outDir = Join-Path (Resolve-Path (Join-Path $PSScriptRoot '..')).Path 'icons'
New-Item -ItemType Directory -Force $outDir | Out-Null

function New-Icon([int]$size, [string]$name, [double]$pad) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.ColorTranslator]::FromHtml('#1f2933'))

  # Station layout in a 0..1 square, shrunk by the padding (for maskable icons).
  $pt = { param($x, $y) New-Object System.Drawing.PointF (($pad + $x * (1 - 2 * $pad)) * $size), (($pad + $y * (1 - 2 * $pad)) * $size) }
  $a = & $pt 0.20 0.26; $b = & $pt 0.62 0.18; $c = & $pt 0.80 0.52
  $d = & $pt 0.50 0.78; $e = & $pt 0.18 0.66; $m = & $pt 0.46 0.46
  $unit = $size * (1 - 2 * $pad)

  $metro = New-Object System.Drawing.Pen ([System.Drawing.ColorTranslator]::FromHtml('#d6336c')), ($unit * 0.075)
  $bus = New-Object System.Drawing.Pen ([System.Drawing.ColorTranslator]::FromHtml('#2e9e4f')), ($unit * 0.05)
  $taxi = New-Object System.Drawing.Pen ([System.Drawing.ColorTranslator]::FromHtml('#d9a400')), ($unit * 0.028)
  foreach ($p in @($metro, $bus, $taxi)) { $p.StartCap = 'Round'; $p.EndCap = 'Round' }

  $g.DrawLine($metro, $a, $c)
  $g.DrawLine($bus, $e, $b)
  $g.DrawLine($bus, $m, $d)
  foreach ($pair in @(@($a, $b), @($b, $c), @($c, $d), @($d, $e), @($e, $a), @($a, $m), @($m, $c))) {
    $g.DrawLine($taxi, $pair[0], $pair[1])
  }

  $white = [System.Drawing.Brushes]::White
  $ring = New-Object System.Drawing.Pen ([System.Drawing.ColorTranslator]::FromHtml('#7b8794')), ($unit * 0.012)
  $r = $unit * 0.055
  foreach ($p in @($a, $b, $c, $d, $e)) {
    $g.FillEllipse($white, $p.X - $r, $p.Y - $r, 2 * $r, 2 * $r)
    $g.DrawEllipse($ring, $p.X - $r, $p.Y - $r, 2 * $r, 2 * $r)
  }

  # The fugitive in the middle.
  $rx = $unit * 0.12
  $dark = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#111827'))
  $edge = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), ($unit * 0.022)
  $g.FillEllipse($dark, $m.X - $rx, $m.Y - $rx, 2 * $rx, 2 * $rx)
  $g.DrawEllipse($edge, $m.X - $rx, $m.Y - $rx, 2 * $rx, 2 * $rx)
  $cross = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), ($unit * 0.035)
  $cross.StartCap = 'Round'; $cross.EndCap = 'Round'
  $k = $rx * 0.45
  $g.DrawLine($cross, $m.X - $k, $m.Y - $k, $m.X + $k, $m.Y + $k)
  $g.DrawLine($cross, $m.X - $k, $m.Y + $k, $m.X + $k, $m.Y - $k)

  $g.Dispose()
  $bmp.Save((Join-Path $outDir $name), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

New-Icon 192 'icon-192.png' 0.06
New-Icon 512 'icon-512.png' 0.06
New-Icon 512 'icon-maskable-512.png' 0.18
New-Icon 180 'apple-touch-icon.png' 0.06
Get-ChildItem $outDir | Select-Object Name, Length
