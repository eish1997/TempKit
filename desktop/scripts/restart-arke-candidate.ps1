param([Parameter(Mandatory=$true)][string]$Candidate,[string]$ExpectedSHA256='EC8FE5E48EF285AC85A29CFE5D954FEC75CFBA73D5C1498216E6E9332E5ABFD0',[string]$PreviousSHA256='F60ACCA653AC34CD6ADAC08D8E9D22843A67A85530FD15EC54CA8B6DC8DF6AFC',[string]$InkPackage)
$ErrorActionPreference='Stop'
$project=Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$daily=Join-Path $project 'desktop/src-tauri/target/release/quickgen-desktop.exe'
$source=(Resolve-Path -LiteralPath $Candidate).Path
$expected=$ExpectedSHA256
$previous=$PreviousSHA256
if($InkPackage){
 $InkPackage=(Resolve-Path -LiteralPath $InkPackage).Path
 if(Get-NetTCPConnection -State Listen -LocalPort 19349 -ErrorAction SilentlyContinue){throw 'Temporary update port is occupied'}
}
if((Get-FileHash -LiteralPath $source).Hash -ne $expected -or (Get-FileHash -LiteralPath $daily).Hash -ne $previous){throw 'Candidate or current daily identity changed'}
$running=@(Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -eq $daily})
if($running.Count -ne 1 -or $running[0].CommandLine -match '--isolated-data'){throw 'Expected one verified daily instance'}
$owned=Get-Process -Id $running[0].ProcessId
$null=$owned.Handle
$helper=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'test-rich-desktop.ps1') -Raw
$match=[regex]::Match($helper,"(?s)Add-Type -TypeDefinition @'\r?\n(.*?)\r?\n'@")
if(!$match.Success){throw 'Native window helper unavailable'}
Add-Type -TypeDefinition $match.Groups[1].Value
$windows=@([RichTestDesktop]::Windows([IntPtr]::Zero,$owned.Id)|Where-Object {$_.title -eq 'QuickGen'})
if($windows.Count -ne 1){throw 'Daily main window identity is ambiguous'}
$backup=Join-Path $project ('desktop/evidence/tool-plugins/arke/daily-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $backup | Out-Null
Copy-Item -LiteralPath $daily -Destination (Join-Path $backup 'quickgen-desktop-old.exe')
if((Get-FileHash -LiteralPath (Join-Path $backup 'quickgen-desktop-old.exe')).Hash -ne $previous){throw 'Old executable backup failed'}
$result=[ordered]@{oldPid=$owned.Id;oldSHA256=$previous;newSHA256=$expected;backup=$backup;status='closing';productionMigration=$false}
try{
 [RichTestDesktop]::CloseMain($windows[0].handle,$owned.Id)
 if(!$owned.WaitForExit(30000)){throw 'Save barrier or normal exit did not finish; no force or replacement performed'}
 $result.oldExitCode=$owned.ExitCode
 if($owned.ExitCode -ne 0){throw 'Old instance did not exit successfully'}
 # WebView child processes can outlive the host briefly. Wait for the same
 # profile used by the backup guard to close; never kill a process or copy an
 # open profile. The guard still checks again immediately before the backup.
 $profiles=@((Join-Path $env:APPDATA 'com.quickgen.desktop'),(Join-Path $env:LOCALAPPDATA 'com.quickgen.desktop'))
 $settleUntil=[DateTime]::UtcNow.AddSeconds(30)
 do{
  $profileUsers=@(Get-CimInstance Win32_Process | Where-Object {
   $candidateProcess=$_
   $candidateProcess.Name -eq 'msedgewebview2.exe' -and $candidateProcess.CommandLine -and
    @($profiles | Where-Object {$candidateProcess.CommandLine.IndexOf($_,[StringComparison]::OrdinalIgnoreCase)-ge 0}).Count
  })
  if(!$profileUsers.Count){break}
  Start-Sleep -Milliseconds 250
 }while([DateTime]::UtcNow -lt $settleUntil)
 if($profileUsers.Count){throw 'Production WebView profile did not close normally; no replacement performed'}
 $result.webviewProfileClosed=$true
 $backupText=& (Join-Path $PSScriptRoot 'backup-before-migration.ps1') -DestinationRoot $backup
 $dataBackup=($backupText -join "`n")|ConvertFrom-Json
 if(!$dataBackup.verified){throw 'Data backup was not verified'}
 $result.dataBackup=$dataBackup.directory;$result.backedUpFiles=$dataBackup.fileCount
 if(@(Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -eq $daily}).Count){throw 'Another daily instance started; refusing replacement'}
 Copy-Item -LiteralPath $source -Destination $daily
 if((Get-FileHash -LiteralPath $daily).Hash -ne $expected){throw 'Daily executable copy differs'}
 $browserArgsBefore=$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
 try{
  if($InkPackage){$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=19349'}
  $started=Start-Process -FilePath $daily -WorkingDirectory (Split-Path $daily -Parent) -WindowStyle Hidden -PassThru
 }finally{$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$browserArgsBefore}
 $result.newPid=$started.Id
 $until=[DateTime]::UtcNow.AddSeconds(30)
 do{
  Start-Sleep -Milliseconds 250
  if($started.HasExited){throw 'New daily instance exited during startup'}
  $visible=@([RichTestDesktop]::Windows([IntPtr]::Zero,$started.Id)|Where-Object {$_.visible -and $_.title -eq 'QuickGen'})
 }while(!$visible.Count -and [DateTime]::UtcNow -lt $until)
 if(!$visible.Count){throw 'New daily native main window was not observed'}
 if($InkPackage){
  node (Join-Path $PSScriptRoot 'install-ink-package.cjs') $backup 19349 $InkPackage
  $updateExit=$LASTEXITCODE
  # The update session must end normally so the delivered daily process does
  # not keep a debug endpoint. Never force a failed save barrier to exit.
  $null=$started.Handle
  [RichTestDesktop]::CloseMain($visible[0].handle,$started.Id)
  if(!$started.WaitForExit(30000) -or $started.ExitCode -ne 0){throw 'Package update session did not close normally'}
  $until=[DateTime]::UtcNow.AddSeconds(30)
  do{Start-Sleep -Milliseconds 250;$debugOpen=Get-NetTCPConnection -State Listen -LocalPort 19349 -ErrorAction SilentlyContinue}while($debugOpen -and [DateTime]::UtcNow -lt $until)
  if($debugOpen){throw 'Package update WebView did not close normally'}
  $started=Start-Process -FilePath $daily -WorkingDirectory (Split-Path $daily -Parent) -WindowStyle Hidden -PassThru
  $result.newPid=$started.Id
  $until=[DateTime]::UtcNow.AddSeconds(30)
  do{Start-Sleep -Milliseconds 250;$visible=@([RichTestDesktop]::Windows([IntPtr]::Zero,$started.Id)|Where-Object {$_.visible -and $_.title -eq 'QuickGen'})}while(!$visible.Count -and !$started.HasExited -and [DateTime]::UtcNow -lt $until)
  if(!$visible.Count){throw 'Final normal main window was not observed'}
  $result.inkUpgradeExitCode=$updateExit;$result.temporaryDebugPortClosed=$true
  if($updateExit -ne 0){throw 'Ink package update failed; normal program restarted, see update evidence'}
 }
 $result.windows=$visible;$result.status='restarted'
 Write-Output ('Restarted daily QuickGen '+$expected.Substring(0,12)+' PID '+$started.Id)
}catch{
 $result.status='failed';$result.error=$_.Exception.Message
 # If backup failed after a successful close, restore availability with the untouched old exe.
 if($owned.HasExited -and (Get-FileHash -LiteralPath $daily).Hash -eq $previous -and !@(Get-CimInstance Win32_Process|Where-Object {$_.ExecutablePath -eq $daily}).Count){
  $restored=Start-Process -FilePath $daily -WorkingDirectory (Split-Path $daily -Parent) -WindowStyle Hidden -PassThru
  $result.oldVersionRestartedPid=$restored.Id
 }
 throw
}finally{
 $result|ConvertTo-Json -Depth 7|Set-Content -LiteralPath (Join-Path $backup 'restart-result.json') -Encoding utf8
}
