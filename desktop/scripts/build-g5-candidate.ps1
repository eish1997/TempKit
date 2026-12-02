param([Parameter(Mandatory=$true)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$desktop=Split-Path $PSScriptRoot -Parent
$repo=Split-Path $desktop -Parent
$output=[IO.Path]::GetFullPath($OutputDirectory)
if(Test-Path -LiteralPath $output){throw 'Choose a new output directory'}
[void](New-Item -ItemType Directory -Path $output)
$inputs=@(Get-ChildItem -LiteralPath (Join-Path $desktop 'src-tauri/src'),(Join-Path $desktop 'src-tauri/capabilities'),(Join-Path $desktop 'src-tauri/icons') -File -Recurse)
$inputs+=@(Get-ChildItem -LiteralPath (Join-Path $desktop 'src-tauri') -File)
$assets=Get-Content -Raw -LiteralPath (Join-Path $desktop 'src-tauri/frontend-assets.json')|ConvertFrom-Json
foreach($group in $assets.psobject.Properties){
 foreach($asset in $group.Value){$inputs+=Get-Item -LiteralPath (Join-Path $desktop "ui/$asset")}
}
foreach($relative in 'package.json','package-lock.json','scripts/build-note-editor.mjs','scripts/desktop.cmd'){
 $inputs+=Get-Item -LiteralPath (Join-Path $desktop $relative)
}
function Manifest($files){
 $hashes=[ordered]@{}
 foreach($file in ($files|Sort-Object FullName -Unique)){
  $name=[IO.Path]::GetRelativePath($repo,$file.FullName).Replace('\','/')
  $hashes[$name]=(Get-FileHash -LiteralPath $file.FullName).Hash
 }
 return $hashes
}
$buildManifest=Join-Path $output 'build-source.json'
$before=Manifest $inputs
$before|ConvertTo-Json|Set-Content -LiteralPath $buildManifest -Encoding utf8
& (Join-Path $PSScriptRoot 'desktop.cmd') build
if($LASTEXITCODE -ne 0){throw 'Default candidate build failed'}
$after=Manifest $inputs
foreach($key in $before.Keys){if($before[$key] -ne $after[$key]){throw "Build input changed: $key"}}
$sources=$inputs+@(Get-ChildItem -LiteralPath (Join-Path $desktop 'ui/vendor/licenses') -File)
foreach($file in 'docs/quickgen/codex-trials.md','docs/quickgen/recovery.md','desktop/scripts/package-candidate.ps1','desktop/scripts/build-g5-candidate.ps1'){
 $sources+=Get-Item -LiteralPath (Join-Path $repo $file)
}
$manifest=Join-Path $output 'sources.json'
Manifest $sources|ConvertTo-Json|Set-Content -LiteralPath $manifest -Encoding utf8
$binary=Join-Path $desktop 'src-tauri/target/release/quickgen-desktop.exe'
$adapter=Join-Path (Split-Path $binary) 'tempkit-mcp.exe'
$result=& (Join-Path $PSScriptRoot 'package-candidate.ps1') -Stage codex-trials -ExecutablePath $binary -ExpectedSHA256 (Get-FileHash $binary).Hash -ExpectedAdapterSHA256 (Get-FileHash $adapter).Hash -BuildSourceManifest $buildManifest -SourceManifest $manifest -OutputDirectory $output
$result
Expand-Archive -LiteralPath $result.Archive -DestinationPath (Join-Path $output 'extracted')
