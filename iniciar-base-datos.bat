@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
title Konea - Explorador de PostgreSQL
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] No se encontro Node.js. Usa la instalacion del proyecto.
  pause
  exit /b 1
)
node --no-maglev scripts\database-ui\start.mjs %*
set "KONEA_DATABASE_UI_EXIT=%ERRORLEVEL%"
if not "%KONEA_DATABASE_UI_EXIT%"=="0" (
  echo.
  echo No se pudo abrir el explorador. Revisa el mensaje anterior.
  pause
)
exit /b %KONEA_DATABASE_UI_EXIT%
