@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo No se encontro Node.js. Instala la version requerida por el proyecto.
  pause
  exit /b 1
)
node --no-maglev scripts\defense\navigator.mjs --build --open-browser
if errorlevel 1 (
  echo No se pudo preparar la guia. Revisa el mensaje anterior.
  pause
  exit /b 1
)
endlocal
