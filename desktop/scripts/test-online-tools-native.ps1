param([Parameter(Mandatory=$true)][string]$Exe,[Parameter(Mandatory=$true)][string]$ExpectedSHA256,[int]$Port=19349,[Parameter(Mandatory=$true)][string]$CatalogFile,[switch]$Online)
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
New-Item -ItemType Directory -Path $root|Out-Null
[IO.File]::WriteAllText((Join-Path $root 'quickgen-isolated-v1'),'QuickGen isolated test data v1')
Copy-Item -LiteralPath $CatalogFile -Destination (Join-Path $root 'tool-catalog.json')
$desktopName='TempKitTools-'+[guid]::NewGuid().ToString('N')
$desktop=[RichTestDesktop]::Create($desktopName)
$prior=$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$child=$null
$result=[ordered]@{exe=$candidate;sha256=(Get-FileHash -LiteralPath $candidate).Hash;root=$root;physicalInputTest=$false;defaultUiInspection=$true;status='starting'}
try{
 $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port='+$Port
 $child=[RichTestDesktop]::Launch($desktopName,$candidate,$root,$false)
 $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$prior
 $result.pid=$child.processId
 Write-Output ('Started isolated online tools acceptance: '+$root)
 $until=[DateTime]::UtcNow.AddSeconds(30)
 do{Start-Sleep -Milliseconds 200;$list=Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue}while(!$list -and [DateTime]::UtcNow -lt $until)
 if(!$list){throw 'Diagnostic WebView did not start'}
 node (Join-Path $PSScriptRoot 'test-online-tools-native.cjs') $root $Port ([string][bool]$Online)
 if($LASTEXITCODE -ne 0){throw 'Updater acceptance failed; evidence retained'}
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
