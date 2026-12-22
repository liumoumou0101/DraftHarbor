@echo off
setlocal
set "DRAFTHARBOR_DATA_ROOT=%~dp0"
set "DRAFTHARBOR_PROFILE_ROOT=%APPDATA%\draftharbor-desktop"
set "DRAFTHARBOR_PROGRAM=%~dp0release\reader-illustrated-20261127-v2\win-unpacked\DraftHarbor.exe"

if not exist "%DRAFTHARBOR_PROGRAM%" (
    echo [ERROR] The latest DraftHarbor build was not found.
    pause
    exit /b 1
)

start "" "%DRAFTHARBOR_PROGRAM%" --user-data-dir="%DRAFTHARBOR_PROFILE_ROOT%"
endlocal
