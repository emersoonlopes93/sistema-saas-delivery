param(
  [string]$OutputPath = (Join-Path (Resolve-Path (Join-Path $PSScriptRoot '..')).Path 'assets\pedehub-printer.ico')
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

function New-PrinterBitmap {
  param([int]$Size)

  $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)

    $s = [float]$Size
    $pad = $s * 0.04
    $bgSize = $s - ($pad * 2)
    $radius = $bgSize * 0.22

    # Rounded square PedeHub Orange background (#F97316 -> #EA580C)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $radius * 2
    $path.AddArc($pad, $pad, $d, $d, 180, 90)
    $path.AddArc($pad + $bgSize - $d, $pad, $d, $d, 270, 90)
    $path.AddArc($pad + $bgSize - $d, $pad + $bgSize - $d, $d, $d, 0, 90)
    $path.AddArc($pad, $pad + $bgSize - $d, $d, $d, 90, 90)
    $path.CloseFigure()

    $rect = New-Object System.Drawing.RectangleF($pad, $pad, $bgSize, $bgSize)
    $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
      $rect,
      [System.Drawing.Color]::FromArgb(255, 251, 146, 60),
      [System.Drawing.Color]::FromArgb(255, 234, 88, 12),
      90.0
    )
    $g.FillPath($grad, $path)
    $grad.Dispose()
    $path.Dispose()

    $whiteBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $darkBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 24, 24, 27))
    $accentBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 254, 215, 170))

    # Top paper feed
    $g.FillRectangle($whiteBrush, ($s * 0.30), ($s * 0.17), ($s * 0.40), ($s * 0.16))

    # Printer body (rounded rect)
    $bodyPath = New-Object System.Drawing.Drawing2D.GraphicsPath
    $bx = $s * 0.17; $by = $s * 0.32; $bw = $s * 0.66; $bh = $s * 0.34; $br = $s * 0.08
    $bd = $br * 2
    $bodyPath.AddArc($bx, $by, $bd, $bd, 180, 90)
    $bodyPath.AddArc($bx + $bw - $bd, $by, $bd, $bd, 270, 90)
    $bodyPath.AddArc($bx + $bw - $bd, $by + $bh - $bd, $bd, $bd, 0, 90)
    $bodyPath.AddArc($bx, $by + $bh - $bd, $bd, $bd, 90, 90)
    $bodyPath.CloseFigure()
    $g.FillPath($whiteBrush, $bodyPath)
    $bodyPath.Dispose()

    # Printer status LED on body
    if ($Size -ge 24) {
      $g.FillEllipse($accentBrush, ($s * 0.70), ($s * 0.39), ($s * 0.07), ($s * 0.07))
    }

    # Dark output slot
    $g.FillRectangle($darkBrush, ($s * 0.25), ($s * 0.51), ($s * 0.50), ($s * 0.10))

    # Bottom receipt paper
    $g.FillRectangle($whiteBrush, ($s * 0.30), ($s * 0.55), ($s * 0.40), ($s * 0.28))

    # Receipt lines
    if ($Size -ge 24) {
      $lineBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 234, 88, 12))
      $g.FillRectangle($lineBrush, ($s * 0.36), ($s * 0.63), ($s * 0.28), [Math]::Max(1.0, $s * 0.045))
      $g.FillRectangle($lineBrush, ($s * 0.36), ($s * 0.72), ($s * 0.20), [Math]::Max(1.0, $s * 0.045))
      $lineBrush.Dispose()
    }

    $whiteBrush.Dispose()
    $darkBrush.Dispose()
    $accentBrush.Dispose()
  } finally {
    $g.Dispose()
  }
  return $bmp
}

$outDir = Split-Path -Parent $OutputPath
New-Item -ItemType Directory -Path $outDir -Force | Out-Null

$sizes = @(16, 24, 32, 48, 64, 256)
$pngStreams = @()
try {
  foreach ($sz in $sizes) {
    $bmp = New-PrinterBitmap -Size $sz
    try {
      $ms = New-Object System.IO.MemoryStream
      $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      $pngStreams += [pscustomobject]@{ Size = $sz; Bytes = $ms.ToArray() }
      $ms.Dispose()
    } finally {
      $bmp.Dispose()
    }
  }

  $fs = [System.IO.File]::Open($OutputPath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write)
  $bw = New-Object System.IO.BinaryWriter($fs)
  try {
    # ICONDIR header: Reserved (2), Type=1 (2), Count (2)
    $bw.Write([UInt16]0)
    $bw.Write([UInt16]1)
    $bw.Write([UInt16]$pngStreams.Count)

    $offset = 6 + (16 * $pngStreams.Count)
    foreach ($entry in $pngStreams) {
      $dimByte = if ($entry.Size -ge 256) { [byte]0 } else { [byte]$entry.Size }
      $bw.Write($dimByte)            # bWidth
      $bw.Write($dimByte)            # bHeight
      $bw.Write([byte]0)             # bColorCount
      $bw.Write([byte]0)             # bReserved
      $bw.Write([UInt16]1)           # wPlanes
      $bw.Write([UInt16]32)          # wBitCount
      $bw.Write([UInt32]$entry.Bytes.Length)
      $bw.Write([UInt32]$offset)
      $offset += $entry.Bytes.Length
    }

    foreach ($entry in $pngStreams) {
      $bw.Write($entry.Bytes)
    }
  } finally {
    $bw.Dispose()
    $fs.Dispose()
  }
} finally {
  # handled
}

Write-Output ("Icone ICO multi-resolucao gerado: {0} ({1} bytes)" -f $OutputPath, (Get-Item $OutputPath).Length)
