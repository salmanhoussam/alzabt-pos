; Development hold: this is deliberately not an installer or an uninstaller.
; The stock electron-builder template touches $INSTDIR before preInit and the
; stock uninstaller has a separate, destructive path. Do not restore either
; template until their admission boundaries have been independently proved.
!ifdef BUILD_UNINSTALLER
  !error "The SG1 hold script must not build an uninstaller"
!endif
!ifmacrodef preInit
!else
  !error "The SG1 preInit refusal is required"
!endif

RequestExecutionLevel user
Page instfiles

Function .onInit
  !insertmacro preInit
FunctionEnd

; Defense in depth if the hook is accidentally changed. There are no files,
; registry writes, shortcuts, previous-uninstaller calls, or cleanup actions.
Section
  SetErrorLevel 1
  Quit
SectionEnd
