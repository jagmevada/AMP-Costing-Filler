@echo off
rem Downloads the latest AMP Costing Filler into the "extension" folder next to this file. Needs no Git and no login.
setlocal
cd /d "%~dp0"
set "REPO=jagmevada/AMP-Costing-Filler"
set "ZIP=%TEMP%\amp-costing-filler.zip"
set "TAR=%SystemRoot%\System32\tar.exe"

echo Installed version:
if exist "extension\manifest.json" (findstr /c:"\"version\"" "extension\manifest.json") else (echo   none)
echo.
echo Downloading the latest version...
"%SystemRoot%\System32\curl.exe" -fsSL --retry 2 -o "%ZIP%" "https://github.com/%REPO%/archive/refs/heads/main.zip" || goto failed
rem Read the whole zip first, so that a broken download never replaces a working version.
"%TAR%" -tf "%ZIP%" "AMP-Costing-Filler-main/extension/manifest.json" >nul 2>&1 || goto failed
"%TAR%" -xf "%ZIP%" --strip-components=1 "AMP-Costing-Filler-main/extension" || goto failed
del "%ZIP%"

echo.
echo Version now in this folder:
findstr /c:"\"version\"" "extension\manifest.json"
echo.
echo NOW IN CHROME: open chrome://extensions and press the reload arrow on "AMP Costing Filler".
echo First time: turn on Developer mode, press "Load unpacked" and choose this folder:
echo   %~dp0extension
echo.
if not defined AMP_NO_PAUSE pause
exit /b 0

:failed
echo.
echo UPDATE FAILED. Check the internet connection, then try again.
echo.
if not defined AMP_NO_PAUSE pause
exit /b 1
