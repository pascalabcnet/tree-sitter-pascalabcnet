# Адаптации вендорного кода

Файл `bindings/dotnet/vendor/tree-sitter-dotnet/` — зеркало исходников
https://github.com/mariusgreuel/tree-sitter-dotnet-bindings (MIT). API и код
держим близкими к апстриму, чтобы стягивать обновления копированием.

Отклонения от апстрима (все — в tests/, managed-слой src/ не тронут):

1. tests/LanguageTests.cs, тест LoadsLanguagesCorrectly: список из 28 языков
   заменён на набор, собираемый в этом репозитории (PascalAbcnet + фикстуры).
   Причина: форк не комплектует полный набор грамматик TreeSitter.DotNet.

Обновление из апстрима: скопировать src/ и tests/ поверх, затем повторить
правки выше (ищите маркер FORK ADAPTATION).