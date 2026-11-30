; Keep the released QuickGen 0.1.0 installation and data identity while renaming
; only its visible product/shortcuts. Never delete application data or old exes.
!macro TempKitReadLegacyLocation
  ReadRegStr $R8 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\QuickGen" "InstallLocation"
  ; Tauri stores InstallLocation surrounded by quotes, unlike $INSTDIR.
  StrCpy $R9 $R8 1
  ${If} $R9 == '$\"'
    StrCpy $R9 $R8 1 -1
    ${If} $R9 == '$\"'
      StrLen $R9 $R8
      IntOp $R9 $R9 - 2
      StrCpy $R8 $R8 $R9 1
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $R7 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\TempKit" "InstallLocation"
  ${If} $R7 == ""
    !insertmacro TempKitReadLegacyLocation
    ${If} $R8 != ""
      ReadRegStr $R9 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\QuickGen" "DisplayVersion"
      ${If} $R9 != "0.1.0"
        Abort "Unrecognized legacy installation version. Existing files were preserved."
      ${EndIf}
      ${IfNot} ${FileExists} "$R8\quickgen-desktop.exe"
        Abort "Legacy installation is incomplete. Existing files were preserved."
      ${EndIf}
      StrCpy $INSTDIR $R8
      ; The stock template sets $OUTDIR before invoking this hook.
      SetOutPath $INSTDIR
    ${EndIf}
  ${EndIf}
!macroend

!macro TempKitRenameShortcut DIRECTORY
  !insertmacro IsShortcutTarget "${DIRECTORY}\QuickGen.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $R9
  ${If} $R9 = 1
    ${If} ${FileExists} "${DIRECTORY}\TempKit.lnk"
      !insertmacro IsShortcutTarget "${DIRECTORY}\TempKit.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $R9
      ${If} $R9 = 1
        Delete "${DIRECTORY}\QuickGen.lnk"
      ${EndIf}
    ${Else}
      Rename "${DIRECTORY}\QuickGen.lnk" "${DIRECTORY}\TempKit.lnk"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro TempKitReadLegacyLocation
  ${If} $R8 == $INSTDIR
    !insertmacro TempKitRenameShortcut "$DESKTOP"
    !insertmacro TempKitRenameShortcut "$SMPROGRAMS"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\QuickGen"
    DeleteRegKey HKCU "Software\quickgen\QuickGen"
  ${EndIf}
!macroend
