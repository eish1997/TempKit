param([Parameter(Mandatory)][string]$Candidate,[Parameter(Mandatory)][string]$Hash,[Parameter(Mandatory)][string]$OldHash,[Parameter(Mandatory)][int]$DailyPid)
$ErrorActionPreference='Stop'
$daily=Join-Path $env:LOCALAPPDATA 'QuickGen/quickgen-desktop.exe'
$owned=Get-Process -Id $DailyPid
if($owned.Path -ne $daily -or (Get-FileHash -LiteralPath $daily).Hash -ne $OldHash){throw 'Daily identity changed'}
if((Get-FileHash -LiteralPath $Candidate).Hash -ne $Hash -or (Get-Item $Candidate).VersionInfo.ProductVersion -ne (Get-Item $daily).VersionInfo.ProductVersion){throw 'Candidate identity mismatch'}
$helper=Get-Content (Join-Path $PSScriptRoot 'test-rich-desktop.ps1') -Raw
$m=[regex]::Match($helper,"(?s)Add-Type -TypeDefinition @'\r?\n(.*?)\r?\n'@")
if(!$m.Success){throw 'Window helper missing'}
Add-Type -TypeDefinition $m.Groups[1].Value
$wins=@([RichTestDesktop]::Windows([IntPtr]::Zero,$DailyPid)|Where-Object title -eq 'TempKit')
if($wins.Count -ne 1){throw 'Window identity ambiguous'}
$backup=New-Item -Type Directory -Path (Join-Path $PSScriptRoot ('../evidence/panel-card-daily-'+[guid]::NewGuid().ToString('N')))
$old=Join-Path $backup.FullName 'quickgen-desktop-old.exe'
Copy-Item -LiteralPath $daily -Destination $old
if((Get-FileHash $old).Hash -ne $OldHash){throw 'Executable backup differs'}
$null=$owned.Handle
[RichTestDesktop]::CloseMain($wins[0].handle,$DailyPid)
if(!$owned.WaitForExit(30000) -or $owned.ExitCode -ne 0){throw 'Normal save and exit failed'}
$switched=$false
try{
 $limit=[DateTime]::UtcNow.AddSeconds(60)
 do{
  try{$data=((& (Join-Path $PSScriptRoot 'backup-before-migration.ps1') -DestinationRoot $backup.FullName) -join "`n")|ConvertFrom-Json;break}
  catch{if($_.Exception.Message -notlike '*WebView data is still open*' -or [DateTime]::UtcNow -gt $limit){throw};Start-Sleep -Milliseconds 500}
 }while($true)
 if(!$data.verified){throw 'Backup unverified'}
 if((Get-FileHash $daily).Hash -ne $OldHash -or (Get-Process quickgen-desktop -ErrorAction SilentlyContinue|Where-Object Path -eq $daily)){throw 'Daily changed during backup'}
 $staged=$daily+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
 Copy-Item -LiteralPath $Candidate -Destination $staged
 if((Get-FileHash $staged).Hash -ne $Hash){throw 'Staged copy differs'}
 [IO.File]::Move($staged,$daily,$true)
 $switched=$true
 $new=Start-Process -FilePath $daily -WorkingDirectory (Split-Path $daily) -WindowStyle Hidden -PassThru
 $limit=[DateTime]::UtcNow.AddSeconds(35)
 do{Start-Sleep -Milliseconds 300;$windows=@([RichTestDesktop]::Windows([IntPtr]::Zero,$new.Id)|Where-Object {$_.title -eq 'TempKit' -and $_.visible})}while(!$windows.Count -and !$new.HasExited -and [DateTime]::UtcNow -lt $limit)
 if(!$windows.Count -or $new.Path -ne $daily -or (Get-FileHash $new.Path).Hash -ne $Hash){throw 'New running identity unverified'}
 $result=@{oldPid=$DailyPid;oldHash=$OldHash;pid=$new.Id;hash=$Hash;windows=$windows;backup=$data;oldProgram=$old}
 $result|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $backup.FullName 'switch.json')
 $result|ConvertTo-Json -Depth 5
}catch{
 if(!$switched -and (Get-FileHash $daily).Hash -eq $OldHash -and !(Get-Process quickgen-desktop -ErrorAction SilentlyContinue|Where-Object Path -eq $daily)){Start-Process -FilePath $daily -WindowStyle Hidden}
 throw
}
