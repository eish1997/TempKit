param(
 [Parameter(Mandatory=$true)][string]$Exe,
 [ValidateSet('notes-rich-smoke','notes-rich-capacity','notes-restart','notes-fault','notes-capacity','default-launch','tool-protocol')][string]$Mode='notes-rich-smoke',
 [string]$DataRoot,
 [int]$TimeoutSeconds=240,
 [switch]$CrashAfterProgress,
 [ValidateRange(0,65535)][int]$DiagnosticPort=0,
 [switch]$CaptureWindows,
 [switch]$PluginBaseline,
 [switch]$SampleIdle,
 [string]$NoteBaselineSource,
 [switch]$InkBaseline,
 [switch]$CycleInk,
 [switch]$PluginCapacity,
 [string]$ToolPackage,
 [string]$InstalledInkSource,
 [string]$NotesPackage,
 [string]$RestoreToolExport,
 [switch]$OmitNotesPackage,
 [switch]$CaptureStartupError,
 [ValidateSet('empty','parked','notes','ink','both','cycle','uninstalled')][string]$AcceptanceLoad,
 [string]$LegacyToolSource,
 [switch]$ReviewToolUi,
 [switch]$MatchedBaseline,
 [switch]$RecordGpuBackend,
 [switch]$ProbeEmptyInkSurface,
 [switch]$ProbeMixedDpi,
 [switch]$MoveNoteAcrossDisplays,
 [string]$ReopenMovedNote,
 [string]$UpgradeToolPackage,
 [string]$RestartPluginCrashSource
)
$ErrorActionPreference='Stop'
$candidate=(Resolve-Path -LiteralPath $Exe).Path
if($DiagnosticPort -and ($DiagnosticPort -lt 1024 -or ($Mode -eq 'default-launch' -and !$ReviewToolUi -and !$ProbeEmptyInkSurface -and !$ProbeMixedDpi))){throw 'Debug port is only for an isolated diagnostic candidate'}
if($ProbeMixedDpi){
 if(!$DiagnosticPort -or !$PluginBaseline -or !$InkBaseline -or !$MatchedBaseline -or $AcceptanceLoad -ne 'ink' -or $SampleIdle -or $ReviewToolUi -or (Split-Path -Leaf $candidate) -notmatch '^diagnostic-[A-Fa-f0-9]{12}\.exe$'){throw 'Mixed DPI probe requires a fresh isolated diagnostic ink workload'}
 if(Get-NetTCPConnection -State Listen -LocalPort $DiagnosticPort -ErrorAction SilentlyContinue){throw 'Diagnostic port in use'}
}
if($MoveNoteAcrossDisplays -and (!$PluginBaseline -or !$MatchedBaseline -or $AcceptanceLoad -ne 'notes' -or $Mode -ne 'default-launch' -or $SampleIdle)){throw 'Mixed-DPI note movement requires an isolated single-note fixture'}
if($ReopenMovedNote -and !$MoveNoteAcrossDisplays){throw 'Reopen requires the mixed-DPI note fixture'}
if($ProbeEmptyInkSurface){
 if(!$DiagnosticPort -or !$RecordGpuBackend -or !$InkBaseline -or $AcceptanceLoad -ne 'ink' -or !$MatchedBaseline -or $ReviewToolUi -or (Split-Path -Leaf $candidate) -notmatch '^diagnostic-[A-Fa-f0-9]{12}\.exe$'){throw 'Canvas comparison requires an isolated diagnostic ink workload'}
 if(Get-NetTCPConnection -State Listen -LocalPort $DiagnosticPort -ErrorAction SilentlyContinue){throw 'Diagnostic port in use'}
}
if($ReviewToolUi){
 if(!$DiagnosticPort -or !$PluginBaseline -or !$RestoreToolExport -or $AcceptanceLoad -or $SampleIdle -or $Mode -ne 'default-launch' -or (Split-Path -Leaf $candidate) -notmatch '^diagnostic-[A-Fa-f0-9]{12}\.exe$'){throw 'UI review requires an independent diagnostic executable, local port and restored isolated copy'}
 if(Get-NetTCPConnection -State Listen -LocalPort $DiagnosticPort -ErrorAction SilentlyContinue){throw 'Diagnostic port in use'}
}
if($CrashAfterProgress -and $Mode -ne 'notes-rich-capacity'){throw 'Crash injection requires rich capacity mode'}
$evidence=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../evidence/notes-rich-migration'))
if($SampleIdle -and -not $PluginBaseline){throw 'SampleIdle requires PluginBaseline'}
if($NoteBaselineSource -and -not $PluginBaseline){throw 'Seeded load requires PluginBaseline'}
if($InkBaseline -and -not $PluginBaseline){throw 'Ink load requires PluginBaseline'}
if($RecordGpuBackend -and (!$PluginBaseline -or !$InkBaseline -or !$SampleIdle)){throw 'GPU attribution requires an isolated five-minute idle ink comparison'}
if($CycleInk -and (!$InkBaseline -or $SampleIdle)){throw 'CycleInk requires a separate ink baseline run'}
if($CycleInk){
 Add-Type -AssemblyName System.Windows.Forms
 $expectedInkWindows=[Windows.Forms.Screen]::AllScreens.Count
}
if($PluginBaseline){
 if($Mode -ne 'default-launch' -or $DataRoot){throw 'Baseline requires default launch with a fresh generated root'}
 $evidence=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../evidence/tool-plugins/p0'))
 if($SampleIdle){$TimeoutSeconds=420}
}
if($InstalledInkSource){
 if(!$PluginBaseline -or !$InkBaseline){throw 'Installed ink restart requires an isolated default launch with the ink workload'}
 $source=(Resolve-Path -LiteralPath $InstalledInkSource).Path
 $protocolEvidence=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../evidence/tool-plugins/p1-protocol'))
 if([IO.Path]::GetDirectoryName($source) -ne $protocolEvidence -or [IO.File]::ReadAllText((Join-Path $source 'quickgen-isolated-v1')) -ne 'QuickGen isolated test data v1'){throw 'Expected a previous isolated protocol result'}
 $evidence=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../evidence/tool-plugins/p2-ink'))
}
if($RestoreToolExport){
 if((!$PluginBaseline -and !$PluginCapacity) -or $DataRoot -or $InstalledInkSource -or $NoteBaselineSource){throw 'Restore requires a fresh isolated launch'}
 if(!$PluginCapacity){$evidence=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../evidence/tool-plugins/p6-recovery'))}
}
if($PluginCapacity){
 if($Mode -notin @('notes-rich-capacity','notes-rich-smoke') -or $DataRoot -or ($CrashAfterProgress -and !$RestoreToolExport)){
  throw 'Plugin capacity requires a fresh generated root and the rich capacity fixture'
 }
 $evidence=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../evidence/tool-plugins/capacity'))
}
if($Mode -eq 'tool-protocol'){
 if(!$ToolPackage -or $DataRoot){throw 'Protocol test requires a package and generated isolated root'}
 $evidence=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../evidence/tool-plugins/p1-protocol'))
}
if($AcceptanceLoad){
 if(!$PluginBaseline -or (($AcceptanceLoad -ne 'empty') -ne [bool]$RestoreToolExport)){throw 'Acceptance workload and fixture disagree'}
 $evidence=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../evidence/tool-plugins/p7-acceptance'))
 $superseded=Join-Path $evidence ((Get-FileHash -LiteralPath $candidate).Hash+'.superseded')
 if(Test-Path -LiteralPath $superseded){throw 'This candidate was superseded before launch. Prior samples remain intact.'}
}
if($LegacyToolSource){
 if(!$PluginBaseline -or !$ToolPackage -or !$NotesPackage -or $RestoreToolExport -or $AcceptanceLoad -or $DataRoot){throw 'Legacy rehearsal requires two official packages and a fresh isolated root'}
 $evidence=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../evidence/tool-plugins/p6-recovery'))
}
if($RestartPluginCrashSource){
 if(!$PluginBaseline -or $Mode -ne 'default-launch' -or $RestoreToolExport -or $AcceptanceLoad -or $LegacyToolSource -or $DataRoot){throw 'Crash rehearsal needs one fresh P6 default root'}
 $evidence=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../evidence/tool-plugins/p6-recovery'))
}
New-Item -ItemType Directory -Path $evidence -Force | Out-Null
if(-not $DataRoot){$DataRoot=Join-Path $evidence ($Mode+'-'+[guid]::NewGuid().ToString('N'))}
$root=[IO.Path]::GetFullPath($DataRoot)
if(-not $root.StartsWith($evidence+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Diagnostic root must stay inside notes-rich-migration evidence'}
New-Item -ItemType Directory -Path $root -Force | Out-Null
if($RestartPluginCrashSource){
 python (Join-Path $PSScriptRoot 'recover-interrupted-tool-fixture.py') prepare $RestartPluginCrashSource $root
 if($LASTEXITCODE){throw 'Cannot stage interrupted source'}
}
if($LegacyToolSource){
 python (Join-Path $PSScriptRoot 'verify-legacy-tool-copy.py') $LegacyToolSource $root $candidate $ToolPackage $NotesPackage
 if($LASTEXITCODE){throw 'Legacy tool adoption rehearsal failed'}
}
if($RestoreToolExport){
 $restoreArgs=@($RestoreToolExport,$root)
 if($OmitNotesPackage){$restoreArgs+='--omit-notes'}
 if($PluginCapacity){$restoreArgs+='--tools-only'}
 if($UpgradeToolPackage){if(!$ReviewToolUi){throw 'Upgrade requires UI review'};$restoreArgs+='--previous-catalog'}
 if($MatchedBaseline){$restoreArgs+='--matched-p0'}
 if($AcceptanceLoad){$restoreArgs+='--load='+$AcceptanceLoad}
 python (Join-Path $PSScriptRoot 'restore-tool-fixture.py') @restoreArgs
 if($LASTEXITCODE){throw 'Isolated recovery verification failed'}
}
if($ReopenMovedNote){
 $origin=(Resolve-Path -LiteralPath $ReopenMovedNote).Path
 if([IO.Path]::GetDirectoryName($origin) -ne $evidence){throw 'Expected an isolated mixed-DPI note result'}
 $proof=Get-Content -Raw -Encoding utf8 -LiteralPath ($origin+'.identity.json')|ConvertFrom-Json
 if($proof.status -ne 'exited' -or $proof.exitCode -ne 0 -or $proof.notePlacement.Count -ne 2 -or $proof.sha256 -ne (Get-FileHash -LiteralPath $candidate).Hash){throw 'Source note movement was not verified'}
 $savedDb=Join-Path $origin 'resource-store/metadata.sqlite'
 if((Test-Path -LiteralPath ($savedDb+'-wal')) -and (Get-Item -LiteralPath ($savedDb+'-wal')).Length){throw 'Source has outstanding WAL frames'}
 Copy-Item -LiteralPath $savedDb -Destination (Join-Path $root 'resource-store/metadata.sqlite') -Force
}
if($ReviewToolUi){
 $configPath=Join-Path $root 'config.json'
 $uiConfig=Get-Content -LiteralPath $configPath -Raw -Encoding UTF8|ConvertFrom-Json
 $uiConfig.layout.width=120;$uiConfig.layout.edge='left'
 $uiConfig|ConvertTo-Json -Depth 40|ForEach-Object {[IO.File]::WriteAllText($configPath,$_,[Text.UTF8Encoding]::new($false))}
}
if($InstalledInkSource){
 $saved=(Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $source 'config.json')|ConvertFrom-Json).toolRegistry
 if(!$saved.tools.ink.enabled){throw 'Source has no enabled ink record'}
 $catalog=Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot '../src-tauri/official-tools.json')|ConvertFrom-Json
 $approved=$catalog|Where-Object {$_.id -eq 'ink' -and $_.version -eq $saved.tools.ink.installedVersion -and (!$saved.tools.ink.installedSha256 -or $_.sha256 -eq $saved.tools.ink.installedSha256)}|Select-Object -First 1
 if(!$approved){throw 'No approved ink version for restart'}
 $relative='tool-packages/ink/'+$approved.sha256
 $installed=Join-Path (Join-Path $source $relative) 'official.qgtool'
 if((Get-FileHash -LiteralPath $installed).Hash -ne $approved.sha256){throw 'Restart package differs from approved build'}
 $destination=New-Item -ItemType Directory -Path (Join-Path $root $relative)
 Copy-Item -LiteralPath $installed -Destination $destination.FullName
 Copy-Item -LiteralPath (Join-Path $source 'config.json') -Destination (Join-Path $root 'config.json')
 [IO.File]::WriteAllText((Join-Path $root 'quickgen-isolated-v1'),'QuickGen isolated test data v1')
}
if($Mode -eq 'tool-protocol'){
 [IO.File]::WriteAllText((Join-Path $root 'quickgen-isolated-v1'),'QuickGen isolated test data v1',[Text.Encoding]::ASCII)
 Copy-Item -LiteralPath $ToolPackage -Destination (Join-Path $root 'sample.qgtool')
 if($NotesPackage){Copy-Item -LiteralPath $NotesPackage -Destination (Join-Path $root 'notes-sample.qgtool')}
}
if($NoteBaselineSource){
 python (Join-Path $PSScriptRoot 'seed-tool-note-baseline.py') $NoteBaselineSource $root
 if($LASTEXITCODE){throw 'Cannot prepare synthetic note'}
}
if(Test-Path -LiteralPath (Join-Path $root 'board-smoke-result.json')){throw 'Use a fresh diagnostic directory or preserve old result before reusing'}
# Creates an unselected Windows desktop. Never calls SwitchDesktop or sends input.
# APIs: https://learn.microsoft.com/windows/win32/api/winuser/nf-winuser-createdesktopw
# https://learn.microsoft.com/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessw
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.ComponentModel;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class RichTestDesktop {
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Startup {
  public int cb; public string reserved,desktop,title; public uint x,y,xSize,ySize,xChars,yChars,fill,flags; public short show,reservedSize; public IntPtr reservedBytes,input,output,error;
 }
 [StructLayout(LayoutKind.Sequential)] public struct Child {public IntPtr process,thread;public uint processId,threadId;}
 [StructLayout(LayoutKind.Sequential)] public struct Rect {public int left,top,right,bottom;}
 [DllImport("user32.dll",SetLastError=true)] public static extern bool GetWindowRect(IntPtr hwnd,out Rect rect);
 [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 [DllImport("user32.dll",SetLastError=true)] public static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int width,int height,uint flags);
 [DllImport("user32.dll",SetLastError=true)] static extern int GetWindowLongW(IntPtr hwnd,int index);
 public static bool AcceptsInkInput(long handle){
  SetLastError(0);int style=GetWindowLongW(new IntPtr(handle),-20);int error=Marshal.GetLastWin32Error();
  if(style==0 && error!=0)throw new Win32Exception(error);
  return (style & 0x20)==0;
 }
 [DllImport("user32.dll",SetLastError=true)] public static extern bool PrintWindow(IntPtr hwnd,IntPtr dc,uint flags);
 [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateDesktopW(string name,IntPtr device,IntPtr mode,uint flags,uint access,IntPtr security);
 [DllImport("user32.dll",SetLastError=true)] public static extern bool CloseDesktop(IntPtr desktop);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcessW(string app,StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref Startup startup,out Child child);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool TerminateProcess(IntPtr process,uint code);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
 public static uint ExitCode(IntPtr process){uint code;if(!GetExitCodeProcess(process,out code))throw new Win32Exception();return code;}
 [DllImport("user32.dll",SetLastError=true)] static extern bool SetThreadDesktop(IntPtr desktop);
 [DllImport("user32.dll",SetLastError=true)] static extern bool PostThreadMessageW(uint thread,uint message,IntPtr wp,IntPtr lp);
 [DllImport("kernel32.dll")] static extern IntPtr OpenThread(uint access,bool inherit,uint thread);
 [DllImport("kernel32.dll")] static extern uint GetProcessIdOfThread(IntPtr thread);
 public static int ToggleIsolatedInk(IntPtr desktop,Child child){
  if(ExitCode(child.process)!=259)throw new Exception("Isolated child exited");
  int delivered=0;Exception failure=null;
  var driver=new System.Threading.Thread(delegate(){
   try{
    if(!SetThreadDesktop(desktop))throw new Win32Exception();
    using(var proc=System.Diagnostics.Process.GetProcessById((int)child.processId)){
     foreach(System.Diagnostics.ProcessThread thread in proc.Threads){
      uint id=(uint)thread.Id;IntPtr handle=OpenThread(0x0800,false,id);
      if(handle==IntPtr.Zero)continue;
      try{
       if(GetProcessIdOfThread(handle)==child.processId && PostThreadMessageW(id,0x0312,new IntPtr(0x5102),new IntPtr(0x570001)))delivered++;
      }finally{CloseHandle(handle);}
     }
    }
   }catch(Exception error){failure=error;}
  });
  driver.Start();driver.Join();if(failure!=null)throw failure;return delivered;
 }
 public class WindowInfo{public long handle;public string title;public bool visible;}
 delegate bool EnumWindow(IntPtr window,IntPtr data);
 [DllImport("user32.dll",SetLastError=true)] static extern bool EnumDesktopWindows(IntPtr desktop,EnumWindow callback,IntPtr data);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowTextW(IntPtr hwnd,StringBuilder text,int count);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
 [DllImport("user32.dll",SetLastError=true)] static extern bool PostMessageW(IntPtr hwnd,uint message,IntPtr wp,IntPtr lp);
 [DllImport("kernel32.dll")] static extern void SetLastError(uint code);
 public static WindowInfo[] Windows(IntPtr desktop,uint pid){var rows=new List<WindowInfo>();EnumWindow callback=(hwnd,data)=>{uint owner;GetWindowThreadProcessId(hwnd,out owner);if(owner==pid){var title=new StringBuilder(256);GetWindowTextW(hwnd,title,title.Capacity);rows.Add(new WindowInfo{handle=hwnd.ToInt64(),title=title.ToString(),visible=IsWindowVisible(hwnd)});}return true;};SetLastError(0);if(!EnumDesktopWindows(desktop,callback,IntPtr.Zero)){int code=Marshal.GetLastWin32Error();if(code!=0)throw new Win32Exception(code);}return rows.ToArray();}
 public static void CloseMain(long hwnd,uint pid){uint owner;GetWindowThreadProcessId(new IntPtr(hwnd),out owner);if(owner!=pid)throw new Exception("Window owner changed");if(!PostMessageW(new IntPtr(hwnd),0x0010,IntPtr.Zero,IntPtr.Zero))throw new Win32Exception();}
 public static IntPtr Create(string name){var result=CreateDesktopW(name,IntPtr.Zero,IntPtr.Zero,0,0x1ff,IntPtr.Zero);if(result==IntPtr.Zero)throw new Win32Exception();return result;}
 public static Child Launch(string name,string exe,string root,bool captureError){var startup=new Startup{cb=Marshal.SizeOf(typeof(Startup)),desktop=name,flags=1,show=0};Child child;
  var command=new StringBuilder("\""+exe+"\" --isolated-data \""+root+"\"");
  if(captureError){using(var log=new System.IO.FileStream(root+".child-"+Guid.NewGuid().ToString("N")+".log",System.IO.FileMode.CreateNew,System.IO.FileAccess.Write,System.IO.FileShare.Read|System.IO.FileShare.Inheritable)){
   startup.flags=0x101;
   startup.output=startup.error=log.SafeFileHandle.DangerousGetHandle();
   if(!CreateProcessW(exe,command,IntPtr.Zero,IntPtr.Zero,true,0x08000000,IntPtr.Zero,System.IO.Path.GetDirectoryName(exe),ref startup,out child))throw new Win32Exception();
  }}else if(!CreateProcessW(exe,command,IntPtr.Zero,IntPtr.Zero,false,0x08000000,IntPtr.Zero,System.IO.Path.GetDirectoryName(exe),ref startup,out child))throw new Win32Exception();
  CloseHandle(child.thread);return child;
 }
}
'@
$desktopName='QuickGenTest-'+[guid]::NewGuid().ToString('N')
$desktop=[RichTestDesktop]::Create($desktopName)
$priorMode=$env:QUICKGEN_DIAGNOSTIC;$priorStatus=$env:QUICKGEN_DIAGNOSTIC_STATUS
$priorBrowserArguments=$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$identity=[ordered]@{exe=$candidate;sha256=(Get-FileHash -LiteralPath $candidate).Hash;root=$root;mode=$Mode;desktop=$desktopName;physicalInputTest=$false;startedUtc=[DateTime]::UtcNow.ToString('o');status='starting'}
$identityPath=$root+'.identity.json';$samples=$root+'.samples.jsonl';$child=$null
$sampleLock=$null;$sampleLocked=$false
try{
 if($PluginBaseline -or $PluginCapacity -or $Mode -eq 'tool-protocol'){
  $sampleLock=[Threading.Mutex]::new($false,'Local\QuickGen.OfficialTools.IsolatedSamples')
  try{$sampleLocked=$sampleLock.WaitOne([TimeSpan]::FromMinutes(90))}
  catch [Threading.AbandonedMutexException]{$sampleLocked=$true}
  if(!$sampleLocked){throw 'Other isolated workload is still running; measurement was not started'}
  $identity.startedUtc=[DateTime]::UtcNow.ToString('o')
 }
 $env:QUICKGEN_DIAGNOSTIC=$Mode;$env:QUICKGEN_DIAGNOSTIC_STATUS=Join-Path $root 'native-status.json'
 if($DiagnosticPort){
  $debugFlag='--remote-debugging-port='+$DiagnosticPort
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=if($ProbeEmptyInkSurface){($priorBrowserArguments+' '+$debugFlag).Trim()}else{$debugFlag}
  $identity.diagnosticPort=$DiagnosticPort
 }
 $startupClock=[Diagnostics.Stopwatch]::StartNew()
 $child=[RichTestDesktop]::Launch($desktopName,$candidate,$root,[bool]$CaptureStartupError)
 $env:QUICKGEN_DIAGNOSTIC=$priorMode;$env:QUICKGEN_DIAGNOSTIC_STATUS=$priorStatus
 $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$priorBrowserArguments
 $process=Get-Process -Id $child.processId
 $identity.pid=$process.Id;$identity.status='running';$identity.samples=$samples
 $identity|ConvertTo-Json -Depth 8|Set-Content -LiteralPath $identityPath
 Write-Output ('Started isolated desktop pid='+$process.Id+' root='+$root)
 if($PluginBaseline){
  do{
   $visibleMain=@([RichTestDesktop]::Windows($desktop,$child.processId)|Where-Object {$_.visible -and $_.title -eq 'QuickGen'})
   if($visibleMain.Count -eq 1){break}
   if($process.HasExited -or $startupClock.Elapsed.TotalSeconds -ge 60){throw 'Baseline main window unavailable'}
   Start-Sleep -Milliseconds 20
  }while($true)
  $identity.visibleMainMs=$startupClock.Elapsed.TotalMilliseconds
  if($ReviewToolUi -or $ProbeEmptyInkSurface -or $ProbeMixedDpi){
   $uiFailure=$null
   try{
    $until=[DateTime]::UtcNow.AddSeconds(15)
    do{$listener=Get-NetTCPConnection -State Listen -LocalPort $DiagnosticPort -ErrorAction SilentlyContinue;if(!$listener){Start-Sleep -Milliseconds 150}}while(!$listener -and [DateTime]::UtcNow -lt $until)
    if(!$listener -or @($listener|Where-Object {$_.LocalAddress -notin @('127.0.0.1','::1')}).Count){throw 'Expected a local diagnostic listener'}
    $webPid=[int](@($listener)[0].OwningProcess)
    $tree=@{};Get-CimInstance Win32_Process|ForEach-Object {$tree[[int]$_.ProcessId]=[int]$_.ParentProcessId}
    $ancestors=@();while($webPid -and $webPid -notin $ancestors -and $webPid -ne $child.processId){$ancestors+=$webPid;$webPid=$tree[$webPid]}
    if($webPid -ne $child.processId){throw 'Diagnostic endpoint is outside this isolated process tree'}
    if($ReviewToolUi){
     if($UpgradeToolPackage){node (Join-Path $PSScriptRoot 'review-tool-layout.cjs') $root $DiagnosticPort $UpgradeToolPackage}else{node (Join-Path $PSScriptRoot 'review-tool-layout.cjs') $root $DiagnosticPort}
     if($LASTEXITCODE){throw 'Isolated WebView layout review failed'}
    }
   }catch{$uiFailure=$_.Exception.Message}
  }
  if($InkBaseline){
   try{
    Start-Sleep -Seconds 2
    $identity.inkThreadQueues=[RichTestDesktop]::ToggleIsolatedInk($desktop,$child)
    if(!$identity.inkThreadQueues){throw 'No isolated child queue accepted the ink action'}
   }catch{$identity.loadError=$_.Exception.Message}
  }
 }
 $clock=[Diagnostics.Stopwatch]::StartNew();$lastReport=-60
 $closedDefault=$false
 $transitions=0
 $transitionStart=0
 while(-not $process.HasExited -and $clock.Elapsed.TotalSeconds -lt $TimeoutSeconds){
  $all=Get-CimInstance Win32_Process|Select-Object ProcessId,ParentProcessId,Name,CreationDate
  $created=@{};foreach($row in $all){$created[[int]$row.ProcessId]=$row.CreationDate}
  $ids=[Collections.Generic.HashSet[int]]::new();$null=$ids.Add($process.Id)
  do{$changed=$false;foreach($row in $all){if($ids.Contains([int]$row.ParentProcessId) -and $row.CreationDate -ge $created[[int]$row.ParentProcessId] -and $ids.Add([int]$row.ProcessId)){$changed=$true}}}while($changed)
  $rows=@();foreach($processId in $ids){$p=Get-Process -Id $processId -ErrorAction SilentlyContinue;if($p){$rows+=[ordered]@{pid=$p.Id;name=$p.ProcessName;cpuSeconds=$p.TotalProcessorTime.TotalSeconds;privateBytes=$p.PrivateMemorySize64;workingSetBytes=$p.WorkingSet64}}}
  $sampleTime=$clock.Elapsed.TotalSeconds
  # Attribute graphics before the 30s idle window. Reading Windows GPU counters can take several seconds.
  $roleProbeTime=if($RecordGpuBackend){12}else{30}
  if(($MatchedBaseline -or $RecordGpuBackend -or $AcceptanceLoad -eq 'uninstalled') -and !$identity.processRoles -and $sampleTime -ge $roleProbeTime){
   $identity.processRoles=@(foreach($ownedPid in $ids){
    $ownedProcess=Get-CimInstance Win32_Process -Filter ('ProcessId='+$ownedPid)
    $role=if($ownedPid -eq $process.Id){'host'}elseif($ownedProcess.CommandLine -match '--type=([^\s]+)'){$Matches[1]}else{'browser'}
    $entry=[ordered]@{pid=$ownedPid;role=$role}
    if($RecordGpuBackend -and $role -eq 'gpu-process'){
     $entry.graphicsFlags=@([regex]::Matches($ownedProcess.CommandLine,'--(?:use-angle|use-gl|disable-gpu|ignore-gpu-blocklist)(?:=[^\s"]+)?(?=\s|"|$)') | ForEach-Object {$_.Value})
     $gpuCounters=@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory | Where-Object {$_.Name -like ('pid_'+$ownedPid+'_*')})
     $entry.gpuAdapters=@($gpuCounters | Select-Object Name,DedicatedUsage,SharedUsage,TotalCommitted)
    }
    $entry
   })
  }
  [ordered]@{elapsedSeconds=$sampleTime;processes=$rows}|ConvertTo-Json -Depth 5 -Compress|Add-Content -LiteralPath $samples
  if($clock.Elapsed.TotalSeconds-$lastReport -ge 60){Write-Output ('Isolated test elapsed='+[int]$clock.Elapsed.TotalSeconds+'s');$lastReport=$clock.Elapsed.TotalSeconds}
  $closeAfter=15
  if($MoveNoteAcrossDisplays -and !$identity.notePlacement -and $sampleTime -ge 5){
   Add-Type -AssemblyName System.Windows.Forms
   $previousDpi=[RichTestDesktop]::SetThreadDpiAwarenessContext([IntPtr](-4))
   try{
    $notes=@([RichTestDesktop]::Windows($desktop,$child.processId)|Where-Object {$_.visible -and $_.title -eq '便签'})
    if($notes.Count -ne 1){throw 'Expected one owned note'}
    $hwnd=[IntPtr]$notes[0].handle
    $screens=@([Windows.Forms.Screen]::AllScreens | Sort-Object Primary -Descending)
    if($screens.Count -ne 2){throw 'Expected two screens'}
    $identity.notePlacement=@(foreach($screen in $screens){
     if($ReopenMovedNote -and $screen.Primary){continue}
     $tx=$screen.WorkingArea.Left+220;$ty=$screen.WorkingArea.Top+180
     if(!$ReopenMovedNote -and ![RichTestDesktop]::SetWindowPos($hwnd,[IntPtr]::Zero,$tx,$ty,0,0,0x15)){throw 'Cannot move isolated note'}
     Start-Sleep -Milliseconds 900
     $rect=[RichTestDesktop+Rect]::new()
     if(![RichTestDesktop]::GetWindowRect($hwnd,[ref]$rect)){throw 'Cannot read note bounds'}
     $actualScreen=[Windows.Forms.Screen]::FromHandle($hwnd)
     [ordered]@{monitor=$actualScreen.DeviceName;dpi=[RichTestDesktop]::GetDpiForWindow($hwnd);x=$rect.left;y=$rect.top;width=$rect.right-$rect.left;height=$rect.bottom-$rect.top}
    })
   }finally{[void][RichTestDesktop]::SetThreadDpiAwarenessContext($previousDpi)}
  }
  if($ProbeMixedDpi -and !$uiFailure -and !$identity.mixedDpi -and $sampleTime -ge 5){
   $previousDpi=[RichTestDesktop]::SetThreadDpiAwarenessContext([IntPtr](-4))
   try{
    $identity.inkGeometry=@(foreach($w in [RichTestDesktop]::Windows($desktop,$child.processId)){
     if($w.visible -and $w.title -eq 'QuickGen · 桌面画笔'){
      $rect=[RichTestDesktop+Rect]::new()
      if(![RichTestDesktop]::GetWindowRect([IntPtr]$w.handle,[ref]$rect)){throw 'Cannot inspect ink bounds'}
      [ordered]@{dpi=[RichTestDesktop]::GetDpiForWindow([IntPtr]$w.handle);x=$rect.left;y=$rect.top;width=$rect.right-$rect.left;height=$rect.bottom-$rect.top}
     }
    })
   }finally{[void][RichTestDesktop]::SetThreadDpiAwarenessContext($previousDpi)}
   $probeResult=node (Join-Path $PSScriptRoot 'test-mixed-dpi-ink.cjs') $DiagnosticPort
   if($LASTEXITCODE){$uiFailure='Mixed-DPI ink verification failed'}else{$identity.mixedDpi=$probeResult | ConvertFrom-Json}
  }
  if($ProbeEmptyInkSurface -and !$uiFailure){
   $action=if($sampleTime -ge 205 -and $identity.canvasReduced -and !$identity.canvasRestored){'restore'}elseif($sampleTime -ge 100 -and !$identity.canvasReduced){'reduce'}
   if($action){
    $probeResult=node (Join-Path $PSScriptRoot 'probe-empty-ink-surface.cjs') $DiagnosticPort $action
    if($LASTEXITCODE){$uiFailure='Empty ink canvas probe failed'}else{
     if($action -eq 'reduce'){$identity.canvasReduced=$probeResult | ConvertFrom-Json}else{$identity.canvasRestored=$probeResult | ConvertFrom-Json}
    }
   }
  }
  if($SampleIdle){$closeAfter=330}
  if($CycleInk -and !$closedDefault -and !$identity.loadError -and $transitions -lt 40){
   $ink=@([RichTestDesktop]::Windows($desktop,$child.processId)|Where-Object {$_.title -eq 'QuickGen · 桌面画笔'})
   $visible=@($ink|Where-Object visible).Count
   $capturing=@($ink|Where-Object {$_.visible -and [RichTestDesktop]::AcceptsInkInput($_.handle)}).Count
   $expectCapture=($transitions % 2 -eq 0)
   $expectedCapturing=if($expectCapture){$expectedInkWindows}else{0}
   if($ink.Count -eq $expectedInkWindows -and $visible -eq $expectedInkWindows -and $capturing -eq $expectedCapturing){
    $transitions++
    [ordered]@{step=$transitions;elapsedSeconds=$clock.Elapsed.TotalSeconds;visible=$visible;captureWindows=$capturing;owned=$ink.Count;treePrivateBytes=($rows|ForEach-Object {$_.privateBytes}|Measure-Object -Sum).Sum}|ConvertTo-Json -Compress|Add-Content -LiteralPath ($root+'.cycles.jsonl')
    if($transitions -lt 40 -and ![RichTestDesktop]::ToggleIsolatedInk($desktop,$child)){$identity.loadError='Cycle action was not delivered'}
    $transitionStart=$clock.Elapsed.TotalSeconds
   }elseif($clock.Elapsed.TotalSeconds-$transitionStart -gt 15){$identity.loadError="Ink transition timed out after step $transitions"}
   if($transitions -lt 40 -and !$identity.loadError){$closeAfter=$TimeoutSeconds}
   $identity.verifiedTransitions=$transitions
  }
  if($Mode -eq 'default-launch' -and -not $closedDefault -and $clock.Elapsed.TotalSeconds -ge $closeAfter){
   $windows=@([RichTestDesktop]::Windows($desktop,$child.processId));$main=@($windows|Where-Object {$_.title -eq 'QuickGen' -and $_.visible})
   if($main.Count -ne 1){throw 'Default build did not expose one ready main window on its isolated desktop'}
   if($PluginBaseline){$identity.mainWindowDpi=[RichTestDesktop]::GetDpiForWindow([IntPtr]$main[0].handle)}
   if($NoteBaselineSource){$identity.noteWindows=@($windows|Where-Object {$_.title -eq '便签' -and $_.visible}).Count}
   if($RestoreToolExport -or $LegacyToolSource -or $RestartPluginCrashSource){$identity.noteWindows=@($windows|Where-Object {$_.title -eq '便签' -and $_.visible}).Count}
  if($InkBaseline){$identity.inkWindows=@($windows|Where-Object {$_.title -eq 'QuickGen · 桌面画笔' -and $_.visible}).Count}
   if($CaptureWindows){
    Add-Type -AssemblyName System.Drawing
    $captures=@();$index=0
    foreach($owned in @($windows|Where-Object {$_.visible -and ($_.title -eq '便签' -or $_.title -eq 'QuickGen')})){
     $rect=[RichTestDesktop+Rect]::new();$handle=[IntPtr]::new($owned.handle)
     if(-not [RichTestDesktop]::GetWindowRect($handle,[ref]$rect)){throw 'Cannot read owned window bounds'}
     $bitmap=[Drawing.Bitmap]::new(($rect.right-$rect.left),($rect.bottom-$rect.top));$graphics=[Drawing.Graphics]::FromImage($bitmap);$dc=$graphics.GetHdc()
     try{$copied=[RichTestDesktop]::PrintWindow($handle,$dc,0)}finally{$graphics.ReleaseHdc($dc);$graphics.Dispose()}
     $capture=Join-Path $root ('native-window-'+$index+'.png');$bitmap.Save($capture,[Drawing.Imaging.ImageFormat]::Png);$bitmap.Dispose()
     $captures+=@{title=$owned.title;handle=$owned.handle;path=$capture;apiReturnedSuccess=$copied;visualReview='required; successful API return does not prove WebView content rendered'};$index++
    };$identity.nativeCaptures=$captures
   }
   $identity.nativeWindows=$windows;$identity.closeRequest='WM_CLOSE to owned main; normal save barrier';[RichTestDesktop]::CloseMain($main[0].handle,$child.processId);$closedDefault=$true
  }
  if($CrashAfterProgress){$progressPath=Join-Path $root 'capacity-progress.json';if(Test-Path -LiteralPath $progressPath){$progress=$null;try{$progress=Get-Content -LiteralPath $progressPath -Raw -Encoding UTF8|ConvertFrom-Json}catch{};if($progress.edits -ge 1){
   python (Join-Path $PSScriptRoot 'verify-rich-recovery.py') snapshot $root
   if($LASTEXITCODE -ne 0){throw 'Cannot preserve confirmed pre-crash snapshot'}
   $identity.confirmedEdits=$progress.edits;$identity.status='expected-crash';$identity.elapsedSeconds=$clock.Elapsed.TotalSeconds
   if(-not [RichTestDesktop]::TerminateProcess($child.process,124)){throw 'Cannot inject crash into own child'}
   $process.WaitForExit();$identity.exitCode=[RichTestDesktop]::ExitCode($child.process);$identity|ConvertTo-Json -Depth 8|Set-Content -LiteralPath ($root+'.crash-identity.json') -Encoding UTF8
   if($identity.exitCode -ne 124){throw 'Unexpected crash exit code'};Write-Output ('Injected crash after confirmed edits: '+$root);return
  }}}
  Start-Sleep -Seconds 2;$process.Refresh()
 }
 $identity.elapsedSeconds=$clock.Elapsed.TotalSeconds
 if(-not $process.HasExited){$identity.status='timeout';$identity|ConvertTo-Json -Depth 8|Set-Content -LiteralPath $identityPath;throw 'Isolated diagnostic timed out; failure evidence retained'}
 $process.WaitForExit();$identity.status='exited';$identity.exitCode=[RichTestDesktop]::ExitCode($child.process)
 if($Mode -eq 'default-launch'){
  $identity|ConvertTo-Json -Depth 8|Set-Content -LiteralPath $identityPath -Encoding UTF8
  if($identity.exitCode -ne 0 -or -not $closedDefault){throw 'Default launch / normal close failed'}
  if($MoveNoteAcrossDisplays){
   if($ReopenMovedNote){
    $before=$proof.notePlacement[-1];$after=$identity.notePlacement[0]
    foreach($field in @('monitor','dpi','x','y','width','height')){
     if($before.$field -ne $after.$field){throw "Restored note differs in $field"}
    }
   }elseif($identity.notePlacement.Count -ne 2 -or $identity.notePlacement[0].monitor -eq $identity.notePlacement[1].monitor -or $identity.notePlacement[0].dpi -eq $identity.notePlacement[1].dpi){throw 'Note did not traverse two different DPIs'}
  }
  if($NoteBaselineSource -and $identity.noteWindows -ne 1){throw 'Expected one visible synthetic note window'}
  if($LegacyToolSource){$proof=Get-Content -Raw -Encoding UTF8 -LiteralPath ($root+'.adoption.json')|ConvertFrom-Json;if($identity.noteWindows -ne $proof.residentNotes){throw 'Restored legacy window count differs'}}
  if($RestoreToolExport){
   $inventory=Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $RestoreToolExport 'inventory.json')|ConvertFrom-Json
   $config=Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'config.json')|ConvertFrom-Json
   $expectedNotes=if($OmitNotesPackage -or !$config.toolRegistry.tools.notes.enabled){0}else{@($inventory.notes|Where-Object {$_.resident -and !$_.deleted}).Count}
   if($expectedNotes -ne $identity.noteWindows){throw 'Restored resident note window count differs'}
  }
  if($CycleInk -and ($identity.loadError -or $transitions -ne 40 -or $capturing)){throw "Ink cycle failed after $transitions transitions: $($identity.loadError)"}
  if($InkBaseline -and !$CycleInk -and ($identity.loadError -or !$identity.inkWindows)){throw "Ink window missing: $($identity.loadError)"}
  if($RestartPluginCrashSource){
   python (Join-Path $PSScriptRoot 'recover-interrupted-tool-fixture.py') verify $RestartPluginCrashSource $root
   if($LASTEXITCODE){throw 'Interrupted copy changed on restart'}
  }
  if(($ReviewToolUi -or $ProbeEmptyInkSurface -or $ProbeMixedDpi) -and $uiFailure){throw $uiFailure}
  if($ProbeEmptyInkSurface -and !$identity.canvasRestored){throw 'Canvas comparison did not finish'}
  Write-Output ('PASS default launch '+$identityPath);return
 }
 $identity.resultPath=Join-Path $root 'board-smoke-result.json'
 $identity|ConvertTo-Json -Depth 8|Set-Content -LiteralPath $identityPath -Encoding UTF8
 $result=$null;if(Test-Path -LiteralPath $identity.resultPath){$result=Get-Content -LiteralPath $identity.resultPath -Raw -Encoding UTF8|ConvertFrom-Json}
 if($identity.exitCode -ne 0 -or -not $result.ok){throw ('Diagnostic failed: '+$identityPath)}
 Write-Output ('PASS '+$identityPath)
}finally{
 $env:QUICKGEN_DIAGNOSTIC=$priorMode;$env:QUICKGEN_DIAGNOSTIC_STATUS=$priorStatus
 $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$priorBrowserArguments
 if($child){if(-not ($PluginBaseline -or $PluginCapacity -or $Mode -eq 'tool-protocol') -and $process -and -not $process.HasExited){$null=[RichTestDesktop]::TerminateProcess($child.process,124)};$null=[RichTestDesktop]::CloseHandle($child.process)}
 $null=[RichTestDesktop]::CloseDesktop($desktop)
 if($sampleLocked){$sampleLock.ReleaseMutex()};if($sampleLock){$sampleLock.Dispose()}
}
