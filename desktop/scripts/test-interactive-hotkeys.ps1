param([Parameter(Mandatory=$true)][string]$PackageDir,[Parameter(Mandatory=$true)][string]$Fixture,[switch]$LeaveOpen)
$ErrorActionPreference='Stop'
$base=(Resolve-Path (Join-Path $PSScriptRoot '../evidence/tool-plugins/p7-acceptance')).Path
$pkg=(Resolve-Path -LiteralPath $PackageDir).Path
$meta=Get-Content -LiteralPath (Join-Path $pkg '交付身份.json') -Encoding utf8 -Raw | ConvertFrom-Json
$zip=Join-Path $pkg $meta.offlineArchive
if((Get-FileHash -LiteralPath $zip).Hash -ne $meta.offlineSHA256){throw 'Package digest mismatch'}
$run=New-Item -ItemType Directory -Path (Join-Path $base ('interactive-hotkeys-'+[guid]::NewGuid().ToString('N')))
Expand-Archive -LiteralPath $zip -DestinationPath $run.FullName
$app=@(Get-ChildItem -LiteralPath $run.FullName -Directory)
if($app.Count -ne 1){throw 'Unexpected package layout'}
$exe=Join-Path $app[0].FullName 'QuickGen.exe'
$launcher=Join-Path $app[0].FullName '试用全局快捷键.cmd'
if((Get-FileHash -LiteralPath $exe).Hash -ne $meta.executableSHA256){throw 'Wrong executable'}
$seed=New-Item -ItemType Directory -Path (Join-Path $base ('shortcut-fixture-'+[guid]::NewGuid().ToString('N')))
python (Join-Path $PSScriptRoot 'restore-tool-fixture.py') $Fixture $seed.FullName --matched-p0 --load=both
if($LASTEXITCODE){throw 'Failed to prepare synthetic notes and tools'}
$data=New-Item -ItemType Directory -Path (Join-Path $app[0].FullName 'isolated-hotkeys-data')
Get-ChildItem -LiteralPath $seed.FullName | ForEach-Object {Copy-Item -LiteralPath $_.FullName -Destination $data.FullName -Recurse}
$configPath=Join-Path $data.FullName 'config.json'
$config=Get-Content -LiteralPath $configPath -Raw -Encoding utf8 | ConvertFrom-Json
$config.layout.edge='right';$config.layout.fraction=0.7
[IO.File]::WriteAllText($configPath,($config|ConvertTo-Json -Depth 40),[Text.UTF8Encoding]::new($false))

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class QgShortcutTrial {
 [DllImport("user32.dll",SetLastError=true)] static extern bool RegisterHotKey(IntPtr h,int id,uint mods,uint key);
 [DllImport("user32.dll",SetLastError=true)] static extern bool UnregisterHotKey(IntPtr h,int id);
 [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flag);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h,StringBuilder title,int len);
 [DllImport("user32.dll",EntryPoint="GetWindowLongW")] static extern int GetWindowLong(IntPtr h,int index);
 delegate bool EnumCallback(IntPtr h,IntPtr l);
 [DllImport("user32.dll")] static extern bool EnumWindows(EnumCallback fn,IntPtr arg);
 [DllImport("user32.dll")] static extern int GetWindowRgn(IntPtr hwnd,IntPtr region);
 [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int a,int b,int c,int d);
 [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
 [DllImport("user32.dll",SetLastError=true)] static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
 [StructLayout(LayoutKind.Sequential)] struct Key {public ushort vk,scan;public uint flags,time;public UIntPtr extra;}
 [StructLayout(LayoutKind.Sequential)] struct Mouse {public int x,y;public uint data,flags,time;public UIntPtr extra;}
 [StructLayout(LayoutKind.Explicit)] struct Body {[FieldOffset(0)]public Mouse mouse;[FieldOffset(0)]public Key key;}
 [StructLayout(LayoutKind.Sequential)] struct Input {public uint type;public Body body;}
 [DllImport("user32.dll",SetLastError=true)] static extern uint SendInput(uint count,Input[] input,int size);
 public static bool Free(int key){
  if(RegisterHotKey(IntPtr.Zero,0x6984,0x4001,(uint)key)){
   if(!UnregisterHotKey(IntPtr.Zero,0x6984))throw new Win32Exception();return true;
  }
  int err=Marshal.GetLastWin32Error();if(err!=1409)throw new Win32Exception(err);return false;
 }
 public static void Press(int key){
  foreach(int k in new int[]{0x10,0x11,0x12,0x5b,0x5c,key})
   if(GetAsyncKeyState(k)<0)throw new Exception("A modifier or test key is currently held");
  if(Free(key))throw new Exception("Test chord is not registered");
  var seq=new Input[4];int[] codes={0x12,key,key,0x12};
  for(int i=0;i<4;i++){seq[i].type=1;seq[i].body.key.vk=(ushort)codes[i];seq[i].body.key.flags=i<2?0u:2u;}
  if(SendInput(4,seq,Marshal.SizeOf(typeof(Input)))!=4)throw new Win32Exception();
 }
 public static IntPtr[] Windows(uint pid,string title,bool capturingOnly){
  var hits=new List<IntPtr>();EnumWindows(delegate(IntPtr h,IntPtr l){uint owner;GetWindowThreadProcessId(h,out owner);
   if(owner==pid && IsWindowVisible(h)){var t=new StringBuilder(128);GetWindowTextW(h,t,128);
    if(t.ToString()==title && (!capturingOnly || (GetWindowLong(h,-20)&32)==0))hits.Add(h);
   }return true;},IntPtr.Zero);return hits.ToArray();
 }
 public static bool Focused(uint pid,string title){
  var h=GetAncestor(GetForegroundWindow(),2);
  return Array.IndexOf(Windows(pid,title,false),h)>=0;
 }
 public static bool FullBoard(uint pid){
  var w=Windows(pid,"QuickGen",false);if(w.Length!=1)throw new Exception("Missing main");
  var region=CreateRectRgn(0,0,0,0);if(region==IntPtr.Zero)throw new Win32Exception();
  try{return GetWindowRgn(w[0],region)==0;}finally{DeleteObject(region);}
 }
 public static void CloseMain(uint pid){
  var w=Windows(pid,"QuickGen",false);if(w.Length!=1)throw new Exception("Expected a single owned main window");
  if(!PostMessage(w[0],0x10,IntPtr.Zero,IntPtr.Zero))throw new Win32Exception();
 }
}
'@
function Wait-For($check,[string]$reason){
 $until=[DateTime]::UtcNow.AddSeconds(20)
 do{if(& $check){return};Start-Sleep -Milliseconds 160}while([DateTime]::UtcNow -lt $until)
 throw $reason
}
function Open-Trial {
 Start-Process -FilePath $launcher -WindowStyle Hidden
 $until=[DateTime]::UtcNow.AddSeconds(20)
 do{
  $procs=@(Get-CimInstance Win32_Process -Filter "Name='QuickGen.exe'" | Where-Object {$_.ExecutablePath -eq $exe})
  if($procs.Count -eq 1 -and $procs[0].CommandLine.Contains('--isolated-global-shortcuts') -and $procs[0].CommandLine.Contains($data.FullName)){return Get-Process -Id $procs[0].ProcessId}
  Start-Sleep -Milliseconds 220
 }while([DateTime]::UtcNow -lt $until)
 throw 'Trial launcher did not start the isolated package'
}
$keys=@(83,87,81)
foreach($k in $keys+49){if(![QgShortcutTrial]::Free($k)){throw "Pre-existing global binding $k; sending no keys"}}
$trial=Open-Trial
$null=$trial.Handle
$proof=[ordered]@{sha256=$meta.executableSHA256;fixture=$data.FullName;pid=$trial.Id;input='Windows SendInput';physicalInput=$false}
try{
 Wait-For {($keys | Where-Object {[QgShortcutTrial]::Free($_)}).Count -eq 0 -and [QgShortcutTrial]::Windows($trial.Id,'便签',$false).Length -eq 1} 'Global bindings or resident note unavailable'
 Wait-For {![QgShortcutTrial]::FullBoard($trial.Id)} 'Main window is not in panel mode'
 Start-Sleep -Milliseconds 700
 [QgShortcutTrial]::Press(81)
 Wait-For {[QgShortcutTrial]::FullBoard($trial.Id)} 'Alt+Q did not open the board'
 Start-Sleep -Milliseconds 500
 if([QgShortcutTrial]::Free(49)){throw 'Board did not register its scoped shortcut'}
 [QgShortcutTrial]::Press(81)
 Wait-For {![QgShortcutTrial]::FullBoard($trial.Id)} 'Alt+Q did not close the board'
 Start-Sleep -Milliseconds 500
 if(![QgShortcutTrial]::Free(49)){throw 'Board did not release its scoped shortcut'}
 $proof.boardOpenedAndClosed=$true
 [QgShortcutTrial]::Press(87)
 Add-Type -AssemblyName System.Windows.Forms
 $screens=[Windows.Forms.Screen]::AllScreens.Count
 Wait-For {[QgShortcutTrial]::Windows($trial.Id,'QuickGen · 桌面画笔',$true).Length -eq $screens} 'Alt+W did not start ink'
 $proof.inkCaptureWindows=$screens
 Start-Sleep -Milliseconds 500
 [QgShortcutTrial]::Press(87)
 Wait-For {[QgShortcutTrial]::Windows($trial.Id,'QuickGen · 桌面画笔',$true).Length -eq 0} 'Alt+W did not release ink'
 Start-Sleep -Milliseconds 500
 [QgShortcutTrial]::Press(83)
 Wait-For {[QgShortcutTrial]::Focused($trial.Id,'便签')} 'Alt+S did not focus the note'
 $proof.noteFocused=$true
}finally{
 if(!$trial.HasExited){[QgShortcutTrial]::CloseMain($trial.Id);if(!$trial.WaitForExit(20000)){throw 'Normal exit did not finish; the trial was retained'}}
 $proof.exitCode=$trial.ExitCode
 $proof | ConvertTo-Json | Set-Content -LiteralPath ($run.FullName+'.result.json') -Encoding utf8
}
if($trial.ExitCode -ne 0){throw 'Unclean trial exit'}
foreach($k in $keys+49){if(![QgShortcutTrial]::Free($k)){throw 'Shortcut not released on exit'}}
$proof.releaseVerified=$true
if($LeaveOpen){
 $ready=Open-Trial
 Wait-For {($keys | Where-Object {[QgShortcutTrial]::Free($_)}).Count -eq 0} 'Reopened trial did not register shortcuts'
 $proof.interactivePid=$ready.Id
}
$proof | ConvertTo-Json | Tee-Object -FilePath ($run.FullName+'.result.json')
