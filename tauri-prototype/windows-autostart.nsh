; Match the current-user login item owned by src/lifecycle.rs. Do not modify
; Windows StartupApproved: a system-level opt-out stays the user's choice.
!define PETS_LOGIN_RUN "Software\Microsoft\Windows\CurrentVersion\Run"
!define PETS_LOGIN_VALUE "GiovanPetsTauriPrototype"

Var PetsDefaultLogin

!macro NSIS_HOOK_PREINSTALL
  StrCpy $PetsDefaultLogin "0"
  Push $0
  ; Tauri's manual upgrade can remove the uninstall key before this hook.
  ; Its saved install location survives an upgrade and covers that case.
  ReadRegStr $0 SHCTX "${MANUPRODUCTKEY}" ""
  ${If} $UpdateMode != "1"
  ${AndIf} $0 == ""
  ${AndIfNot} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $PetsDefaultLogin "1"
  ${EndIf}
  ; The manual installer can invoke uninstallation without /UPDATE.
  ; Restore a known ON setting if that uninstaller removed our entry.
  ReadRegStr $0 HKCU "${MANUPRODUCTKEY}" "RestorePetsLogin"
  ${If} $0 == "1"
    StrCpy $PetsDefaultLogin "1"
  ${EndIf}
  Pop $0
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $PetsDefaultLogin == "1"
    Push $0
    ReadRegStr $0 HKCU "${PETS_LOGIN_RUN}" "${PETS_LOGIN_VALUE}"
    ${If} $0 == ""
      WriteRegStr HKCU "${PETS_LOGIN_RUN}" "${PETS_LOGIN_VALUE}" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
    ${EndIf}
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "RestorePetsLogin"
    Pop $0
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Keep the entry (or the absence of one) for in-place updates.
  ${If} $UpdateMode != "1"
    Push $0
    ReadRegStr $0 HKCU "${PETS_LOGIN_RUN}" "${PETS_LOGIN_VALUE}"
    ${If} $0 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
    ${OrIf} $0 == "$\"\\?\$INSTDIR\${MAINBINARYNAME}.exe$\""
      ${If} $DeleteAppDataCheckboxState != "1"
        WriteRegStr HKCU "${MANUPRODUCTKEY}" "RestorePetsLogin" "1"
      ${EndIf}
      DeleteRegValue HKCU "${PETS_LOGIN_RUN}" "${PETS_LOGIN_VALUE}"
    ${EndIf}
    Pop $0
  ${EndIf}
!macroend
