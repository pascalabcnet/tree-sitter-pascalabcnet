# tree-sitter-pascalabcnet

[![NuGet](https://img.shields.io/nuget/v/PascalABCNet.TreeSitter)](https://www.nuget.org/packages/PascalABCNet.TreeSitter)

Tree-sitter грамматика языка PascalABC.NET + .NET-биндинги + нативный парсер.

Используется для быстрого отказоустойчивого разбора исходников PascalABC.NET
(в т.ч. неполных, в процессе редактирования) — например, в LLM-плагине
full-line completion для LSP-сервера PascalABC.NET.

Грамматика произведена от [Isopod/tree-sitter-pascal](https://github.com/Isopod/tree-sitter-pascal)
(MIT) и расширена конструкциями PascalABC.NET: стрелочные лямбды `x -> x + 1`,
функциональные типы `T1->T2`, `match` с деструкторами, `foreach`, `auto class`,
`extensionmethod`, кортежи, null-safe доступ `a?.b` и др. Над добавлениями
конструкций PascalABC.NET ранее работал Данил Гордиенко.

## Структура

    grammar.js                  грамматика (единственный источник истины)
    src/                        parser.c (сгенерирован), scanner.c (внешние токены: lambdaArrow, ppElseBlock, literalFormatString, literalFormatMultilineString)
    test/corpus/                корпусные тесты (tree-sitter test)
    test/scanner_test.c         unit тесты сканнера
    external/                   субмодули: tree-sitter runtime + грамматики-фикстуры
    native/                     сборка нативки для Linux/macOS (Makefile)
    scripts/build-native.cmd    сборка нативки для Windows
    bindings/dotnet/
      PascalABCNet.TreeSitter/          NuGet-пакет: биндинги + фасад + нативка
      PascalABCNet.TreeSitter.Tests/    smoke-тесты + вендорные тесты биндингов
      PascalABCNet.TreeSitter.TestSuite/ харнес разбора TestSuite основного репо
      vendor/tree-sitter-dotnet/        вендор биндингов (см. FORK-ADAPTATIONS.md)

## Сборка

Нативные библиотеки (Windows, нужен VS с C++ Tools):

    scripts\build-native.cmd --with-fixtures

Linux/macOS:

    make -C native all fixtures

Результат — `build/runtimes/<rid>/native/`: `tree-sitter` (runtime),
`tree-sitter-pascalabcnet` (парсер) и фикстуры для тестов. RID берётся по
архитектуре хоста: `win-x64`/`win-arm64`, `linux-x64`/`linux-arm64`,
`osx-x64`/`osx-arm64`. Флаг fixtures нужен только для тестов; для релизной
сборки достаточно `all`/без флага. В CI (`.github/workflows/ci.yml`) нативка
собирается на всех шести платформах — по раннеру на RID
(`windows-latest`, `windows-11-arm`, `ubuntu-latest`, `ubuntu-24.04-arm`,
`macos-15-intel`, `macos-latest`) — и все шесть попадают в NuGet-пакет.

Перегенерация parser.c после правки grammar.js (нужен Node.js, ~6 минут):

    npm install
    npx tree-sitter generate

Важно: компиляция нативки — с `/utf-8` (Windows): в grammar.js есть
юникодные литералы (`→`), без флага MSVC их манглит.

## Тесты

Четыре яруса:

1. Корпусные (`test/corpus/`) — `npx tree-sitter test`. Корпус фиксирует
   ТЕКУЩЕЕ поведение парсера (включая известные дыры — см. ниже): любая
   правка грамматики, меняющая дерево, краснеет здесь и требует осознанного
   обновления ожидаемого дерева (`npx tree-sitter test -u` для чистых
   разборов). Примеры в корпусе взяты из TestSuite основного репозитория.
2. Unit тесты сканнера (`test/scanner_test.c`) — `cl /nologo /W4 /utf-8 /I src test\scanner_test.c /Fo:test\ /Fe:test\scanner_test.exe` (Windows; Linux/macOS — `cc -Wall -Wextra -I src test/scanner_test.c -o test/scanner_test`).
   Тесты функций сканирования отдельных токенов: `ppElseBlock` (`{$ELSE}...{$ENDIF}`),
   `lambdaArrow` (`->`/`→`), форматных строк `$'...'`/`$'''...'''`.
3. Тесты биндингов — `dotnet test bindings/dotnet/PascalABCNet.TreeSitter.Tests`.
   Вендорные тесты TreeSitter.DotNet (marshaling узлов, деревьев, квери) на
   грамматиках-фикстурах (JavaScript, C, JSON, Python, HTML, Rust, bash, C++,
   TypeScript, TSX) + smoke-тесты фасада PascalAbcnetLanguage.
4. TestSuite-харнес — программы для тестов берутся из папки TestSuite
   основного репозитория pascalabcnet/pascalabcnet:

       dotnet run --project bindings/dotnet/PascalABCNet.TreeSitter.TestSuite -c Release -- <путь к TestSuite>

   Проверяет контракт разбора:
   все `.pas` вне `errors\syntax` (включая `errors\semantic` — они
   синтаксически корректны) должны разбираться чисто (без ERROR/MISSING),
   а файлы из `errors\syntax` — НЕ разбираться чисто (в дереве обязан быть
   ERROR или MISSING). Печатает статистику и два списка нарушений:
   ложные ошибки разбора и пропущенные синтаксические ошибки. Режим baseline:
   нарушения — рабочий список по доработке грамматики, код выхода 0;
   `--strict` — код выхода 1, если хотя бы один файл вне `errors\syntax`
   не разобран чисто (позитивные тесты; пропущенные ошибки в `errors\syntax`
   пока остаются soft-списком); падения разбора — код 1 всегда. В CI харнес
   запускается с `--strict`; `--by-context` — топ контекстов ERROR-узлов
   (только вне `errors\syntax`) для локализации «что чинить первой».

Как работать над покрытием грамматики (пошаговая инструкция):
[docs/improving-coverage.md](docs/improving-coverage.md).

## Известные отличия от компилятора

Tree-sitter — синтаксический парсер без символьных таблиц и контекста
выражений, поэтому часть проверок оригинального парсера/компилятора он не
воспроизводит. Сейчас парсер чисто разбирает 25 файлов из
`TestSuite/errors/syntax` (в харнесе они остаются soft-списком, `--strict`
на них не падает):

- **Семантика/контекст (15):**
  - захват имён вложенными записями — `err0348_ur`–`err0352_ur`,
    `err0355_named_local_record`–`err0358_named_local_record4` (9);
  - `yield` вне функции и old-style инициализаторы в функциях с `yield` —
    `err0220`, `err0353_arr_rec_init_in_yield`,
    `err0354_arr_rec_init_in_yield` (3);
  - `Result` в короткой лямбде — `err0301` (1);
  - `nil` в поле анонимного класса — `err0308` (1);
  - `is`-паттерн в неподдерживаемом контексте — `err0501` (1).
- **Директивы препроцессора (7):** грамматика не валидирует содержимое
  `{$...}` — `err_directive_empty`, `err_directive_extra_else`,
  `err_directive_extra_endif`, `err_directive_missing_ifdef_argument`,
  `err_directive_package_comma`, `err_directive_platform_invalid`,
  `err_reference_missing_argument`.
- **Синтаксические ограничения средней сложности (3):** `?.` в
  инициализаторе переменной модуля и в `property ... read` (`err0248`,
  `err0377`), `var` как вложенная одиночная инструкция (`err0403`).

Все остальные файлы вне `errors\syntax` разбираются чисто, остальные файлы
`errors\syntax` отвергаются. При закрытии очередной дыры
список нужно сокращать (см. docs/improving-coverage.md).

## Использование из C#

Пакет `PascalABCNet.TreeSitter`
([nuget.org](https://www.nuget.org/packages/PascalABCNet.TreeSitter)):
нативка + биндинги, зависимость на внешние пакеты не нужна. Установка:

    dotnet add package PascalABCNet.TreeSitter

Код:

    using PascalABCNet.TreeSitter;

    using var language = PascalAbcnetLanguage.Load();
    using var parser = new TreeSitter.Parser(language);
    using var tree = parser.Parse("var f := (x, y) -> x + y;");
    Console.WriteLine(tree.RootNode.Expression);

## Публикация пакета (NuGet)

Пакет `PascalABCNet.TreeSitter` публикуется в nuget.org из CI по тегу.

Версионирование — SemVer, единственный источник версии для пакета —
`<Version>` в `bindings/dotnet/PascalABCNet.TreeSitter/PascalABCNet.TreeSitter.csproj`
(зеркала `package.json` и `tree-sitter.json` держим синхронно, но на публикацию
не влияют). Выпуск:

1. Поднять `<Version>` в csproj (например `0.2.0`), закоммитить.
2. Поставить тег `v0.2.0` и запушить его: `git push origin v0.2.0`.
3. CI (`.github/workflows/ci.yml`) прогонит все тесты, сверит тег с `<Version>`
   (при расхождении упадёт), соберёт нативку под win-x64, win-arm64, linux-x64,
   linux-arm64, osx-x64 и osx-arm64, упакует и опубликует `.nupkg` + `.snupkg`
   в nuget.org.

Локальная сборка пакета (нужна собранная нативка в `build/runtimes`):

    dotnet pack bindings/dotnet/PascalABCNet.TreeSitter -c Release -o out

В пакете: `lib/netstandard2.0/PascalABCNet.TreeSitter.dll` (+ XML-документация),
`runtimes/<rid>/native/tree-sitter` и `tree-sitter-pascalabcnet` по каждой
собранной платформе, README/LICENSE/NOTICE; `.snupkg` с SourceLink.
Фикстуры для тестов (`tree-sitter-bash` и т.п.) в пакет не попадают.

## Лицензия

Собственный код — GNU LGPL версии 3 (текст в LICENSE).
Код, заимствованный на условиях MIT (грамматика-основа от Benjamin Gray, 
биндинги от Marius Greuel, tree-sitter runtime), сохраняет право 
использования на условиях MIT; перечень — в LICENSE-MIT-THIRD-PARTY, 
подробности в NOTICE. Над добавлениями конструкций PascalABC.NET ранее работал Данил Гордиенко.
