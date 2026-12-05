; Standalone synthetic prototype. Never used by package.json or electron-builder.
Unicode true
Name "SG1 synthetic architecture prototype"
OutFile "..\..\release\sg1-prototype-setup.exe"
RequestExecutionLevel user
ShowInstDetails show
SilentInstall silent
!include "FileFunc.nsh"

Function .onInit
  ; NSIS itself may unpack its engine/plugins to TEMP before this function.
  ; Reject every argument except the standard silent switch, including /D.
  ${GetParameters} $0
  StrCmp $0 "" allowed
  StrCmp $0 "/S" allowed
  SetErrorLevel 2
  Quit
allowed:
FunctionEnd

Section
  ; Only transient NSIS plugin extraction precedes the helper's admission.
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=prototype.exe "..\..\release\sg1-prototype-helper.exe"
  ClearErrors
  ExecWait '"$PLUGINSDIR\prototype.exe" install' $0
  IfErrors launch_failed
  SetErrorLevel $0
  Goto done
launch_failed:
  SetErrorLevel 2
done:
SectionEnd
