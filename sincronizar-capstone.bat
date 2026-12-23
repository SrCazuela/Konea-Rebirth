@echo off
REM El acceso ejecuta la consola de sincronización con las opciones que reciba el usuario.
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
title Konea - Sincronizacion de Capstone
cd /d "%~dp0"
REM La configuración local decide las dos carpetas; el resultado conserva los conflictos para su revisión.
node "%~dp0scripts\capstone\sync.mjs" %*
set "KONEA_SYNC_EXIT=%ERRORLEVEL%"
if not "%KONEA_SYNC_EXIT%"=="0" echo Revisa el resultado y los conflictos antes de volver a sincronizar.
REM Al abrir con doble clic dejamos visible el resultado antes de cerrar la ventana.
if "%~1"=="" pause
exit /b %KONEA_SYNC_EXIT%
