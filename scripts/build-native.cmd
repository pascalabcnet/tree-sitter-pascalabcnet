@echo off
rem Сборка нативных библиотек для Windows (RID по архитектуре хоста:
rem win-x64 / win-arm64): tree-sitter runtime, парсер PascalABC.NET
rem и (опционально) тестовые фикстуры.
rem Использование: scripts\build-native.cmd [--with-fixtures]
setlocal
cd /d "%~dp0.."

rem Найти MSVC и получить RID (win-x64 / win-arm64) в окружение
call "%~dp0vcvars-env.cmd" || exit /b 1
set OUT=build\runtimes\%RID%\native
if not exist "%OUT%" mkdir "%OUT%"

rem 1) tree-sitter runtime (13 исходников lib/src, без lib.c-амальгамации)
cl /nologo /O2 /utf-8 /LD /I external\tree-sitter\lib\include /I external\tree-sitter\lib\src ^
    external\tree-sitter\lib\src\alloc.c ^
    external\tree-sitter\lib\src\get_changed_ranges.c ^
    external\tree-sitter\lib\src\language.c ^
    external\tree-sitter\lib\src\lexer.c ^
    external\tree-sitter\lib\src\node.c ^
    external\tree-sitter\lib\src\parser.c ^
    external\tree-sitter\lib\src\point.c ^
    external\tree-sitter\lib\src\query.c ^
    external\tree-sitter\lib\src\stack.c ^
    external\tree-sitter\lib\src\subtree.c ^
    external\tree-sitter\lib\src\tree.c ^
    external\tree-sitter\lib\src\tree_cursor.c ^
    external\tree-sitter\lib\src\wasm_store.c ^
    /Fe:%OUT%\tree-sitter.dll /link /DEF:native\tree-sitter.def
if errorlevel 1 exit /b 1

rem 2) Парсер PascalABC.NET (/utf-8 обязателен: в grammar.js юникодные литералы)
cl /nologo /O2 /utf-8 /LD src\parser.c src\scanner.c /I src /Fe:%OUT%\tree-sitter-pascalabcnet.dll
if errorlevel 1 exit /b 1

rem 3) Тестовые фикстуры для чужих тестов биндингов (по флагу)
if "%~1"=="--with-fixtures" (
    for %%g in (javascript c json python html rust bash cpp) do (
        echo [build] fixture tree-sitter-%%g
        if exist "external\tree-sitter-%%g\src\scanner.c" (
            cl /nologo /O2 /utf-8 /LD external\tree-sitter-%%g\src\parser.c external\tree-sitter-%%g\src\scanner.c /I external\tree-sitter-%%g\src /Fe:%OUT%\tree-sitter-%%g.dll
        ) else (
            cl /nologo /O2 /utf-8 /LD external\tree-sitter-%%g\src\parser.c /I external\tree-sitter-%%g\src /Fe:%OUT%\tree-sitter-%%g.dll
        )
        if errorlevel 1 exit /b 1
    )
    rem TypeScript: два языка в одном репозитории (typescript/ и tsx/)
    for %%g in (typescript tsx) do (
        echo [build] fixture tree-sitter-%%g
        cl /nologo /O2 /utf-8 /LD external\tree-sitter-typescript\%%g\src\parser.c external\tree-sitter-typescript\%%g\src\scanner.c /I external\tree-sitter-typescript\%%g\src /Fe:%OUT%\tree-sitter-%%g.dll
        if errorlevel 1 exit /b 1
    )
)

del /q *.obj *.exp *.lib 2>nul
if not exist "%OUT%\tree-sitter-pascalabcnet.dll" (echo [build] DLL не создана: %OUT%\tree-sitter-pascalabcnet.dll & exit /b 1)
echo [build] OK: нативные библиотеки в %CD%\%OUT%