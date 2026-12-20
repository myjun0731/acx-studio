@echo off
setlocal DisableDelayedExpansion
if "%~1"=="" goto usage
if not exist "%~f1\.git" goto usage
echo Open a trusted Git project with source editing and workflow controls?
echo "%~f1"
choice /C YN /N /M "Allow editing [Y/N]? "
if not "%errorlevel%"=="1" exit /b 1
node "%~dp0apps\studio\launch.mjs" open --project "%~f1" --control --editor
if errorlevel 1 pause
exit /b
:usage
echo Drag a trusted Git project folder onto Open-Studio.cmd.
pause
exit /b 1
