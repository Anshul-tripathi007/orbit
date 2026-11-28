; Removes Orbit's per-user Explorer context-menu entries and Send To shortcut on uninstall.
; (They are only created when the user clicks "Install" in Settings.)
!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\*\shell\Orbit"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\Orbit"
  Delete "$APPDATA\Microsoft\Windows\SendTo\Orbit.lnk"
!macroend
