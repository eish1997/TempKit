param([string]$TargetDirectory)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$target=Join-Path $root 'src-tauri/target/diagnostics'
if($TargetDirectory){
 if(![IO.Path]::IsPathRooted($TargetDirectory)){throw 'Absolute diagnostic target directory required'}
 $target=[IO.Path]::GetFullPath($TargetDirectory)
}
$previousTarget=$env:CARGO_TARGET_DIR
try {
 $env:CARGO_TARGET_DIR=$target
 & (Join-Path $PSScriptRoot 'desktop.cmd') build -- --features desktop-diagnostics
 if($LASTEXITCODE -ne 0){throw 'Diagnostic build failed'}
} finally {$env:CARGO_TARGET_DIR=$previousTarget}
