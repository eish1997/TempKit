param([Parameter(Mandatory=$true)][string]$ReleaseDirectory,[Parameter(Mandatory=$true)][string]$ExpectedExecutableSHA256,[Parameter(Mandatory=$true)][string]$PreviousSHA256,[string]$BackupRoot='',[Parameter(Mandatory=$true)][string]$ToolPackage,[Parameter(Mandatory=$true)][string]$ExpectedToolSHA256)
$ErrorActionPreference='Stop'
$project=Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$release=(Resolve-Path -LiteralPath $ReleaseDirectory).Path
$identity=Get-Content -LiteralPath (Join-Path $release 'release-identity.json') -Raw|ConvertFrom-Json
if($ExpectedExecutableSHA256 -ne $identity.installedExecutableSHA256){throw 'Expected installed identity must match the NSIS-marked executable, not the loose build'}
$installer=Join-Path $release $identity.installer
if((Get-FileHash -LiteralPath $installer).Hash -ne $identity.sha256){throw 'Installer identity differs'}
$daily=Join-Path $env:LOCALAPPDATA 'QuickGen/quickgen-desktop.exe'
$installedDirectory=Join-Path $env:LOCALAPPDATA 'QuickGen'
$installedExe=Join-Path $installedDirectory 'quickgen-desktop.exe'
if((Get-Item -LiteralPath $daily).VersionInfo.ProductVersion -ne $identity.version){throw 'Local build replacement must keep the product version'}
if((Get-FileHash -LiteralPath $daily).Hash -ne $PreviousSHA256){throw 'Daily identity changed'}
$running=@(Get-CimInstance Win32_Process|Where-Object {$_.Name -match '^(QuickGen|quickgen-desktop)\.exe$' -and $_.CommandLine -notmatch '--isolated-data'})
if($running.Count -gt 1 -or ($running.Count -eq 1 -and $running[0].ExecutablePath -ne $daily)){throw 'Expected only the verified daily instance, or an already closed application'}
$owned=$null
if($running.Count -eq 1){$owned=Get-Process -Id $running[0].ProcessId;$null=$owned.Handle}
$helper=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'test-rich-desktop.ps1') -Raw
$match=[regex]::Match($helper,"(?s)Add-Type -TypeDefinition @'\r?\n(.*?)\r?\n'@")
if(!$match.Success){throw 'Native helper missing'}
Add-Type -TypeDefinition $match.Groups[1].Value
$windows=@()
if($owned){$windows=@([RichTestDesktop]::Windows([IntPtr]::Zero,$owned.Id)|Where-Object {$_.title -eq 'TempKit'});if($windows.Count -ne 1){throw 'Main window identity ambiguous'}}
if(!$BackupRoot){$BackupRoot=Join-Path $project 'desktop/evidence/auto-update'}
$backup=Join-Path ([IO.Path]::GetFullPath($BackupRoot)) ('local-build-installed-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $backup|Out-Null
Copy-Item -LiteralPath $daily -Destination (Join-Path $backup 'quickgen-desktop-old.exe')
if((Get-FileHash -LiteralPath (Join-Path $backup 'quickgen-desktop-old.exe')).Hash -ne $PreviousSHA256){throw 'Old executable backup differs'}
$oldUninstaller=Join-Path $installedDirectory 'uninstall.exe'
Copy-Item -LiteralPath $oldUninstaller -Destination (Join-Path $backup 'uninstall-old.exe')
if((Get-FileHash -LiteralPath (Join-Path $backup 'uninstall-old.exe')).Hash -ne (Get-FileHash -LiteralPath $oldUninstaller).Hash){throw 'Old uninstaller backup differs'}
$shortcut=Join-Path ([Environment]::GetFolderPath('Desktop')) 'TempKit.lnk'
if(Test-Path -LiteralPath $shortcut){Copy-Item -LiteralPath $shortcut -Destination (Join-Path $backup 'TempKit-old.lnk')}
$result=[ordered]@{oldPid=$owned.Id;oldSHA256=$PreviousSHA256;newSHA256=$ExpectedExecutableSHA256;installerSHA256=$identity.sha256;backup=$backup;productionMigration=$false;status='closing'}
if(Get-NetTCPConnection -State Listen -LocalPort 19349 -ErrorAction SilentlyContinue){throw 'Temporary inspection port occupied'}
$setup=$null;$started=$null
try{
 if($owned){
  [RichTestDesktop]::CloseMain($windows[0].handle,$owned.Id)
  if(!$owned.WaitForExit(30000) -or $owned.ExitCode -ne 0){throw 'Normal save/exit failed; no force or install'}
  $result.oldExitCode=$owned.ExitCode
 }else{$result.alreadyClosed=$true}
 $profiles=@((Join-Path $env:APPDATA 'com.quickgen.desktop'),(Join-Path $env:LOCALAPPDATA 'com.quickgen.desktop'))
 $until=[DateTime]::UtcNow.AddSeconds(30)
 do{
  $profileUsers=@(Get-CimInstance Win32_Process|Where-Object {$candidateProcess=$_;$candidateProcess.Name -eq 'msedgewebview2.exe' -and $candidateProcess.CommandLine -and @($profiles|Where-Object {$candidateProcess.CommandLine.IndexOf($_,[StringComparison]::OrdinalIgnoreCase)-ge 0}).Count})
  if(!$profileUsers.Count){break};Start-Sleep -Milliseconds 250
 }while([DateTime]::UtcNow -lt $until)
 if($profileUsers.Count){throw 'Production profile still open; not installing'}
 $dataBackup=((& (Join-Path $PSScriptRoot 'backup-before-migration.ps1') -DestinationRoot $backup) -join "`n")|ConvertFrom-Json
 if(!$dataBackup.verified){throw 'Full backup verification failed'}
 $result.dataBackup=$dataBackup.directory;$result.backedUpFiles=$dataBackup.fileCount
 if(@(Get-CimInstance Win32_Process|Where-Object {$_.Name -match '^(QuickGen|quickgen-desktop)\.exe$' -and $_.CommandLine -notmatch '--isolated-data'}).Count){throw 'Another production instance started; no installation'}
 $setup=Start-Process -FilePath $installer -ArgumentList @('/S','/UPDATE') -WindowStyle Hidden -PassThru
 $null=$setup.Handle
 if(!$setup.WaitForExit(120000)){throw 'Installer still running; retained for investigation, not killed'}
 $result.installerExitCode=$setup.ExitCode
 if($setup.ExitCode -ne 0){throw 'Installer failed; old portable executable retained'}
 if((Get-FileHash -LiteralPath $installedExe).Hash -ne $ExpectedExecutableSHA256){throw 'Installed executable differs from accepted candidate'}
 if(!(Test-Path -LiteralPath (Join-Path $installedDirectory 'uninstall.exe'))){throw 'Official uninstaller missing'}
 $manifest=Get-Content -LiteralPath (Join-Path $dataBackup.directory 'manifest.json') -Raw|ConvertFrom-Json
 foreach($record in $manifest.files){
  $source=Join-Path $manifest.sources.($record.root) $record.relative
  if((Get-FileHash -LiteralPath $source).Hash -ne $record.sha256){throw 'Installer changed existing application data'}
 }
 $result.allDataUnchangedByInstall=$true
 $registration=Get-ItemProperty 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/TempKit'
 if($registration.DisplayName -ne 'TempKit' -or (Test-Path 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/QuickGen')){throw 'Product registration rename incomplete'}
 $shell=New-Object -ComObject WScript.Shell
 foreach($folder in @([Environment]::GetFolderPath('Desktop'),[Environment]::GetFolderPath('Programs'))){
  $oldLink=Join-Path $folder 'QuickGen.lnk';$newLink=Join-Path $folder 'TempKit.lnk'
  if(Test-Path -LiteralPath $oldLink){if($shell.CreateShortcut($oldLink).TargetPath -eq $installedExe){throw 'Legacy shortcut still points at this application'}}
  if(Test-Path -LiteralPath $newLink){if($shell.CreateShortcut($newLink).TargetPath -ne $installedExe){throw 'New shortcut target mismatch'}}
 }
 $result.registrationRenamed=$true
 $result.installedPath=$installedExe;$result.version=(Get-Item -LiteralPath $installedExe).VersionInfo.ProductVersion
 $priorBrowserArgs=$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
 try{$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=19349'
  $started=Start-Process -FilePath $installedExe -ArgumentList '--local-tool-builds' -WorkingDirectory $installedDirectory -WindowStyle Hidden -PassThru
 }finally{$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$priorBrowserArgs}
 $result.newPid=$started.Id
 $until=[DateTime]::UtcNow.AddSeconds(30)
 do{Start-Sleep -Milliseconds 250;$visible=@([RichTestDesktop]::Windows([IntPtr]::Zero,$started.Id)|Where-Object {$_.visible -and $_.title -eq 'TempKit'})}while(!$visible.Count -and !$started.HasExited -and [DateTime]::UtcNow -lt $until)
 if(!$visible.Count){throw 'Installed application main window not observed'}
 node (Join-Path $PSScriptRoot 'install-local-tool-build.cjs') $backup 19349 $ToolPackage $ExpectedToolSHA256
 $updateExit=$LASTEXITCODE
 $null=$started.Handle
 [RichTestDesktop]::CloseMain($visible[0].handle,$started.Id)
 if(!$started.WaitForExit(30000) -or $started.ExitCode -ne 0){throw 'Package update session did not close normally; no force'}
 $result.updateSessionExitCode=$started.ExitCode
 $until=[DateTime]::UtcNow.AddSeconds(30)
 do{Start-Sleep -Milliseconds 250;$debugOpen=Get-NetTCPConnection -State Listen -LocalPort 19349 -ErrorAction SilentlyContinue}while($debugOpen -and [DateTime]::UtcNow -lt $until)
 if($debugOpen){throw 'Temporary WebView inspection port did not close'}
 $started=Start-Process -FilePath $installedExe -WorkingDirectory $installedDirectory -WindowStyle Hidden -PassThru
 $result.newPid=$started.Id;$result.temporaryDebugPortClosed=$true;$result.toolBuildExitCode=$updateExit
 $until=[DateTime]::UtcNow.AddSeconds(30)
 do{Start-Sleep -Milliseconds 250;$visible=@([RichTestDesktop]::Windows([IntPtr]::Zero,$started.Id)|Where-Object {$_.visible -and $_.title -eq 'TempKit'})}while(!$visible.Count -and !$started.HasExited -and [DateTime]::UtcNow -lt $until)
 if(!$visible.Count){throw 'Final normal main window was not observed'}
 if($updateExit -ne 0){throw 'Local tool build replacement failed; normal application restarted, inspect retained evidence'}
 $result.windows=$visible;$result.oldExecutableBackupPreserved=((Get-FileHash -LiteralPath (Join-Path $backup 'quickgen-desktop-old.exe')).Hash -eq $PreviousSHA256)
 $result.status='installed-and-restarted'
 $result|ConvertTo-Json -Depth 6
}catch{
 $result.status='failed';$result.error=$_.Exception.Message

 throw
}finally{$result|ConvertTo-Json -Depth 7|Set-Content -LiteralPath (Join-Path $backup 'installation-result.json') -Encoding utf8}
