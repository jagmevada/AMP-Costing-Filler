@echo off
rem Downloads the latest AMP_MC and AMP_LITHO extensions. Needs no Git and no login.
rem They go into the folders "extension" (AMP_MC) and "AMP_LITHO" next to this file. When this file lies in the folder of one of them, only that one is updated.
setlocal
cd /d "%~dp0"
set "REPO=jagmevada/AMP-Costing-Filler"
set "ROOT=AMP-Costing-Filler-main"
set "ZIP=%TEMP%\amp-costing-filler.zip"
set "TAR=%SystemRoot%\System32\tar.exe"
set "ONE="
if exist "manifest.json" findstr /c:"AMP Costing Filler" "manifest.json" >nul && set "ONE=extension"
if exist "manifest.json" findstr /c:"AMP_LITHO" "manifest.json" >nul && set "ONE=AMP_LITHO"

echo Installed versions:
call :versions
echo.
echo Downloading the latest version...
set "GET=-fsSL --retry 2 -o "%ZIP%" "https://github.com/%REPO%/archive/refs/heads/main.zip""
rem Office networks often block the certificate revocation lookup (CRYPT_E_NO_REVOCATION_CHECK). The certificate itself is still
rem verified. An old curl does not know the option, so then it is tried without.
"%SystemRoot%\System32\curl.exe" --ssl-revoke-best-effort %GET% || "%SystemRoot%\System32\curl.exe" %GET% || goto failed
rem Read the whole zip first, so that a broken download never replaces a working version.
"%TAR%" -tf "%ZIP%" "%ROOT%/extension/manifest.json" "%ROOT%/AMP_LITHO/manifest.json" >nul 2>&1 || goto failed
if defined ONE ("%TAR%" -xf "%ZIP%" --strip-components=2 "%ROOT%/%ONE%" || goto failed) else ("%TAR%" -xf "%ZIP%" --strip-components=1 "%ROOT%/extension" "%ROOT%/AMP_LITHO" || goto failed)
del "%ZIP%"

echo.
echo Versions now in this folder:
call :versions
echo.
echo NOW IN CHROME: open chrome://extensions and press the reload arrow on AMP_MC and AMP_LITHO.
echo First time: turn on Developer mode, press "Load unpacked" and choose the folder. Do this once for each of them:
if defined ONE (echo   %~dp0) else (echo   AMP_MC:    %~dp0extension& echo   AMP_LITHO: %~dp0AMP_LITHO)
echo.
if not defined AMP_NO_PAUSE pause
exit /b 0

:versions
if defined ONE (findstr /c:"\"version\"" "manifest.json" & exit /b 0)
if exist "extension\manifest.json" (echo AMP_MC & findstr /c:"\"version\"" "extension\manifest.json") else (echo AMP_MC none)
if exist "AMP_LITHO\manifest.json" (echo AMP_LITHO & findstr /c:"\"version\"" "AMP_LITHO\manifest.json") else (echo AMP_LITHO none)
exit /b 0

:failed
echo.
echo UPDATE FAILED. Check the internet connection, then try again.
echo.
if not defined AMP_NO_PAUSE pause
exit /b 1
