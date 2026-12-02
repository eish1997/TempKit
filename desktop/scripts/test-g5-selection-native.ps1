param([Parameter(Mandatory=$true)][string]$Exe,[Parameter(Mandatory=$true)][string]$ExpectedSHA256,[Parameter(Mandatory=$true)][string]$Sample,[int]$Port=19369,[switch]$RealCodex,[switch]$Trials,[switch]$Faults,[switch]$Mismatch,[string]$RestoreRoot,[switch]$Expiry,[switch]$PaidSeedream,[switch]$PaidChat)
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
if($PaidSeedream -or $PaidChat){
 if($PaidSeedream -and $PaidChat){throw 'Select one protocol'}
 $paidHash=if($PaidChat -and $env:TEMPKIT_G5_PRO){'2F2E99E632505F675475A899DCC3EA9F1F57265311DEF6BC98CF38758A116CF2'}elseif($PaidChat){'CF11836E6D778FF9D15E5319442976290121A2CD8B973C61F83A9F7AA253B961'}else{'7C6FA17ED4D932C21C343A1BA772E0C94C51F08F92723FE661B9194F946F0C46'}
 if($PaidChat -and $env:TEMPKIT_G5_PRO -and $env:TEMPKIT_G5_RECOVER){$paidHash='22D1B0BB3BB44A75B474380EA288183C9E8ACA071D253FF02DE105C81112832E'}
 if(!$RealCodex -or $Trials -or $Faults -or $Mismatch -or $RestoreRoot -or $Expiry -or $ExpectedSHA256 -ne $paidHash){throw 'Paid acceptance requires the approved standalone candidate and Codex'}
 $paidName=if($PaidChat -and $env:TEMPKIT_G5_PRO){'native-g5-paid-pro'}elseif($PaidChat){'native-g5-paid-chat'}else{'native-g5-paid-seedream'}
 $root=Join-Path (Split-Path $root) $paidName
 if(!(Test-Path -LiteralPath (Join-Path $root 'paid-connection.json'))){throw 'Prepare the approved store first'}
 $env:TEMPKIT_G5_SERVER='1'
 if($PaidChat){$env:TEMPKIT_G5_CHAT='1'}else{$env:TEMPKIT_G5_SEEDREAM='1'}
}
if($RestoreRoot){
 $existing=(Resolve-Path -LiteralPath $RestoreRoot).Path
 $hasTrials=(Test-Path -LiteralPath (Join-Path $existing 'trial-evidence.json')) -or (Test-Path -LiteralPath (Join-Path $existing 'server-trials.json'))
 if((Split-Path $existing) -ne (Split-Path $root) -or !$hasTrials){throw 'Expected completed isolated trial evidence'}
 $root=$existing
 $env:TEMPKIT_G5_REOPEN='1'
}
$desktopName='QuickGenArke-'+[guid]::NewGuid().ToString('N')
$desktop=[RichTestDesktop]::Create($desktopName)
$prior=$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$child=$null
$result=[ordered]@{exe=$candidate;sha256=(Get-FileHash -LiteralPath $candidate).Hash;root=$root;physicalInputTest=$false;defaultUiInspection=$true;status='starting'}
try{
 if($Mismatch){$env:TEMPKIT_G5_MISMATCH='1'}
 if($Expiry){$env:TEMPKIT_G5_EXPIRY='1'}
 if($Trials -or $Faults){
   if($Faults){$env:TEMPKIT_G5_FAULTS='1'}
   $env:TEMPKIT_G5_FIXTURE_ROOT=$root
   $env:TEMPKIT_G5_FIXTURE_PORT=[string]($Port+1)
   & (Join-Path $PSScriptRoot 'desktop.cmd') test -- --test g5_fixture -- --ignored
   if($LASTEXITCODE -ne 0){throw 'Isolated fixture initialization failed'}
 }
 $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port='+$Port
 $child=[RichTestDesktop]::Launch($desktopName,$candidate,$root,$false)
 $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$prior
 $result.pid=$child.processId
 Write-Output ('Started isolated G5 selection acceptance: '+$root)
 $until=[DateTime]::UtcNow.AddSeconds(30)
 do{Start-Sleep -Milliseconds 200;$list=Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue}while(!$list -and [DateTime]::UtcNow -lt $until)
 if(!$list){throw 'Diagnostic WebView did not start'}
 $cli=if($RealCodex -and $env:TEMPKIT_TEST_CODEX_EXE){(Resolve-Path -LiteralPath $env:TEMPKIT_TEST_CODEX_EXE).Path}elseif($RealCodex){(Resolve-Path (Join-Path (Split-Path (Get-Command codex.ps1).Source) 'node_modules/@openai/codex/bin/codex.js')).Path}else{''}
 node (Join-Path $PSScriptRoot 'test-g5-selection.cjs') $root $Port (Join-Path (Split-Path $candidate) 'tempkit-mcp.exe') (Resolve-Path -LiteralPath $Sample).Path $cli
 if($LASTEXITCODE -ne 0){throw 'G5 selection acceptance failed; evidence retained'}
 $result.status='passed'
}catch{$result.status='failed';$result.error=$_.Exception.Message;throw}
finally{
 $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$prior
 Remove-Item Env:TEMPKIT_G5_MISMATCH,Env:TEMPKIT_G5_FAULTS,Env:TEMPKIT_G5_FIXTURE_PORT,Env:TEMPKIT_G5_FIXTURE_ROOT,Env:TEMPKIT_G5_REOPEN,Env:TEMPKIT_G5_EXPIRY -ErrorAction SilentlyContinue
 if($child){
  $main=@([RichTestDesktop]::Windows($desktop,$child.processId)|Where-Object {$_.title -eq 'TempKit'})
  if($main.Count){[RichTestDesktop]::CloseMain($main[0].handle,$child.processId)}
  $until=[DateTime]::UtcNow.AddSeconds(20)
  while([RichTestDesktop]::ExitCode($child.process) -eq 259 -and [DateTime]::UtcNow -lt $until){Start-Sleep -Milliseconds 200}
  $result.quickgenExitCode=[RichTestDesktop]::ExitCode($child.process)
  [RichTestDesktop]::CloseHandle($child.process)|Out-Null
 }
 $suffix=if($RestoreRoot -or $env:TEMPKIT_G5_RECOVER){'.reopen-'+[guid]::NewGuid().ToString('N')+'.json'}else{'.identity.json'}
 $result|ConvertTo-Json -Depth 8|Set-Content -LiteralPath ($root+$suffix) -Encoding utf8
 [RichTestDesktop]::CloseDesktop($desktop)|Out-Null
}
if($result.quickgenExitCode -ne 0){throw 'Isolated host did not report a normal exit. Keep its program and data.'}

