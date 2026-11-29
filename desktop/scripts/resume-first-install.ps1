param([Parameter(Mandatory=$true)][string]$BackupDirectory,[Parameter(Mandatory=$true)][string]$ReleaseDirectory)
$ErrorActionPreference='Stop'
$backup=(Resolve-Path -LiteralPath $BackupDirectory).Path
$prior=Get-Content -LiteralPath (Join-Path $backup 'installation-result.json') -Raw|ConvertFrom-Json
if($prior.installerExitCode -ne 0 -or $prior.status -ne 'failed' -or $prior.error -ne 'Installed executable differs from accepted candidate'){throw 'Only the recorded bundle-marker verification case can resume'}
$release=Get-Content -LiteralPath (Join-Path $ReleaseDirectory 'release-identity.json') -Raw|ConvertFrom-Json
$exe=Join-Path $env:LOCALAPPDATA 'QuickGen/quickgen-desktop.exe'
if((Get-FileHash -LiteralPath $exe).Hash -ne $release.installedExecutableSHA256 -or $prior.installerSHA256 -ne $release.sha256){throw 'Installed or installer identity changed'}
if(@(Get-CimInstance Win32_Process|Where-Object {$_.Name -match '^(QuickGen|quickgen-desktop)\.exe$' -and $_.CommandLine -notmatch '--isolated-data'}).Count){throw 'Production instance already running'}
$manifest=Get-Content -LiteralPath (Join-Path $prior.dataBackup 'manifest.json') -Raw|ConvertFrom-Json
foreach($record in $manifest.files){if((Get-FileHash -LiteralPath (Join-Path $manifest.sources.($record.root) $record.relative)).Hash -ne $record.sha256){throw 'Original data changed before startup'}}
$helper=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'test-rich-desktop.ps1') -Raw
$match=[regex]::Match($helper,"(?s)Add-Type -TypeDefinition @'\r?\n(.*?)\r?\n'@")
if(!$match.Success){throw 'Native helper missing'}
Add-Type -TypeDefinition $match.Groups[1].Value
$started=Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe -Parent) -WindowStyle Hidden -PassThru
$result=[ordered]@{version=$release.version;exe=$exe;sha256=$release.installedExecutableSHA256;installerSHA256=$release.sha256;pid=$started.Id;backup=$backup;dataBackup=$prior.dataBackup;dataFilesVerified=$manifest.files.Count;allDataUnchangedByInstall=$true;status='starting';bundleMarkerDifferenceVerified=$true}
try{
 $until=[DateTime]::UtcNow.AddSeconds(30)
 do{Start-Sleep -Milliseconds 250;$windows=@([RichTestDesktop]::Windows([IntPtr]::Zero,$started.Id)|Where-Object {$_.visible -and $_.title -eq 'QuickGen'})}while(!$windows.Count -and !$started.HasExited -and [DateTime]::UtcNow -lt $until)
 if(!$windows.Count){throw 'Installed native window not observed'}
 $result.windows=$windows;$result.status='installed-and-started'
 $cfg=Join-Path $env:APPDATA 'com.quickgen.desktop/config.json'
 $record=$manifest.files|Where-Object {$_.root -eq 'roaming' -and $_.relative -eq 'config.json'}
 $result.configUnchangedAfterStartup=($record -and (Get-FileHash -LiteralPath $cfg).Hash -eq $record.sha256)
 $result|ConvertTo-Json -Depth 5
}catch{$result.status='failed';$result.error=$_.Exception.Message;throw}
finally{$result|ConvertTo-Json -Depth 7|Set-Content -LiteralPath (Join-Path $backup 'installed-start-result.json') -Encoding utf8}
