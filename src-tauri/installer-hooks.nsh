; Closes programs still running from the install folder before files are replaced.
;
; Codex 0.168.0 starts codex-command-runner.exe with CreateProcessWithLogonW.
; The Secondary Logon service creates that process outside Bitácora's job, so
; draining the job does not close it and the runner keeps its own file locked.
; Anything still running from $INSTDIR, and programs it started, is closed here.
; The installer itself is not under $INSTDIR and is never closed.

!include LogicLib.nsh

Var BitacoraPids
Var BitacoraLogged
Var BitacoraImage
Var BitacoraPrefix
Var BitacoraLine
Var BitacoraSelf
Var BitacoraAdded
Var BitacoraSnap
Var BitacoraEntry
Var BitacoraPid
Var BitacoraParent
Var BitacoraTry
Var BitacoraSweep

!macro BitacoraDefineCloser un
  !define CLOSER_ID ${__COUNTER__}

  Function ${un}BitacoraAppendLog
    ReadEnvStr $0 "BITACORA_DATA_DIR"
    ${If} $0 == ""
      StrCpy $0 "$APPDATA\Bitacora"
    ${EndIf}
    CreateDirectory "$0\logs"
    ; FILE_APPEND_DATA + FILE_SHARE_READ/WRITE/DELETE + OPEN_ALWAYS.
    System::Call 'kernel32::CreateFileW(w "$0\logs\servidor.log", i 4, i 7, p 0, i 4, i 0, p 0) p.r1'
    ${If} $1 = 0
    ${OrIf} $1 = -1
      Return
    ${EndIf}
    System::Call 'kernel32::WideCharToMultiByte(i 65001, i 0, w "$BitacoraLine", i -1, p 0, i 0, p 0, p 0) i.r2'
    System::Alloc $2
    Pop $3
    ${If} $3 <> 0
      System::Call 'kernel32::WideCharToMultiByte(i 65001, i 0, w "$BitacoraLine", i -1, p r3, i r2, p 0, p 0) i.r2'
      ${If} $2 > 1
        IntOp $2 $2 - 1
        System::Call 'kernel32::WriteFile(p r1, p r3, i r2, *i .r4, p 0)'
      ${EndIf}
      System::Free $3
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r1)'
  FunctionEnd

  Function ${un}BitacoraQuery
    StrCpy $BitacoraImage ""
    System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i $BitacoraPid) p.r6'
    ${If} $6 = 0
      Return
    ${EndIf}
    System::Call 'kernel32::QueryFullProcessImageNameW(p r6, i 0, w .r7, *i 1024) i.r5'
    ${If} $5 <> 0
      StrCpy $BitacoraImage $7
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r6)'
  FunctionEnd

  ; Adds programs whose executable is under $BitacoraPrefix, then programs
  ; those started. One call sees only parents already listed, so the caller
  ; repeats until nothing new appears.
  Function ${un}BitacoraCollect
    System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p.s'
    Pop $BitacoraSnap
    ${If} $BitacoraSnap = 0
    ${OrIf} $BitacoraSnap = -1
      Return
    ${EndIf}
    System::Alloc 592
    Pop $BitacoraEntry
    ${If} $BitacoraEntry = 0
      System::Call 'kernel32::CloseHandle(p $BitacoraSnap)'
      Return
    ${EndIf}
    System::Call '*$BitacoraEntry(i 556)'
    System::Call 'kernel32::Process32FirstW(p $BitacoraSnap, p $BitacoraEntry) i.r2 ?e'
    Pop $3
    ${If} $2 = 0
      ${If} $3 <> 18
        StrCpy $BitacoraLine "[instalador] No pude revisar los programas abiertos: Windows $3.$\r$\n"
        Call ${un}BitacoraAppendLog
      ${EndIf}
      Goto collect_done_${CLOSER_ID}
    ${EndIf}
    ${Do}
      System::Call '*$BitacoraEntry(i, i, i .r3, i, i, i, i .r4)'
      StrCpy $BitacoraPid $3
      StrCpy $BitacoraParent $4
      ${If} $BitacoraPid <> $BitacoraSelf
      ${AndIf} $BitacoraPid <> 0
        System::Call 'shlwapi::StrStrIW(w "$BitacoraPids", w "|$BitacoraPid|") p.r5'
        ${If} $5 = 0
          Call ${un}BitacoraQuery
          StrCpy $6 0
          ${If} $BitacoraImage != ""
            StrLen $8 $BitacoraPrefix
            System::Call 'kernel32::CompareStringOrdinal(w "$BitacoraImage", i r8, w "$BitacoraPrefix", i r8, i 1) i.r9'
            ${If} $9 = 2
              StrCpy $6 1
            ${EndIf}
          ${EndIf}
          ${If} $6 = 0
            System::Call 'shlwapi::StrStrIW(w "$BitacoraPids", w "|$BitacoraParent|") p.r5'
            ${If} $5 <> 0
              StrCpy $6 1
            ${EndIf}
          ${EndIf}
          ${If} $6 = 1
            StrCpy $BitacoraPids "$BitacoraPids$BitacoraPid|"
            StrCpy $BitacoraAdded 1
            System::Call 'shlwapi::StrStrIW(w "$BitacoraLogged", w "|$BitacoraPid|") p.r5'
            ${If} $5 = 0
              StrCpy $BitacoraLogged "$BitacoraLogged$BitacoraPid|"
              ${If} $BitacoraImage == ""
                StrCpy $BitacoraImage "pid $BitacoraPid"
              ${EndIf}
              StrCpy $BitacoraLine "[instalador] Encontré un programa que seguía abierto: $BitacoraImage$\r$\n"
              Call ${un}BitacoraAppendLog
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}
      System::Call 'kernel32::Process32NextW(p $BitacoraSnap, p $BitacoraEntry) i.r2'
    ${LoopWhile} $2 <> 0
    collect_done_${CLOSER_ID}:
    System::Free $BitacoraEntry
    System::Call 'kernel32::CloseHandle(p $BitacoraSnap)'
  FunctionEnd

  Function ${un}BitacoraTerminateListed
    System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p.s'
    Pop $BitacoraSnap
    ${If} $BitacoraSnap = 0
    ${OrIf} $BitacoraSnap = -1
      Return
    ${EndIf}
    System::Alloc 592
    Pop $BitacoraEntry
    ${If} $BitacoraEntry = 0
      System::Call 'kernel32::CloseHandle(p $BitacoraSnap)'
      Return
    ${EndIf}
    System::Call '*$BitacoraEntry(i 556)'
    System::Call 'kernel32::Process32FirstW(p $BitacoraSnap, p $BitacoraEntry) i.r2'
    ${DoWhile} $2 <> 0
      System::Call '*$BitacoraEntry(i, i, i .r3)'
      StrCpy $BitacoraPid $3
      ${If} $BitacoraPid <> $BitacoraSelf
      ${AndIf} $BitacoraPid <> 0
        System::Call 'shlwapi::StrStrIW(w "$BitacoraPids", w "|$BitacoraPid|") p.r5'
        ${If} $5 <> 0
          System::Call 'kernel32::OpenProcess(i 1, i 0, i $BitacoraPid) p.r6'
          ${If} $6 <> 0
            System::Call 'kernel32::TerminateProcess(p r6, i 1)'
            System::Call 'kernel32::CloseHandle(p r6)'
          ${EndIf}
        ${EndIf}
      ${EndIf}
      System::Call 'kernel32::Process32NextW(p $BitacoraSnap, p $BitacoraEntry) i.r2'
    ${Loop}
    System::Free $BitacoraEntry
    System::Call 'kernel32::CloseHandle(p $BitacoraSnap)'
  FunctionEnd

  Function ${un}BitacoraNoteLeft
    System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p.s'
    Pop $BitacoraSnap
    ${If} $BitacoraSnap = 0
    ${OrIf} $BitacoraSnap = -1
      Return
    ${EndIf}
    System::Alloc 592
    Pop $BitacoraEntry
    ${If} $BitacoraEntry = 0
      System::Call 'kernel32::CloseHandle(p $BitacoraSnap)'
      Return
    ${EndIf}
    System::Call '*$BitacoraEntry(i 556)'
    System::Call 'kernel32::Process32FirstW(p $BitacoraSnap, p $BitacoraEntry) i.r2'
    ${DoWhile} $2 <> 0
      System::Call '*$BitacoraEntry(i, i, i .r3)'
      StrCpy $BitacoraPid $3
      System::Call 'shlwapi::StrStrIW(w "$BitacoraPids", w "|$BitacoraPid|") p.r5'
      ${If} $5 <> 0
        Call ${un}BitacoraQuery
        ${If} $BitacoraImage == ""
          StrCpy $BitacoraImage "pid $BitacoraPid"
        ${EndIf}
        StrCpy $BitacoraLine "[instalador] No pude cerrarlo: $BitacoraImage$\r$\n"
        Call ${un}BitacoraAppendLog
      ${EndIf}
      System::Call 'kernel32::Process32NextW(p $BitacoraSnap, p $BitacoraEntry) i.r2'
    ${Loop}
    System::Free $BitacoraEntry
    System::Call 'kernel32::CloseHandle(p $BitacoraSnap)'
  FunctionEnd

  Function ${un}BitacoraFill
    StrCpy $BitacoraPids "|"
    StrCpy $BitacoraSweep 0
    ${Do}
      StrCpy $BitacoraAdded 0
      Call ${un}BitacoraCollect
      IntOp $BitacoraSweep $BitacoraSweep + 1
      ${If} $BitacoraAdded = 0
      ${OrIf} $BitacoraSweep >= 8
        ${ExitDo}
      ${EndIf}
    ${Loop}
  FunctionEnd

  Function ${un}BitacoraCloseRunning
    ${If} $INSTDIR == ""
      Return
    ${EndIf}
    StrCpy $BitacoraPrefix $INSTDIR
    StrCpy $0 $BitacoraPrefix 1 -1
    ${If} $0 == "\"
      StrCpy $BitacoraPrefix $BitacoraPrefix -1
    ${EndIf}
    StrCpy $BitacoraPrefix "$BitacoraPrefix\"
    StrLen $0 $BitacoraPrefix
    ${If} $0 <= 3
      Return
    ${EndIf}
    System::Call 'kernel32::GetCurrentProcessId() i.s'
    Pop $BitacoraSelf
    StrCpy $BitacoraLogged "|"
    StrCpy $BitacoraTry 0
    ${Do}
      Call ${un}BitacoraFill
      ${If} $BitacoraPids == "|"
        Return
      ${EndIf}
      Call ${un}BitacoraTerminateListed
      Sleep 250
      IntOp $BitacoraTry $BitacoraTry + 1
    ${LoopUntil} $BitacoraTry >= 32
    Call ${un}BitacoraFill
    ${If} $BitacoraPids == "|"
      Return
    ${EndIf}
    Call ${un}BitacoraNoteLeft
    MessageBox MB_OK|MB_ICONEXCLAMATION \
      "No pude continuar porque quedó algo de Bitácora abierto. Cerrá Bitácora si la ves, esperá un momento y volvé a probar. Si vuelve a fallar, pedí ayuda a quien te instaló Bitácora." /SD IDOK
    Abort
  FunctionEnd

  !undef CLOSER_ID
!macroend

!insertmacro BitacoraDefineCloser ""
!insertmacro BitacoraDefineCloser "un."

!macro NSIS_HOOK_PREINSTALL
  Call BitacoraCloseRunning
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Call un.BitacoraCloseRunning
!macroend
