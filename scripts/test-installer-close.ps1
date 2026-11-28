param(
    [string] $MakeNsis = (Join-Path $env:LOCALAPPDATA 'tauri\NSIS\makensis.exe')
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$scratch = Join-Path $root ".local\installer-close-$([guid]::NewGuid().ToString('n'))"
New-Item -ItemType Directory -Path $scratch | Out-Null
$outside = $null
$sleeper = $null
try {
    $hooks = Join-Path $root 'src-tauri\installer-hooks.nsh'
    $script = @'
Unicode true
Name "Bitacora close running programs"
OutFile "fixture.exe"
RequestExecutionLevel user
SilentInstall silent
!include LogicLib.nsh
!include "HOOKS_PATH"

Section
  ReadEnvStr $INSTDIR "BITACORA_FIXTURE_DIR"
  ${If} $INSTDIR == ""
    Abort
  ${EndIf}
  Call BitacoraCloseRunning
  WriteUninstaller "$EXEDIR\uninstall.exe"
SectionEnd

Section "Uninstall"
  ReadEnvStr $INSTDIR "BITACORA_FIXTURE_DIR"
  Call un.BitacoraCloseRunning
SectionEnd
'@
    $fixture = Join-Path $scratch 'fixture.nsi'
    [IO.File]::WriteAllText($fixture, $script.Replace('HOOKS_PATH', $hooks.Replace('\', '\\')), (New-Object Text.UTF8Encoding $true))
    & $MakeNsis /V2 /WX /INPUTCHARSET UTF8 $fixture
    if ($LASTEXITCODE -ne 0) { throw "NSIS compilation failed ($LASTEXITCODE)" }

    $install = Join-Path $scratch 'Bitácora'
    $runtime = New-Item -ItemType Directory -Path (Join-Path $install 'runtime')
    $node = (Get-Command node -ErrorAction Stop).Source
    $helper = Join-Path $runtime.FullName 'node.exe'
    Copy-Item -LiteralPath $node -Destination $helper
    $logDir = Join-Path $scratch 'logs'
    New-Item -ItemType Directory -Path $logDir | Out-Null
    $log = Join-Path $logDir 'servidor.log'
    $utf8 = New-Object Text.UTF8Encoding $false
    [IO.File]::WriteAllText($log, "previous entry$([Environment]::NewLine)", $utf8)

    $sleeperErr = Join-Path $scratch 'sleeper-err.txt'
    # No comma in the argument: Start-Process splits ArgumentList on commas.
    $sleeper = Start-Process -FilePath $helper -ArgumentList @('-e', 'while(true){}') -WindowStyle Hidden -RedirectStandardError $sleeperErr -PassThru
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    while (-not $sleeper.HasExited -and [DateTime]::UtcNow -lt $deadline -and -not (Get-Process -Id $sleeper.Id -ErrorAction SilentlyContinue)) {
        Start-Sleep -Milliseconds 50
    }
    if ($sleeper.HasExited) {
        $reason = if (Test-Path $sleeperErr) { Get-Content -Raw $sleeperErr } else { '' }
        throw "The runtime program exited before the installer ran ($($sleeper.ExitCode)). $reason"
    }
    $outside = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/d', '/c', 'ping 127.0.0.1 -n 40 >nul' -WindowStyle Hidden -PassThru

    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = Join-Path $scratch 'fixture.exe'
    $start.UseShellExecute = $false
    $start.WindowStyle = 'Hidden'
    $start.EnvironmentVariables['BITACORA_DATA_DIR'] = $scratch
    $start.EnvironmentVariables['BITACORA_FIXTURE_DIR'] = $install
    $run = [Diagnostics.Process]::Start($start)
    try { $run.WaitForExit() } finally { $code = $run.ExitCode; $run.Dispose() }
    if ($code -ne 0) { throw "The installer should close the runtime program and finish (exit $code). Log: $([IO.File]::ReadAllText($log, $utf8))" }
    if (-not $sleeper.HasExited) { throw "The program running from the install folder is still open. Log: $([IO.File]::ReadAllText($log, $utf8))" }
    # The update fails when this file stays locked. Replacing it is the check.
    [IO.File]::WriteAllBytes($helper, [byte[]](1, 2, 3))
    if ($outside.HasExited) { throw 'A program outside the install folder was closed' }

    $lines = [IO.File]::ReadAllLines($log, $utf8)
    $helperPattern = [regex]::Escape($helper)
    if ($lines.Count -lt 2 -or $lines[0] -ne 'previous entry' -or
        -not ($lines | Where-Object { $_ -match "Encontré un programa que seguía abierto: $helperPattern" })) {
        throw "Expected the previous log entry and the runtime program that was found: $($lines -join ' | ')"
    }
    if ($lines | Where-Object { $_ -match [regex]::Escape("$env:SystemRoot\System32\cmd.exe") }) {
        throw "The log names a program outside the install folder: $($lines -join ' | ')"
    }
    Write-Output 'Installer close test passed'
} finally {
    foreach ($process in @($sleeper, $outside)) {
        if ($process -and -not $process.HasExited) {
            try { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue } catch {}
        }
        if ($process) { $process.Dispose() }
    }
    Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
}
