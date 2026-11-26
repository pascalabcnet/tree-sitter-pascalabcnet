#:project ../bindings/dotnet/PascalABCNet.TreeSitter/PascalABCNet.TreeSitter.csproj

// Печать синтаксического дерева фрагмента PascalABC.NET в формате
// ts_node_string (Node.Expression) — источник истины для ожидаемых
// деревьев корпуса (сохраняет MISSING/ERROR-узлы в отличие от
// `tree-sitter parse`).
//
// Использование (из корня репозитория):
//   dotnet run scripts/dump-tree.cs -- '<код>'
//   dotnet run scripts/dump-tree.cs -- path/to/File.pas
//   echo '<код>' | dotnet run scripts/dump-tree.cs

using PascalABCNet.TreeSitter;

if (args.Length == 0)
{
    Dump(Console.In.ReadToEnd());
}
else
{
    foreach (var a in args)
    {
        if (File.Exists(a))
        {
            Dump(File.ReadAllText(a));
        }
        else if (a.Contains('/') || a.Contains('\\') || a.EndsWith(".pas", StringComparison.OrdinalIgnoreCase))
        {
            // Похоже на путь, но файл не найден — не парсить молча как код.
            Console.Error.WriteLine($"Файл не найден: {a}");
            Environment.Exit(2);
        }
        else
        {
            Dump(a);
        }
    }
}

void Dump(string code)
{
    using var tree = PascalAbcnetLanguage.Parse(code);
    Console.WriteLine(tree.RootNode.Expression);
}
