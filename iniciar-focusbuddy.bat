@echo off
REM Este acceso usa la misma preparación local, seleccionando el modo de escritorio.
setlocal EnableExtensions DisableDelayedExpansion

chcp 65001 >nul
title Konea FocusBuddy - Desarrollo
cd /d "%~dp0"

REM El modo FocusBuddy prepara la API y abre Electron sin necesitar el servidor web de desarrollo.
call "%~dp0iniciar.bat" -FocusBuddy %*
exit /b %ERRORLEVEL%
