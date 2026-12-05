; Alzabt POS — custom NSIS hooks (included by electron-builder via build.nsis.include).
;
; On a real uninstall, remove the per-user auto-start entry the app registered with
; app.setLoginItemSettings({ name: "AlzabtPOS-SG1" }) — see src/main/autoStart.ts.
; Skipped during an upgrade (the old version is uninstalled silently by the new installer), so an
; update never switches auto-start off behind the merchant's back.
;
; The sales ledger in %APPDATA%\Alzabt POS SG1 is deliberately NOT deleted by this hook: it is the merchant's
; financial record.
;
; Phase 1: never proceed to the template's old-uninstaller or file extraction until the final
; destination, registry and profile preflight has been implemented and reviewed. The template's
; preInit is earlier than those actions, but it is NOT a complete no-write installer guard: the
; template executes SetOutPath before preInit. Package/install evidence must verify that footprint.
!macro preInit
  !ifndef BUILD_UNINSTALLER
    SetErrorLevel 1
    Quit
  !endif
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "AlzabtPOS-SG1"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "AlzabtPOS-SG1"
  ${endIf}
!macroend
