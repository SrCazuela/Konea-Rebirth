@echo off
REM El cierre se solicita al supervisor de nuestra demo; aquí no se matan procesos por nombre.
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"
REM El identificador de la ejecución permite pedir que termine el enlace temporal correspondiente.
node.exe --no-maglev scripts\start-public-demo.mjs --stop
if errorlevel 1 pause
