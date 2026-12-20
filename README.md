# tree-sitter-pascalabcnet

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
    src/                        parser.c (сгенерирован), scanner.c (внешние токены ppElseBlock и lambdaArrow)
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
`tree-sitter-pascalabcnet` (парсер) и фикстуры для тестов. Флаг fixtures
нужен только для тестов; для релизной сборки достаточно `all`/без флага.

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
2. Unit тесты сканнера (`test/scanner_test.c/`) - `cl /nologo /W4 /utf-8 /I src test\scanner_test.c /Fo:test\ Fe:test\scanner_test.exe test\scanner_test.exe`. 
   Тесты реализации функций сканирования отдельных токенов, таких как 
   ppElseBlock ({$ELSE}...{$ENDIF}) и lambdaArrow (->).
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
   `--strict` — любое нарушение контракта (или падение разбора) даёт код
   выхода 1; `--by-context` — топ контекстов ERROR-узлов (правила грамматики,
   внутри которых ломается разбор) для локализации «что чинить первой».

Как работать над покрытием грамматики (пошаговая инструкция):
[docs/improving-coverage.md](docs/improving-coverage.md).

## Использование из C#

Пакет `PascalABCNet.TreeSitter` (нативка + биндинги, зависимость на внешние
пакеты не нужна):

    using PascalABCNet.TreeSitter;

    using var language = PascalAbcnetLanguage.Load();
    using var parser = new TreeSitter.Parser(language);
    using var tree = parser.Parse("var f := (x, y) -> x + y;");
    Console.WriteLine(tree.RootNode.Expression);

## Лицензия

Собственный код — GNU LGPL версии 3 (текст в LICENSE).
Код, заимствованный на условиях MIT (грамматика-основа от Benjamin Gray, 
биндинги от Marius Greuel, tree-sitter runtime), сохраняет право 
использования на условиях MIT; перечень — в LICENSE-MIT-THIRD-PARTY, 
подробности в NOTICE. Над добавлениями конструкций PascalABC.NET ранее работал Данил Гордиенко.
