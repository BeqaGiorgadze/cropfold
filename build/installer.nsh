; Cropfold was called Cropmark up to 0.3. Take the old one away once the new one
; is in place. Its settings stay: src/main/settings.js moves them on first start.
!macro customInstall
  ${If} ${FileExists} "$LOCALAPPDATA\Programs\cropmark\Uninstall Cropmark.exe"
    nsExec::Exec 'taskkill /F /IM Cropmark.exe'
    Pop $0
    Sleep 800
    ExecWait '"$LOCALAPPDATA\Programs\cropmark\Uninstall Cropmark.exe" /S _?=$LOCALAPPDATA\Programs\cropmark' $0
    ${If} $0 == 0
      Delete "$LOCALAPPDATA\Programs\cropmark\Uninstall Cropmark.exe"
      RMDir "$LOCALAPPDATA\Programs\cropmark"
    ${EndIf}
  ${EndIf}
!macroend
