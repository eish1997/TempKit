param([Parameter(Mandatory=$true)][string]$Exe,[Parameter(Mandatory=$true)][string]$ExpectedSHA256,[int]$Port=19352,[switch]$CoverPicker,[switch]$PresetFlow,[switch]$AssetLibrary,[switch]$AssetProtocol,[switch]$AssetLayout,[switch]$ToolBaseline,[switch]$PanelActions,[switch]$TrialStartup)
$ErrorActionPreference='Stop'
$candidate=(Resolve-Path -LiteralPath $Exe).Path
if((Get-FileHash -LiteralPath $candidate).Hash -ne $ExpectedSHA256){throw 'Candidate identity changed'}
if(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue){throw 'Diagnostic port is occupied'}
# Reuse the existing isolated-desktop launcher; never select this desktop or inject
# physical input into the user's current desktop.
$source=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'test-rich-desktop.ps1') -Raw
$match=[regex]::Match($source,"(?s)Add-Type -TypeDefinition @'\r?\n(.*?)\r?\n'@")
if(!$match.Success){throw 'Isolated desktop helper missing'}
Add-Type -TypeDefinition $match.Groups[1].Value
$root=Join-Path (Split-Path $PSScriptRoot -Parent) ('evidence/auto-update/native-'+[guid]::NewGuid().ToString('N'))
$desktopName='QuickGenArke-'+[guid]::NewGuid().ToString('N')
if($AssetLayout -and $env:TEMPKIT_TEST_SYSTEM_IME -eq 'interactive'){$desktopName='Default'}
$desktop=[RichTestDesktop]::Create($desktopName)
$prior=$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$child=$null
$result=[ordered]@{exe=$candidate;sha256=(Get-FileHash -LiteralPath $candidate).Hash;root=$root;physicalInputTest=$false;defaultUiInspection=$true;status='starting'}
try{
 $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port='+$Port
 if($AssetLayout){$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS+=' --proxy-server=127.0.0.1:1 --proxy-bypass-list=*.localhost;localhost;127.0.0.1'}
 if($TrialStartup){
  $seed=Join-Path (Split-Path $candidate -Parent) 'trial-data'
  if((Get-Content -Raw -LiteralPath (Join-Path $seed 'quickgen-isolated-v1')) -ne 'QuickGen isolated test data v1'){throw 'Invalid trial profile'}
  $null=New-Item -ItemType Directory -Path $root
  foreach($name in 'quickgen-isolated-v1','config.json','tool-packages'){Copy-Item -LiteralPath (Join-Path $seed $name) -Destination $root -Recurse}
 }
 if($AssetProtocol){
  $seed=Join-Path (Split-Path $PSScriptRoot -Parent) 'evidence/auto-update/native-27163aca01024c0290bde62453d78fd7'
  if((Get-Content -Raw -LiteralPath (Join-Path $seed 'quickgen-isolated-v1')) -ne 'QuickGen isolated test data v1'){throw 'Wrong protocol fixture'}
  New-Item -ItemType Directory -Path $root -ErrorAction Stop | Out-Null
  foreach($name in 'quickgen-isolated-v1','resource-store'){
   Copy-Item -LiteralPath (Join-Path $seed $name) -Destination $root -Recurse
  }
 }
 $child=[RichTestDesktop]::Launch($desktopName,$candidate,$root,$false)
 $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$prior
 $result.pid=$child.processId
 Write-Output ('Started isolated panel-card acceptance: '+$root)
 $until=[DateTime]::UtcNow.AddSeconds(30)
 do{Start-Sleep -Milliseconds 200;$list=Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue}while(!$list -and [DateTime]::UtcNow -lt $until)
 if(!$list){throw 'Diagnostic WebView did not start'}
 $scenario=if($CoverPicker){'picker'}elseif($TrialStartup){'trial-startup'}elseif($PanelActions){'panel-actions'}elseif($ToolBaseline){'tool-baseline'}elseif($AssetLayout){'asset-layout'}elseif($AssetProtocol){'asset-protocol'}elseif($AssetLibrary){'assets'}elseif($PresetFlow){'flow'}else{'board'}
 node (Join-Path $PSScriptRoot 'test-panel-card-native.cjs') $root $Port $desktopName $child.processId $scenario $candidate
 if($LASTEXITCODE -ne 0){throw 'Panel-card acceptance failed; evidence retained'}
 if(!$CoverPicker -and !$AssetLayout -and !$ToolBaseline -and !$PanelActions){
  $main=@([RichTestDesktop]::Windows($desktop,$child.processId)|Where-Object title -eq 'TempKit')
  if($main.Count -ne 1){throw 'Candidate window identity changed'}
  [RichTestDesktop]::CloseMain($main[0].handle,$child.processId)
  $until=[DateTime]::UtcNow.AddSeconds(20)
  while([RichTestDesktop]::ExitCode($child.process) -eq 259 -and [DateTime]::UtcNow -lt $until){Start-Sleep -Milliseconds 200}
  if([RichTestDesktop]::ExitCode($child.process) -ne 0){throw 'Candidate save and exit failed'}
  [RichTestDesktop]::CloseHandle($child.process)|Out-Null
  $child=$null
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port='+$Port
 if($AssetLayout){$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS+=' --proxy-server=127.0.0.1:1 --proxy-bypass-list=*.localhost;localhost;127.0.0.1'}
  $child=[RichTestDesktop]::Launch($desktopName,$candidate,$root,$false)
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$prior
  $restartScenario=if($TrialStartup){'trial-restart'}elseif($AssetProtocol){'asset-protocol-restart'}elseif($AssetLibrary){'assets-restart'}elseif($PresetFlow){'flow-restart'}else{'versions-restart'}
  node (Join-Path $PSScriptRoot 'test-panel-card-native.cjs') $root $Port $desktopName $child.processId $restartScenario
  if($LASTEXITCODE -ne 0){throw 'Version restart acceptance failed'}
 }
 $result.status='passed'
}catch{$result.status='failed';$result.error=$_.Exception.Message;throw}
finally{
 $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$prior
 if($child){
  $main=@([RichTestDesktop]::Windows($desktop,$child.processId)|Where-Object {$_.title -eq 'TempKit'})
  if($main.Count){[RichTestDesktop]::CloseMain($main[0].handle,$child.processId)}
  $until=[DateTime]::UtcNow.AddSeconds(20)
  while([RichTestDesktop]::ExitCode($child.process) -eq 259 -and [DateTime]::UtcNow -lt $until){Start-Sleep -Milliseconds 200}
  $result.quickgenExitCode=[RichTestDesktop]::ExitCode($child.process)
  [RichTestDesktop]::CloseHandle($child.process)|Out-Null
 }
 $result|ConvertTo-Json -Depth 8|Set-Content -LiteralPath ($root+'.identity.json') -Encoding utf8
 [RichTestDesktop]::CloseDesktop($desktop)|Out-Null
}
