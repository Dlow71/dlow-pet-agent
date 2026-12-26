; The installed 0.6.1 updater passes --updated --force-run without /S.
; Newer clients also pass /S. Keep the normal wizard for initial installs.
!macro customInit
  ${If} ${isUpdated}
  ${AndIf} ${isForceRun}
    SetSilent silent
    ; The outer process of a machine-wide update waits for the elevated copy.
    ; Only the instance doing the installation should display a status window.
    ${If} $hasPerMachineInstallation != "1"
    ${OrIf} ${UAC_IsAdmin}
      ${If} $LANGUAGE == 2052
      ${OrIf} $LANGUAGE == 1028
        Banner::show /NOUNLOAD "正在更新 Waven，稍后自动重启。"
      ${Else}
        Banner::show /NOUNLOAD "Updating Waven. Restarting soon."
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; electron-builder launches the updated app as the original user immediately
; after this hook when both Silent and isForceRun are true.
!macro customInstall
  ${If} ${isUpdated}
  ${AndIf} ${isForceRun}
    Banner::destroy
  ${EndIf}
!macroend
