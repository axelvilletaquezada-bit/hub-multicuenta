@echo off
title Hub Multicuenta
cd /d "%~dp0"
where npm >nul 2>&1 || (
  echo.
  echo [ERROR] Falta Node.js. Instalalo con:   winget install OpenJS.NodeJS.LTS
  echo o desde https://nodejs.org y vuelve a abrir este archivo.
  pause & exit /b 1
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo Primera vez: instalando Electron ^(unos 250 MB, tarda un par de minutos^)...
  call npm install --no-audit --no-fund --loglevel=error
  rem npm a veces no ejecuta la descarga del binario: se lanza a mano
  if not exist "node_modules\electron\dist\electron.exe" node node_modules\electron\install.js
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo [ERROR] No se pudo instalar Electron. Revisa tu conexion e intentalo otra vez.
  pause & exit /b 1
)
start "" "node_modules\electron\dist\electron.exe" .
