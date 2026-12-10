@echo off
setlocal
rem Installs docket-gits' skills into your OpenCode skills folder (see install-opencode-skills.js).
rem "install-opencode-skills.bat uninstall" removes them.

where node >nul 2>nul || (echo Node.js is not on PATH. & exit /b 1)

node "%~dp0install-opencode-skills.js" %*
set "code=%errorlevel%"

rem Keep the window open unless started from a cmd prompt (a double-click would close it before you read the result)
echo %cmdcmdline% | find /i "%~0" >nul && pause
exit /b %code%
