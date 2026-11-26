# Адаптации вендорного кода

Файл `bindings/dotnet/vendor/tree-sitter-dotnet/` — вендор исходников
https://github.com/mariusgreuel/tree-sitter-dotnet-bindings (MIT). API и код
держим близкими к апстриму, чтобы стягивать обновления без конфликтов.

## Связь с апстримом

В репозитории настроен git-механизм отслеживания (не просто копия):

- remote `upstream` — https://github.com/mariusgreuel/tree-sitter-dotnet-bindings;
- ветка `vendor/ts-dotnet` — зеркало выбранного коммита апстрима
  (по умолчанию upstream/main).

Ревью изменений против апстрима:

    git diff --stat vendor/ts-dotnet:src   HEAD:bindings/dotnet/vendor/tree-sitter-dotnet/src
    git diff --stat vendor/ts-dotnet:tests HEAD:bindings/dotnet/vendor/tree-sitter-dotnet/tests

## Обновление из апстрима

    scripts/sync-upstream-bindings.sh [ref]   # ref = тег/коммит, по умолчанию upstream/main

Скрипт обновляет ветку-зеркало, выгружает апстримовские src/ и tests/ поверх
вендора и повторно применяет адаптации форка (`fork-adaptations.patch`).
Затем — `dotnet test bindings/dotnet/PascalABCNet.TreeSitter.Tests`.

## Отклонения от апстрима (все — в tests/, managed-слой src/ не тронут)

1. tests/LanguageTests.cs, тест LoadsLanguagesCorrectly: список из 28 языков
   заменён на набор, собираемый в этом репозитории (PascalAbcnet + фикстуры).
   Причина: форк не комплектует полный набор грамматик TreeSitter.DotNet.

Правка живёт в `fork-adaptations.patch` (скрипт синхронизации применяет её
автоматически; в самом файле она помечена комментарием FORK ADAPTATION).
Если апстрим изменит контекст так, что патч перестанет накладываться,
`git apply` упадёт — тогда обновите патч (диф апстримовского файла против
нашего, заголовки привести к путям `tests/LanguageTests.cs`).

## Если понадобится отправить PR в апстрим

GitHub-fork репо создавать в момент первого PR (сейчас не нужен): правки
интероп-слоя выносим отдельным коммитом поверх ветки-зеркала `vendor/ts-dotnet`
— он и уедет в PR.