; Remove only this installed copy's per-user Run entry. Electron Builder passes
; --updated when an installer removes its previous version, so retain opt-in.
!macro customUnInstall
  ${IfNot} ${isUpdated}
    Push $R0
    ClearErrors
    ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "GiovanPets"
    ${IfNot} ${Errors}
      ${If} $R0 == "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ${OrIf} $R0 == '$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\"'
        DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "GiovanPets"
      ${EndIf}
    ${EndIf}
    Pop $R0
  ${EndIf}
!macroend
