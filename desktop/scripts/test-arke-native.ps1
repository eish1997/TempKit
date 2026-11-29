param([Parameter(Mandatory=$true)][string]$Exe,[int]$Port=19347,[string]$DataRoot,[switch]$EntryPolish,[switch]$DefaultUiInspection)
$ErrorActionPreference='Stop'
$candidate=(Resolve-Path -LiteralPath $Exe).Path
if($DefaultUiInspection){
 $metadataPath=Join-Path (Split-Path $candidate -Parent) '构建信息.json'
 $metadata=Get-Content -LiteralPath $metadataPath -Raw -Encoding utf8|ConvertFrom-Json
 if((Split-Path -Leaf $candidate) -ne 'QuickGen.exe' -or (Split-Path -Leaf (Split-Path $candidate -Parent)) -notmatch '^QuickGen-Windows-candidate-[a-f0-9]{12}$' -or $metadata.buildFeatures -ne 'default (desktop-diagnostics disabled)' -or (Get-FileHash -LiteralPath $candidate).Hash -ne $metadata.executableSHA256){throw 'Only a verified independent default package may be inspected'}
}else{
 if((Split-Path -Leaf $candidate) -notmatch '^diagnostic-[a-fA-F0-9]{12}\.exe$'){throw 'Independent diagnostic candidate required'}
}
if(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue){throw 'Diagnostic port is occupied'}
# Reuse the existing isolated-desktop launcher; never select this desktop or inject
# physical input into the user's current desktop.
$source=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'test-rich-desktop.ps1') -Raw
$match=[regex]::Match($source,"(?s)Add-Type -TypeDefinition @'\r?\n(.*?)\r?\n'@")
if(!$match.Success){throw 'Isolated desktop helper missing'}
Add-Type -TypeDefinition $match.Groups[1].Value
$root=Join-Path (Split-Path $PSScriptRoot -Parent) ('evidence/tool-plugins/arke/native-'+[guid]::NewGuid().ToString('N'))
if($DataRoot){
 $allowed=[IO.Path]::GetFullPath((Join-Path (Split-Path $PSScriptRoot -Parent) 'evidence/tool-plugins/arke'))
 $seed=(Resolve-Path -LiteralPath $DataRoot).Path
 if((Split-Path $seed -Parent) -ne $allowed -or !(Test-Path -LiteralPath (Join-Path $seed 'quickgen-isolated-v1'))){throw 'Only existing isolated Arke evidence may be reused'}
 New-Item -ItemType Directory -Path $root|Out-Null
 foreach($name in @('quickgen-isolated-v1','config.json','external-tools','tool-packages')){
  $item=Join-Path $seed $name
  if(Test-Path -LiteralPath $item){Copy-Item -LiteralPath $item -Destination (Join-Path $root $name) -Recurse}
 }
}
$desktopName='QuickGenArke-'+[guid]::NewGuid().ToString('N')
$desktop=[RichTestDesktop]::Create($desktopName)
$prior=$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$child=$null
$result=[ordered]@{exe=$candidate;sha256=(Get-FileHash -LiteralPath $candidate).Hash;root=$root;physicalInputTest=$false;defaultUiInspection=[bool]$DefaultUiInspection;previewSourceInjected=($env:QUICKGEN_ENTRY_PREVIEW -eq '1');status='starting'}
try{
 $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port='+$Port
 $child=[RichTestDesktop]::Launch($desktopName,$candidate,$root,$false)
 $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$prior
 $result.pid=$child.processId
 Write-Output ('Started isolated Arke acceptance: '+$root)
 $until=[DateTime]::UtcNow.AddSeconds(30)
 do{Start-Sleep -Milliseconds 200;$list=Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue}while(!$list -and [DateTime]::UtcNow -lt $until)
 if(!$list){throw 'Diagnostic WebView did not start'}
 if($EntryPolish){node (Join-Path $PSScriptRoot 'test-arke-native.cjs') $root $Port 'entry-polish'}else{node (Join-Path $PSScriptRoot 'test-arke-native.cjs') $root $Port}
 if($LASTEXITCODE -ne 0){throw 'Arke UI acceptance failed; evidence retained'}
 $arke=@(Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -eq (Join-Path $root 'external-tools/arke/arke.exe')})
 $windows=@(foreach($process in $arke){[RichTestDesktop]::Windows($desktop,$process.ProcessId)|Where-Object {$_.visible}|ForEach-Object {[pscustomobject]@{pid=$process.ProcessId;handle=$_.handle;title=$_.title}}})
 if(!$windows.Count){throw 'No visible native Arke window was observed'}
 $result.arkeWindows=$windows
 foreach($window in $windows){[RichTestDesktop]::CloseMain($window.handle,$window.pid)}
 $until=[DateTime]::UtcNow.AddSeconds(20)
 do{Start-Sleep -Milliseconds 200;$remaining=@(Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -eq (Join-Path $root 'external-tools/arke/arke.exe')})}while($remaining.Count -and [DateTime]::UtcNow -lt $until)
 if($remaining.Count){throw 'Arke did not exit normally; left running without force'}
 $result.arkeNormalClose=$true;$result.status='passed'
}catch{$result.status='failed';$result.error=$_.Exception.Message;throw}
finally{
 $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$prior
 if($child){
  $main=@([RichTestDesktop]::Windows($desktop,$child.processId)|Where-Object {$_.title -eq 'QuickGen'})
  if($main.Count){[RichTestDesktop]::CloseMain($main[0].handle,$child.processId)}
  $until=[DateTime]::UtcNow.AddSeconds(20)
  while([RichTestDesktop]::ExitCode($child.process) -eq 259 -and [DateTime]::UtcNow -lt $until){Start-Sleep -Milliseconds 200}
  $result.quickgenExitCode=[RichTestDesktop]::ExitCode($child.process)
  [RichTestDesktop]::CloseHandle($child.process)|Out-Null
 }
 $result|ConvertTo-Json -Depth 8|Set-Content -LiteralPath ($root+'.identity.json') -Encoding utf8
 [RichTestDesktop]::CloseDesktop($desktop)|Out-Null
}
