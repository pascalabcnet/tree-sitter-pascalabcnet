#!/bin/sh
# Синхронизация вендорного кода биндингов с апстримом
# https://github.com/mariusgreuel/tree-sitter-dotnet-bindings (MIT)
#
# Использование: scripts/sync-upstream-bindings.sh [ref]
#   ref — тег/коммит апстрима (по умолчанию upstream/main)
#
# Что делает:
#   1) обновляет зеркальную ветку vendor/ts-dotnet до ref (для ревью-диффов);
#   2) выгружает апстримовские src/ и tests/ поверх bindings/dotnet/vendor/tree-sitter-dotnet/;
#   3) повторно применяет адаптации форка (fork-adaptations.patch).
#
# Ревью изменений против апстрима:
#   git diff --stat vendor/ts-dotnet:src   HEAD:bindings/dotnet/vendor/tree-sitter-dotnet/src
#   git diff --stat vendor/ts-dotnet:tests HEAD:bindings/dotnet/vendor/tree-sitter-dotnet/tests
set -e
cd "$(dirname "$0")/.."

REF="${1:-upstream/main}"
VENDOR=bindings/dotnet/vendor/tree-sitter-dotnet

git fetch upstream
git branch -f vendor/ts-dotnet "$REF"

rm -rf "$VENDOR/src" "$VENDOR/tests"
git archive "$REF" src tests | tar -x -C "$VENDOR"

git apply --directory="$VENDOR" "$VENDOR/fork-adaptations.patch"

echo "Вендор обновлён до $REF ($(git rev-parse --short "$REF"))."
echo "Ревью: git diff --stat vendor/ts-dotnet:src HEAD:$VENDOR/src"
echo "Затем прогоните тесты: dotnet test bindings/dotnet/PascalABCNet.TreeSitter.Tests"