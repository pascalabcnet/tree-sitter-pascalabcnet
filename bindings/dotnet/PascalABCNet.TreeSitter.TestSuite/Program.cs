// Харнес разбора TestSuite основного репозитория PascalABC.NET.
//
// Программы для тестов берутся из папки TestSuite репо pascalabcnet/pascalabcnet
// (передача каталога аргументом или переменной окружения TESTSUITE_DIR).
// Для каждого .pas считается, разбирается ли он деревом tree-sitter без
// ERROR/MISSING узлов. Режим baseline: статистика печатается всегда, код
// выхода 0 (ошибки разбора — рабочий список по доработке грамматики);
// --strict: любой ERROR-узел даёт код выхода 1.

using System.Collections.Concurrent;
using PascalABCNet.TreeSitter;
using Parser = TreeSitter.Parser;

var dirArg = args.FirstOrDefault(a => !a.StartsWith("--"));
var dir = dirArg ?? Environment.GetEnvironmentVariable("TESTSUITE_DIR");
if (string.IsNullOrWhiteSpace(dir) || !Directory.Exists(dir))
{
    Console.Error.WriteLine("Использование: TestSuiteHarness <каталог TestSuite> [--strict]");
    Console.Error.WriteLine("  (или задайте TESTSUITE_DIR)");
    return 2;
}

var strict = args.Contains("--strict");
var files = Directory.EnumerateFiles(dir, "*.pas", SearchOption.AllDirectories).OrderBy(f => f).ToList();
Console.WriteLine($"TestSuite: {dir}");
Console.WriteLine($"Файлов .pas: {files.Count}");

var ok = 0;
var withErrors = 0;
var withMissing = 0;
var crashed = 0;
var failures = new ConcurrentBag<string>();

Parallel.ForEach(files,
    new ParallelOptions { MaxDegreeOfParallelism = Environment.ProcessorCount },
    () => new Parser(PascalAbcnetLanguage.Load()),
    (file, state, parser) =>
    {
        try
        {
            using var tree = parser.Parse(File.ReadAllText(file))!;
            var expr = tree.RootNode.Expression;
            if (expr.Contains("(ERROR"))
            {
                Interlocked.Increment(ref withErrors);
                failures.Add($"{Path.GetRelativePath(dir, file)}: ERROR");
            }
            else if (expr.Contains("(MISSING"))
            {
                Interlocked.Increment(ref withMissing);
                failures.Add($"{Path.GetRelativePath(dir, file)}: MISSING");
            }
            else
            {
                Interlocked.Increment(ref ok);
            }
        }
        catch (Exception e)
        {
            Interlocked.Increment(ref crashed);
            failures.Add($"{Path.GetRelativePath(dir, file)}: CRASH {e.GetType().Name}: {e.Message}");
        }
        return parser;
    },
    parser => parser.Dispose());

Console.WriteLine();
Console.WriteLine($"OK (чистое дерево):        {ok}");
Console.WriteLine($"ERROR-узлы:                {withErrors}");
Console.WriteLine($"MISSING-узлы (без ERROR):  {withMissing}");
Console.WriteLine($"Падения разбора:           {crashed}");

if (!failures.IsEmpty)
{
    Console.WriteLine();
    Console.WriteLine("Файлы с проблемами:");
    foreach (var f in failures.OrderBy(f => f).Take(25))
        Console.WriteLine("  " + f);
    if (failures.Count > 25)
        Console.WriteLine($"  ... и ещё {failures.Count - 25}");
}

if (crashed > 0)
{
    Console.WriteLine();
    Console.WriteLine("FAIL: разбор упал хотя бы на одном файле");
    return 1;
}

if (strict && withErrors > 0)
{
    Console.WriteLine();
    Console.WriteLine($"FAIL (--strict): {withErrors} файлов с ERROR-узлами");
    return 1;
}

Console.WriteLine();
Console.WriteLine(strict ? "OK (--strict)" : "OK (baseline-режим)");
return 0;