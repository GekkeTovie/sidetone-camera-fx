@echo off
setlocal
rem Unregisters and removes the bundled SideTone Camera FX virtual camera.
"%~dp0bin\camera-fx-vcam-setup.exe" uninstall --elevate
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo Virtual camera removal failed with exit code %RC%.
  pause
)
exit /b %RC%
