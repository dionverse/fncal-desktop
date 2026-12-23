Unicode true

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"

!ifndef APP_VERSION
  !define APP_VERSION "0.7.3"
!endif
!ifndef APP_VERSION_4
  !define APP_VERSION_4 "0.7.3.0"
!endif
!ifndef STAGE_DIR
  !error "STAGE_DIR must be defined by build-installer.cjs"
!endif
!ifndef OUT_FILE
  !error "OUT_FILE must be defined by build-installer.cjs"
!endif
!ifndef ICON_FILE
  !define ICON_FILE "${STAGE_DIR}\assets\icon.ico"
!endif

!define APP_NAME "FnCal Desktop"
!define APP_EXE "FnCal Desktop.exe"
!define APP_REG_KEY "Software\FnCal Desktop"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\FnCal Desktop"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\FnCal Desktop"
InstallDirRegKey HKCU "${APP_REG_KEY}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 32
BrandingText "${APP_NAME} ${APP_VERSION}"
Icon "${ICON_FILE}"
UninstallIcon "${ICON_FILE}"

VIProductVersion "${APP_VERSION_4}"
VIAddVersionKey /LANG=2052 "ProductName" "${APP_NAME}"
VIAddVersionKey /LANG=2052 "ProductVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=2052 "FileVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=2052 "FileDescription" "FnCal Desktop 安装程序"
VIAddVersionKey /LANG=2052 "CompanyName" "FnCal Desktop"
VIAddVersionKey /LANG=2052 "LegalCopyright" "MIT License"
VIAddVersionKey /LANG=2052 "OriginalFilename" "FnCal-Desktop-${APP_VERSION}-win32-x64-Setup.exe"

!define MUI_ABORTWARNING
!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_WELCOMEPAGE_TITLE "安装 ${APP_NAME} ${APP_VERSION}"
!define MUI_WELCOMEPAGE_TEXT "FnCal Desktop 是一个轻量、常驻 Windows 桌面的 FnCal CalDAV 月历与任务小组件。$\r$\n$\r$\n安装程序只安装程序文件到当前用户目录，不包含、也不会覆盖你的 FnCal 账号配置与本地数据。$\r$\n$\r$\n点击“下一步”继续。"
!define MUI_DIRECTORYPAGE_TEXT_TOP "请选择 ${APP_NAME} 的安装位置。安装到当前用户目录不需要管理员权限。"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "运行 ${APP_NAME}"
!define MUI_FINISHPAGE_TITLE "${APP_NAME} 安装完成"
!define MUI_FINISHPAGE_TEXT "${APP_NAME} ${APP_VERSION} 已安装到你的电脑。$\r$\n$\r$\n你的 FnCal 账号与本地数据保存在 %APPDATA%\FnCal Desktop，升级或卸载程序不会删除这些数据。"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"

Section "FnCal Desktop" SecMain
  SetShellVarContext current
  SetOverwrite on

  IfSilent running_check_done
  nsExec::ExecToStack 'cmd /c tasklist /FI "IMAGENAME eq FnCal Desktop-bin.exe" /NH | find /I "FnCal Desktop-bin.exe" >nul'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 running_check_done
  MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "FnCal Desktop 正在运行。请先退出程序，然后点击“确定”继续安装。" IDOK running_check_done IDCANCEL running_cancel
  running_cancel:
    Abort
  running_check_done:

  SetOutPath "$INSTDIR"
  File /r "${STAGE_DIR}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\FnCal Desktop"
  CreateShortcut "$SMPROGRAMS\FnCal Desktop\FnCal Desktop.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortcut "$SMPROGRAMS\FnCal Desktop\卸载 FnCal Desktop.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\FnCal Desktop.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0

  WriteRegStr HKCU "${APP_REG_KEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${APP_REG_KEY}" "Version" "${APP_VERSION}"

  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "FnCal Desktop"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE},0"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" "$0"
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$DESKTOP\FnCal Desktop.lnk"
  Delete "$SMPROGRAMS\FnCal Desktop\FnCal Desktop.lnk"
  Delete "$SMPROGRAMS\FnCal Desktop\卸载 FnCal Desktop.lnk"
  RMDir "$SMPROGRAMS\FnCal Desktop"
  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "${APP_REG_KEY}"
  RMDir /r "$INSTDIR"
SectionEnd
