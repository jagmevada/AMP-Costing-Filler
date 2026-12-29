@echo off
rem Downloads the latest AMP Costing Filler. Needs no Git and no login.
rem It goes into the "extension" folder next to this file, or into this folder itself when the extension is already here.
setlocal
cd /d "%~dp0"
set "REPO=jagmevada/AMP-Costing-Filler"
set "ZIP=%TEMP%\amp-costing-filler.zip"
set "TAR=%SystemRoot%\System32\tar.exe"
set "DIR=extension"
set "STRIP=1"
if exist "manifest.json" findstr /c:"AMP Costing Filler" "manifest.json" >nul && set "DIR=." && set "STRIP=2"

echo Installed version:
if exist "%DIR%\manifest.json" (findstr /c:"\"version\"" "%DIR%\manifest.json") else (echo   none)
echo.
echo Downloading the latest version...
set "GET=-fsSL --retry 2 -o "%ZIP%" "https://github.com/%REPO%/archive/refs/heads/main.zip""
rem Office networks often block the certificate revocation lookup (CRYPT_E_NO_REVOCATION_CHECK). The certificate itself is still
rem verified. An old curl does not know the option, so then it is tried without.
"%SystemRoot%\System32\curl.exe" --ssl-revoke-best-effort %GET% || "%SystemRoot%\System32\curl.exe" %GET% || goto failed
rem Read the whole zip first, so that a broken download never replaces a working version.
"%TAR%" -tf "%ZIP%" "AMP-Costing-Filler-main/extension/manifest.json" >nul 2>&1 || goto failed
"%TAR%" -xf "%ZIP%" --strip-components=%STRIP% "AMP-Costing-Filler-main/extension" || goto failed
del "%ZIP%"

echo.
echo Version now in this folder:
findstr /c:"\"version\"" "%DIR%\manifest.json"
echo.
echo NOW IN CHROME: open chrome://extensions and press the reload arrow on "AMP Costing Filler".
echo First time: turn on Developer mode, press "Load unpacked" and choose this folder:
if "%DIR%"=="." (echo   %~dp0) else (echo   %~dp0extension)
echo.
if not defined AMP_NO_PAUSE pause
exit /b 0

:failed
echo.
echo UPDATE FAILED. Check the internet connection, then try again.
echo.
if not defined AMP_NO_PAUSE pause
exit /b 1
