@echo off
rem Определяет RID по архитектуре хоста (win-x64 / win-arm64) и активирует
rem окружение MSVC. Вызывать через call: setlocal намеренно нет, чтобы RID
rem и переменные MSVC остались у вызывающего.
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" (
    set "RID=win-arm64"
    set "VS_COMPONENT=Microsoft.VisualStudio.Component.VC.Tools.ARM64"
    set "VCVARS_NAME=vcvarsarm64.bat"
) else (
    set "RID=win-x64"
    set "VS_COMPONENT=Microsoft.VisualStudio.Component.VC.Tools.x86.x64"
    set "VCVARS_NAME=vcvars64.bat"
)

rem vswhere: обычный путь на x64 Windows, затем native-arm64 установка VS,
rem затем PATH.
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
if not exist "%VSWHERE%" set "VSWHERE=%ProgramFiles%\Microsoft Visual Studio\Installer\vswhere.exe"
if not exist "%VSWHERE%" for /f "delims=" %%i in ('where vswhere 2^>nul') do set "VSWHERE=%%i"
if not exist "%VSWHERE%" (echo [build] vswhere.exe не найден & exit /b 1)

set "VCVARS="
for /f "usebackq delims=" %%i in (`"%VSWHERE%" -latest -products * -requires %VS_COMPONENT% -find VC\Auxiliary\Build\%VCVARS_NAME%`) do set "VCVARS=%%i"
if not defined VCVARS (echo [build] %VCVARS_NAME% не найден & exit /b 1)
call "%VCVARS%" >nul
where cl >nul 2>&1 || (echo [build] cl.exe не найден после %VCVARS_NAME% & exit /b 1)
exit /b 0
