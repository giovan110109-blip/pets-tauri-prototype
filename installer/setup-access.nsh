!ifndef BUILD_UNINSTALLER
!include "LogicLib.nsh"
!include "nsDialogs.nsh"
Var PetsAccessEdit
Var PetsAccessDlg

!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customInit
  ; Only an actual installed copy may update silently; fresh installs need the key page.
  ${If} ${Silent}
    StrCpy $0 "0"
    ${If} ${isUpdated}
      IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 +2
      StrCpy $0 "1"
    ${EndIf}
    ${If} $0 != "1"
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
!macroend

!macro customPageAfterChangeDir
  Page custom PetsAccessPage PetsAccessLeave
!macroend

; Delay function expansion until electron-builder has registered NSIS plugins.
!macro customHeader
Function PetsAccessPage
  ; 覆盖安装沿用桌宠已有的本机数据和设备密钥，无需每次更新都重新填写。
  IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 +2
  Abort
  !insertmacro MUI_HEADER_TEXT "配置桌宠更新" "先验证这台电脑的设备密钥，再继续安装"
  nsDialogs::Create 1018
  Pop $PetsAccessDlg
  ${If} $PetsAccessDlg == error
    SetErrorLevel 3
    Quit
  ${EndIf}
  ${NSD_CreateLabel} 0u 5u 100% 31u "请粘贴发送者提供的设备密钥（以 pet_ 开头）。这是用于以后更新的密钥，不是限时下载链接。"
  Pop $0
  ${NSD_CreatePassword} 0u 42u 100% 14u ""
  Pop $PetsAccessEdit
  ${NSD_Edit_SetTextLimit} $PetsAccessEdit 128
  ${NSD_CreateLabel} 0u 67u 100% 28u "点击下一步验证。通过后密钥会加密保存在当前 Windows 账号，之后更新不必重新输入。"
  Pop $0
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${WM_SETTEXT} 0 "STR:验证并安装"
  nsDialogs::Show
FunctionEnd

Function PetsAccessLeave
  InitPluginsDir
  File "/oname=$PLUGINSDIR\pets-validate-access.ps1" "${PROJECT_DIR}\installer\validate-access.ps1"
  ${NSD_GetText} $PetsAccessEdit $0
  ; Inherit the key only in the helper environment, never in process arguments or logs.
  System::Call 'kernel32::SetEnvironmentVariableW(w "GIOVAN_PETS_SETUP_ACCESS", w r0) i.r1'
  StrCpy $0 ""
  ${If} $1 == 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "无法读取设备密钥，请重试。"
    Abort
  ${EndIf}
  nsExec::Exec /TIMEOUT=20000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "$PLUGINSDIR\pets-validate-access.ps1"'
  Pop $R9
  System::Call 'kernel32::SetEnvironmentVariableW(w "GIOVAN_PETS_SETUP_ACCESS", p 0) i.r0'
  ${If} $R9 == "0"
    ${NSD_SetText} $PetsAccessEdit ""
    Return
  ${EndIf}
  ${If} $R9 == "10"
  ${OrIf} $R9 == "11"
    MessageBox MB_OK|MB_ICONEXCLAMATION "设备密钥格式不正确、无效或已被撤销。请让发送者提供此电脑的有效密钥。"
  ${ElseIf} $R9 == "13"
    MessageBox MB_OK|MB_ICONEXCLAMATION "密钥已验证，但无法为当前 Windows 账号加密保存。安装未继续，请检查账号和磁盘权限。"
  ${Else}
    MessageBox MB_OK|MB_ICONEXCLAMATION "暂时无法验证设备密钥。请确认网络可访问更新服务器，然后重试。"
  ${EndIf}
  Abort
FunctionEnd
!macroend
!endif
