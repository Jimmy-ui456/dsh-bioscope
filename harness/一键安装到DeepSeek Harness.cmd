@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
title BioScope - DeepSeek Harness
chcp 65001 >nul
node.exe -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" >nul 2>&1
if errorlevel 1 goto desktop
node.exe harness\install-dsh.mjs
goto finish

:desktop
rem Use the same Electron runtime that ships with the Harness CLI.
powershell.exe -NoProfile -NonInteractive -Command ^
  "$ErrorActionPreference='Stop'; $exe=$null;" ^
  "if ($env:DSH_CLI) { $exe=Join-Path (Split-Path $env:DSH_CLI) '..\..\..\..\DeepSeek Harness.exe' }" ^
  "else { foreach ($name in 'Programs','CommonPrograms','DesktopDirectory','CommonDesktopDirectory') {" ^
  "$folder=[Environment]::GetFolderPath($name); if (-not $folder) { continue };" ^
  "$link=Join-Path $folder 'DeepSeek Harness.lnk'; if (Test-Path -LiteralPath $link) {" ^
  "$path=(New-Object -ComObject WScript.Shell).CreateShortcut($link).TargetPath;" ^
  "if ($path -and (Split-Path $path -Leaf) -eq 'DeepSeek Harness.exe' -and (Test-Path -LiteralPath $path)) { $exe=$path; break } } } };" ^
  "if (-not $exe -or -not (Test-Path -LiteralPath $exe)) { Write-Host 'Please install Node.js 24 or set DSH_CLI to the desktop dsh.cmd path.'; exit 1 };" ^
  "$env:ELECTRON_RUN_AS_NODE='1'; & $exe --expose-internals .\harness\install-dsh.mjs | Out-Host; exit $LASTEXITCODE"

:finish
set "result=%errorlevel%"
echo.
pause
exit /b %result%
