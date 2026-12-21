@echo off
setlocal
rem Shows whether the SideTone Camera FX virtual camera is registered.
"%~dp0bin\camera-fx-vcam-setup.exe" status
exit /b %ERRORLEVEL%
