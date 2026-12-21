@echo off
setlocal
rem Installs and registers the bundled SideTone Camera FX virtual camera.
rem A UAC prompt appears because registration writes to HKLM.
"%~dp0bin\camera-fx-vcam-setup.exe" install --elevate
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo Virtual camera installation failed with exit code %RC%.
  pause
)
exit /b %RC%
