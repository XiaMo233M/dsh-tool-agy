@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "E:\DSH\agy-bridge\agy-vm.ps1" %*
exit /b %ERRORLEVEL%
