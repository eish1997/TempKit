param([Parameter(Mandatory=$true)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$root = [IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $root) { throw 'Choose a new sample directory' }
[void][IO.Directory]::CreateDirectory($root)
$manifest = foreach ($sample in 'A','B','C') {
    $bitmap = [Drawing.Bitmap]::new(320,240)
    $g = [Drawing.Graphics]::FromImage($bitmap)
    $pen = [Drawing.Pen]::new([Drawing.Color]::SaddleBrown,2)
    try {
        switch ($sample) {
            'A' {
                $g.Clear([Drawing.Color]::BurlyWood)
                for ($y=-10; $y -lt 250; $y+=9) {
                    $g.DrawBezier($pen,-5,$y,105,($y-22),180,($y+28),325,$y)
                }
                $g.DrawEllipse($pen,162,116,74,14)
                $g.DrawEllipse($pen,173,120,42,6)
            }
            'B' {
                $g.Clear([Drawing.Color]::Firebrick)
                $pen.Color = [Drawing.Color]::Wheat
                $pen.Width = 4
                for ($row=0; $row -lt 8; $row++) {
                    $y=$row*32
                    $g.DrawLine($pen,0,$y,320,$y)
                    for ($x=(($row%2)*40); $x -lt 320; $x+=80) {
                        $g.DrawLine($pen,$x,$y,$x,($y+32))
                    }
                }
            }
            'C' {
                $g.Clear([Drawing.Color]::MidnightBlue)
                $g.FillEllipse([Drawing.Brushes]::Gold,100,60,120,120)
            }
        }
        # Independent random marker for blind visual verification by another client.
        $quadrant = Get-Random -Maximum 4
        $g.FillRectangle([Drawing.Brushes]::LimeGreen,(12+($quadrant%2)*268),(12+[Math]::Floor($quadrant/2)*188),28,28)
        $file = Join-Path $root "$sample.png"
        $bitmap.Save($file,[Drawing.Imaging.ImageFormat]::Png)
        [ordered]@{sample=$sample;sha256=(Get-FileHash -LiteralPath $file).Hash;markerQuadrant=@('top-left','top-right','bottom-left','bottom-right')[$quadrant]}
    } finally {
        $pen.Dispose()
        $g.Dispose()
        $bitmap.Dispose()
    }
}
$manifest | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'expected.json') -Encoding utf8
