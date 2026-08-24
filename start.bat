@echo off
rem ---------------------------------------------------------------------
rem  LANDROP - start the server.
rem
rem  Double-click this file. It leaves the window open, because the banner
rem  the server prints is what you need: the address to type into your
rem  phone, and the 6-digit PIN to pair with.
rem
rem  Press Ctrl+C, or close the window, to stop the server.
rem ---------------------------------------------------------------------

setlocal
title LANDROP

rem Run from this file's own folder: the server finds landrop.config.json by
rem walking up from the working directory. /d is not optional - a shortcut
rem launched as administrator otherwise starts in System32.
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo   Node.js is not installed, or is not on PATH.
  echo   LANDROP needs Node 22.5 or newer: https://nodejs.org
  echo.
  pause
  exit /b 1
)

if not exist "package.json" (
  echo.
  echo   This file has been moved out of the LANDROP folder.
  echo   Put start.bat back beside package.json and run it again.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo.
  echo   First run - installing dependencies. This takes a few minutes.
  echo.
  rem `call` matters throughout: npm is a .cmd, and running one from a batch
  rem file without `call` hands over control and never comes back.
  call npm install
  if errorlevel 1 goto failed
)

echo.
echo   Starting LANDROP. Watch for the "lan" line below - that address is
echo   the one to type into your phone's browser. Not "localhost": on a
echo   phone that means the phone.
echo.

rem npm start rebuilds @landrop/shared first. The server imports it from
rem dist, and a stale dist fails at startup rather than at a test.
call npm start
if errorlevel 1 goto stopped

endlocal
exit /b 0

:stopped
echo.
echo   LANDROP has stopped.
echo   If that was not you pressing Ctrl+C, the lines above say why.
echo.
pause
exit /b 1

:failed
echo.
echo   Could not install dependencies. The lines above say why.
echo.
pause
exit /b 1
