param([Parameter(Mandatory=$true)][string]$Old,[Parameter(Mandatory=$true)][string]$New,[Parameter(Mandatory=$true)][string]$Sample,[int]$Port=19382)
$ErrorActionPreference='Stop'
$oldDir=(Resolve-Path -LiteralPath $Old).Path
$newDir=(Resolve-Path -LiteralPath $New).Path
$desktop=Split-Path $PSScriptRoot -Parent
$workspace=New-Item -ItemType Directory -Path (Join-Path $desktop ('dist/g5-switch-'+[guid]::NewGuid().ToString('N')))
$hostPath=Join-Path $workspace.FullName 'quickgen-desktop.exe'
$adapterPath=Join-Path $workspace.FullName 'tempkit-mcp.exe'
$registration="mcp_servers.tempkit.command='"+$adapterPath+"'"
$records=@()
foreach($step in 'old','mismatch','new','rollback'){
 if(@(Get-Process -Name quickgen-desktop,tempkit-mcp -ErrorAction SilentlyContinue|Where-Object {$_.Path -in $hostPath,$adapterPath}).Count){throw 'Test process still running; switch aborted'}
 $hostSource=if($step -eq 'new'){$newDir}else{$oldDir}
 $adapterSource=if($step -in 'mismatch','new'){$newDir}else{$oldDir}
 Copy-Item -LiteralPath (Join-Path $hostSource 'quickgen-desktop.exe') -Destination $hostPath -Force
 Copy-Item -LiteralPath (Join-Path $adapterSource 'tempkit-mcp.exe') -Destination $adapterPath -Force
 $identity=(Get-FileHash -LiteralPath $hostPath).Hash
 $config=(& codex -c $registration mcp get tempkit --json)|ConvertFrom-Json
 if($config.transport.command -ne $adapterPath){throw 'Registration path did not survive switch'}
 & (Join-Path $PSScriptRoot 'test-g5-selection-native.ps1') -Exe $hostPath -ExpectedSHA256 $identity -Sample $Sample -Port $Port -Mismatch:($step -eq 'mismatch')
 $records+=@{step=$step;host=$identity;adapter=(Get-FileHash -LiteralPath $adapterPath).Hash;registration=$config.transport.command}
 $records|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $workspace.FullName 'switch-evidence.json') -Encoding utf8
}
Write-Output $workspace.FullName
