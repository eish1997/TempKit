param([Parameter(Mandatory=$true)][string]$Installer,[Parameter(Mandatory=$true)][string]$ExecutablePath,[Parameter(Mandatory=$true)][string]$SourceManifest,[Parameter(Mandatory=$true)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$project=Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$config=Get-Content (Join-Path $project 'desktop/src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json
$version=$config.version
if($version -notmatch '^\d+\.\d+\.\d+$'){throw 'Stable version required'}
$binary=(Resolve-Path -LiteralPath $Installer).Path
$executable=(Resolve-Path -LiteralPath $ExecutablePath).Path
$exeBytes=[IO.File]::ReadAllBytes($executable)
$marker='__TAURI_BUNDLE_TYPE_VAR_UNK'
$text=[Text.Encoding]::ASCII.GetString($exeBytes)
$markerIndex=$text.IndexOf($marker,[StringComparison]::Ordinal)
if($markerIndex -lt 0 -or $text.IndexOf($marker,$markerIndex+1,[StringComparison]::Ordinal) -ge 0){throw 'Expected one unpatched Tauri bundle marker'}
# Official Tauri bundler substitutes UNK -> NSS inside NSIS, then restores the loose exe.
# Pin both identities; never silently accept an arbitrary three-byte difference.
$installedBytes=$exeBytes.Clone()
[Array]::Copy([Text.Encoding]::ASCII.GetBytes('NSS'),0,$installedBytes,$markerIndex+$marker.Length-3,3)
$installedHash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($installedBytes))
if(!(Test-Path -LiteralPath ($binary+'.sig'))){throw 'Signed updater artifact required'}
$signature=(Get-Content -LiteralPath ($binary+'.sig') -Raw).Trim()
$decoded=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($signature))
if($decoded -notmatch ('(?m)^trusted comment:.*\tversion:'+ [regex]::Escape($version) +'\r?$')){throw 'Signature must be bound to this version'}
$manifest=Get-Content -LiteralPath $SourceManifest -Raw | ConvertFrom-Json
foreach($entry in $manifest.PSObject.Properties){
 $source=[IO.Path]::GetFullPath((Join-Path $project $entry.Name))
 if(!$source.StartsWith($project+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Source path escaped project'}
 if((Get-FileHash -LiteralPath $source).Hash -ne $entry.Value){throw ('Build input changed: '+$entry.Name)}
}
$output=[IO.Path]::GetFullPath($OutputDirectory)
if(Test-Path -LiteralPath $output){throw 'Use a new release output; preserve existing release artifacts'}
New-Item -ItemType Directory -Path $output | Out-Null
$name=Split-Path $binary -Leaf
Copy-Item -LiteralPath $binary -Destination (Join-Path $output $name)
Copy-Item -LiteralPath ($binary+'.sig') -Destination (Join-Path $output ($name+'.sig'))
$notes='TempKit 安装版；后台检查并下载签名更新，由用户点击后完成保存、备份和重启。沿用已有便签、画板和工具数据。'
$feed=[ordered]@{version=$version;notes=$notes;pub_date=[DateTime]::UtcNow.ToString('o');platforms=@{'windows-x86_64'=@{signature=$signature;url=('https://github.com/eish1997/TempKit/releases/download/v'+$version+'/'+[Uri]::EscapeDataString($name))}}}
$feed|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $output 'latest.json') -Encoding utf8NoBOM
$hash=(Get-FileHash -LiteralPath $binary).Hash
[ordered]@{version=$version;installer=$name;sha256=$hash;buildExecutableSHA256=(Get-FileHash -LiteralPath $executable).Hash;installedExecutableSHA256=$installedHash;bundleMarker='UNK -> NSS';sourceHashes=$manifest;publicKey=$config.plugins.updater.pubkey;published=$false}|ConvertTo-Json -Depth 6|Set-Content -LiteralPath (Join-Path $output 'release-identity.json') -Encoding utf8NoBOM
"$hash  $name"|Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS.txt') -Encoding ascii
@"
# TempKit $version

$notes

- 当前用户安装，无需改动原数据目录。
- 更新下载完成后由用户点击重启；保存失败保持原应用可用。
- 重启会清空临时画笔，便签和画板先保存。
- 包已签名并绑定版本；自动更新源：本仓库 Release 的 latest.json。
- 不在升级时安装、停用或重新排序用户插件；Arke 更新仍由上游负责。

发布前需核对：签名验证、最终源码/安装包身份、原生安装/恢复、发布授权。不要上传本机签名私钥。
"@ | Set-Content -LiteralPath (Join-Path $output 'RELEASE.md') -Encoding utf8NoBOM
[pscustomobject]@{Version=$version;InstallerSHA256=$hash;Output=$output;Published=$false}
