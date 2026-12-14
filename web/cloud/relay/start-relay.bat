@echo off
title osu login relay - keep this window open
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 set "PATH=F:\KimiData\daimon-share\daimon\command-process-owner\bin;%PATH%"

rem External per-user config. OSL_RELAY_ENV_FILE may name another absolute external path.
for /f "delims=" %%p in ('node config-path.cjs') do set "RELAY_ENV_PATH=%%p"
if not defined RELAY_ENV_PATH exit /b 1
if not exist "%RELAY_ENV_PATH%" (
  echo Missing external relay config: %RELAY_ENV_PATH%
  echo Copy relay.env.example to that external location and restrict its permissions.
  pause
  exit /b 1
)
for /f "usebackq eol=# tokens=1,* delims==" %%a in ("%RELAY_ENV_PATH%") do set "%%a=%%b"

echo [1/2] Starting relay on 127.0.0.1:%PORT% ...
powershell -NoProfile -Command "Start-Process -FilePath (Get-Command node).Source -ArgumentList 'osu-exchange-relay.mjs' -WorkingDirectory (Get-Location).Path -WindowStyle Hidden"
ping -n 3 127.0.0.1 >nul

echo [2/2] Opening public tunnel, please wait about 10 seconds ...
echo.
echo  ===========================================================
echo   When you see an address like:  https://xxxx.trycloudflare.com
echo   copy it and send it to Kimi.
echo  ===========================================================
echo.
cloudflared.exe tunnel --url http://localhost:%PORT% --no-autoupdate
echo.
echo Tunnel exited. If there is an error message above, send it to Kimi.
pause
