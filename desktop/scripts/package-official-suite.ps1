param(
 [Parameter(Mandatory=$true)][string]$CoreArchive,
 [Parameter(Mandatory=$true)][string]$CoreSHA256,
 [Parameter(Mandatory=$true)][string]$Packages,
 [Parameter(Mandatory=$true)][string]$OutputDirectory
)
$ErrorActionPreference='Stop'
$archive=(Resolve-Path -LiteralPath $CoreArchive).Path
$coreDigest=(Get-FileHash -LiteralPath $archive).Hash
if($coreDigest -ne $CoreSHA256){throw 'Core ZIP identity changed'}
$catalogFile=Join-Path $Packages 'official-tools.json'
$trusted=Join-Path $PSScriptRoot '../src-tauri/official-tools.json'
if((Get-FileHash -LiteralPath $trusted).Hash -ne (Get-FileHash -LiteralPath $catalogFile).Hash){throw 'Core and package catalogs differ'}
$catalog=Get-Content -Raw -Encoding UTF8 -LiteralPath $trusted|ConvertFrom-Json
$approved=@()
foreach($row in $catalog){
 $name=$row.id+'-'+$row.version+'-'+$row.sha256.Substring(0,12)+'.qgtool'
 $path=Join-Path $Packages $name
 if((Get-FileHash -LiteralPath $path).Hash -ne $row.sha256){throw 'Official package differs from approved bytes'}
 $approved+=@{id=$row.id;version=$row.version;hostApi=$row.hostApi;file=$name;sha256=$row.sha256;bytes=(Get-Item -LiteralPath $path).Length}
}
$dest=[IO.Path]::GetFullPath($OutputDirectory)
if(Test-Path -LiteralPath $dest){throw 'Preserve existing delivery directory'}
New-Item -ItemType Directory -Path $dest|Out-Null
Copy-Item -LiteralPath $archive -Destination $dest
$folder=Join-Path $dest 'QuickGen-Offline'
Expand-Archive -LiteralPath $archive -DestinationPath $folder
$core=@(Get-ChildItem -LiteralPath $folder -Directory)
if($core.Count -ne 1){throw 'Unexpected core archive layout'}
$meta=Get-Content -LiteralPath (Join-Path $core[0].FullName '构建信息.json') -Encoding UTF8 -Raw|ConvertFrom-Json
$exe=Join-Path $core[0].FullName 'QuickGen.exe'
if($meta.stage -ne 'tool-plugins' -or $meta.buildFeatures -ne 'default (desktop-diagnostics disabled)' -or (Get-FileHash -LiteralPath $exe).Hash -ne $meta.executableSHA256){throw 'Core is not the expected default executable'}
$toolFolder=New-Item -ItemType Directory -Path (Join-Path $core[0].FullName '官方工具')
foreach($row in $approved){
 Copy-Item -LiteralPath (Join-Path $Packages $row.file) -Destination $dest
 Copy-Item -LiteralPath (Join-Path $Packages $row.file) -Destination $toolFolder.FullName
}
$details=[ordered]@{product='QuickGen';hostApi=1;coreArchive=(Split-Path -Leaf $archive);coreSHA256=$coreDigest;executableSHA256=$meta.executableSHA256;tools=$approved}
$compat=Join-Path $dest '兼容清单.json'
$details|ConvertTo-Json -Depth 6|Set-Content -Encoding UTF8 -LiteralPath $compat
Copy-Item -LiteralPath $compat -Destination $toolFolder.FullName
$bundle=Join-Path $dest ('QuickGen-Offline-'+$meta.executableSHA256.Substring(0,12).ToLowerInvariant()+'.zip')
Compress-Archive -LiteralPath $core[0].FullName -DestinationPath $bundle
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip=[IO.Compression.ZipFile]::OpenRead($bundle)
try{
 foreach($item in @(@{file='QuickGen.exe';sha256=$meta.executableSHA256})+$approved){
  $rows=@($zip.Entries|Where-Object {$_.Name -eq $item.file})
  if($rows.Count -ne 1){throw ('Unexpected bundle entry: '+$item.file)}
  $stream=$rows[0].Open();$hasher=[Security.Cryptography.SHA256]::Create()
  try{$hash=[BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-','')}finally{$stream.Dispose();$hasher.Dispose()}
  if($hash -ne $item.sha256){throw ('Bundle hash mismatch: '+$item.file)}
 }
}finally{$zip.Dispose()}
$details['offlineArchive']=Split-Path -Leaf $bundle
$details['offlineBytes']=(Get-Item -LiteralPath $bundle).Length
$details['offlineSHA256']=(Get-FileHash -LiteralPath $bundle).Hash
$details|ConvertTo-Json -Depth 6|Set-Content -Encoding UTF8 -LiteralPath (Join-Path $dest '交付身份.json')
$details|ConvertTo-Json -Depth 6
