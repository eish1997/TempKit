param([Parameter(Mandatory=$true)][string]$Directory)
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath $Directory).Path
$identity=Get-Content (Join-Path $root 'catalog-identity.json') -Raw|ConvertFrom-Json
if($identity.repository -ne 'eish1997/TempKit-Tools' -or $identity.sequence -ne 1){throw 'This reviewed publication is only catalog-1 in TempKit-Tools'}
foreach($entry in $identity.sha256.PSObject.Properties){if((Get-FileHash -LiteralPath (Join-Path $root $entry.Name)).Hash -ne $entry.Value){throw ('Publication input changed: '+$entry.Name)}}
$repo='eish1997/TempKit-Tools'
$original=(& gh api user --jq .login).Trim()
if($LASTEXITCODE){throw 'Cannot identify current GitHub account'}
try{
 & gh auth switch --user eish1997
 if($LASTEXITCODE){throw 'Owner authentication unavailable'}
 $metadata=(& gh repo view $repo --json isEmpty,viewerPermission)|ConvertFrom-Json
 if($LASTEXITCODE -or $metadata.viewerPermission -ne 'ADMIN'){throw 'Repository permission changed'}
 if($metadata.isEmpty){
  $readme=[Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $root 'README.md')))
  $inputFile=Join-Path $root 'initialize-repository.json'
  @{message='Document official TempKit tool catalog';content=$readme;branch='main'}|ConvertTo-Json|Set-Content -LiteralPath $inputFile -Encoding utf8NoBOM
  & gh api --method PUT "repos/$repo/contents/README.md" --input $inputFile --jq .commit.sha
  if($LASTEXITCODE){throw 'Repository initialization failed'}
 }
 $existing=& gh release list --repo $repo --json tagName
 if($LASTEXITCODE){throw 'Cannot inspect releases'}
 if(@(($existing|ConvertFrom-Json)|Where-Object tagName -eq 'catalog-1').Count){throw 'catalog-1 already exists; inspect it instead of overwriting'}
 $assets=@($identity.sha256.PSObject.Properties.Name|ForEach-Object {Join-Path $root $_})+@(Join-Path $root 'SHA256SUMS.txt')
 & gh release create catalog-1 @assets --repo $repo --draft --title '官方工具目录 1：便签与画笔' --notes-file (Join-Path $root 'README.md')
 if($LASTEXITCODE){throw 'Draft upload failed; inspect existing draft before retry'}
 $draft=(& gh release view catalog-1 --repo $repo --json isDraft,assets)|ConvertFrom-Json
 if(!$draft.isDraft -or $draft.assets.Count -ne $assets.Count){throw 'Draft assets incomplete'}
 foreach($asset in $assets){$match=@($draft.assets|Where-Object name -eq (Split-Path $asset -Leaf));if($match.Count -ne 1 -or $match[0].size -ne (Get-Item -LiteralPath $asset).Length){throw 'Uploaded asset metadata differs'}}
 & gh release edit catalog-1 --repo $repo --draft=false --latest
 if($LASTEXITCODE){throw 'Publication did not complete'}
 & gh release view catalog-1 --repo $repo --json url,isDraft,publishedAt,tagName,assets | Set-Content -LiteralPath (Join-Path $root 'published.json') -Encoding utf8NoBOM
 if($LASTEXITCODE){throw 'Cannot confirm publication'}
}finally{
 if($original -ne 'eish1997'){& gh auth switch --user $original;if($LASTEXITCODE){Write-Warning 'Restore original GitHub account manually'}}
}
