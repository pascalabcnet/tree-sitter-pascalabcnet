// Харнес разбора TestSuite основного репозитория PascalABC.NET.
//
// Программы для тестов берутся из папки TestSuite репо pascalabcnet/pascalabcnet
// (передача каталога аргументом или переменной окружения TESTSUITE_DIR).
// Контракт разбора:
//   - все .pas вне TestSuite\errors\syntax (в т.ч. errors\semantic — они
//     семантические, но синтаксически корректные) должны разбираться без
//     ERROR/MISSING узлов;
//   - .pas из TestSuite\errors\syntax (синтаксически некорректные программы)
//     должны НЕ разбираться чисто: в дереве обязан быть ERROR или MISSING.
// Режим baseline: статистика и нарушения контракта печатаются всегда, код
// выхода 0 (нарушения — рабочий список по доработке грамматики);
// --strict: код выхода 1, если файл вне errors\syntax не разобран чисто
// (позитивные тесты); пропущенные ошибки в errors\syntax остаются soft-списком;
// падения разбора — всегда код 1;
// --by-context: топ контекстов ERROR-узлов (ближайший не-ERROR родитель)
// с числом узлов и файлов — локализация «что чинить первой»;
// --stat-nodes: суммарное число ERROR и MISSING узлов (метрика руководства);
// --list-all: печатать все проблемные файлы (иначе первые 25);
// --out <файл>: записать полный список нарушений «путь<TAB>статус» в файл (для diff);
// --native <dll>: грузить грамматику из указанной DLL (сравнение версий).

using System.Collections.Concurrent;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using PascalABCNet.TreeSitter;
using Parser = TreeSitter.Parser;

var strict = args.Contains("--strict");
var byContext = args.Contains("--by-context");
var statNodes = args.Contains("--stat-nodes");
var listAll = args.Contains("--list-all");
var outFile = OptionValue("--out");
var nativePath = OptionValue("--native");

var dirArg = args.Where((a, i) => !a.StartsWith("--") && (i == 0 || !IsOptionWithValue(args[i - 1]))).FirstOrDefault();
var dir = dirArg ?? Environment.GetEnvironmentVariable("TESTSUITE_DIR");
if (string.IsNullOrWhiteSpace(dir) || !Directory.Exists(dir))
{
    Console.Error.WriteLine("Использование: TestSuiteHarness <каталог TestSuite> [--strict] [--by-context] [--stat-nodes]");
    Console.Error.WriteLine("                  [--list-all] [--out <файл>] [--native <dll>]");
    Console.Error.WriteLine("  (или задайте TESTSUITE_DIR)");
    Console.Error.WriteLine("  Контракт: все .pas вне errors\\syntax разбираются чисто, файлы из");
    Console.Error.WriteLine("  errors\\syntax — нет (ERROR или MISSING). --strict проверяет позитивные тесты.");
    return 2;
}

if (nativePath != null)
{
    var full = Path.GetFullPath(nativePath);
    if (!File.Exists(full))
    {
        Console.Error.WriteLine($"--native: файл не найден: {full}");
        return 2;
    }
    nativePath = full;
    // Вендерский лоader (TreeSitter.NativeLibrary) для корневого имени берёт
    // файл из его каталога — явная загрузка не нужна.
}

// Грамматика: либо из --native DLL (путь поддерживается вендерским лоадером:
// для корневого имени файл берётся из его каталога), либо стандартная загрузка.
global::TreeSitter.Language LoadGrammar() => nativePath != null
    ? new global::TreeSitter.Language(nativePath, PascalAbcnetLanguage.FunctionName)
    : PascalAbcnetLanguage.Load();

var loadedPath = nativePath ?? Path.Combine(Path.GetDirectoryName(typeof(PascalAbcnetLanguage).Assembly.Location)!, PascalAbcnetLanguage.LibraryName + ".dll");
Console.WriteLine($"Грамматика: {(nativePath ?? "по умолчанию (рядом со сборкой)")}");
if (File.Exists(loadedPath))
    Console.WriteLine($"DLL: {loadedPath} (md5 {Md5(loadedPath)})");

var files = Directory.EnumerateFiles(dir, "*.pas", SearchOption.AllDirectories).OrderBy(f => f).ToList();
Console.WriteLine($"TestSuite: {dir}");
Console.WriteLine($"Файлов .pas: {files.Count}");

// Счётчики контракта: файлы вне errors\syntax должны быть чистыми,
// файлы из errors\syntax — с ERROR/MISSING.
var expectedClean = 0;
var cleanOk = 0;
var cleanWithErrors = 0;
var cleanWithMissing = 0;
var syntaxExpected = 0;
var syntaxRejected = 0;
var syntaxRejectedWithMissingOnly = 0;
var syntaxParsedClean = 0;
var crashed = 0;
long errorNodes = 0;
long missingNodes = 0;
var cleanFailures = new ConcurrentBag<(string Path, string Status)>();
var missedSyntax = new ConcurrentBag<(string Path, string Status)>();
var crashes = new ConcurrentBag<(string Path, string Status)>();
var errorNodesByContext = new ConcurrentDictionary<string, long>();
var filesByContext = new ConcurrentDictionary<string, int>();

Parallel.ForEach(files,
    new ParallelOptions { MaxDegreeOfParallelism = Environment.ProcessorCount },
    () => new Parser(LoadGrammar()),
    (file, state, parser) =>
    {
        var rel = Path.GetRelativePath(dir, file);
        var expectSyntaxError = IsExpectedSyntaxError(rel);
        if (expectSyntaxError)
            Interlocked.Increment(ref syntaxExpected);
        else
            Interlocked.Increment(ref expectedClean);
        try
        {
            using var tree = parser.Parse(File.ReadAllText(file))!;
            var expr = tree.RootNode.Expression;
            // Контексты считаем только для файлов, которые обязаны разбираться чисто:
            // ERROR-узлы в errors\syntax — ожидаемый результат контракта
            if (byContext && !expectSyntaxError)
            {
                var contexts = CountErrorContexts(tree.RootNode);
                foreach (var kv in contexts)
                    errorNodesByContext.AddOrUpdate(kv.Key, kv.Value, (_, old) => old + kv.Value);
                foreach (var ctx in contexts.Keys)
                    filesByContext.AddOrUpdate(ctx, 1, (_, old) => old + 1);
            }
            if (statNodes)
            {
                var (e, m) = CountErrorAndMissing(tree.RootNode);
                Interlocked.Add(ref errorNodes, e);
                Interlocked.Add(ref missingNodes, m);
            }
            var hasError = expr.Contains("(ERROR");
            var hasMissing = expr.Contains("(MISSING");
            var clean = !hasError && !hasMissing;
            if (expectSyntaxError)
            {
                if (clean)
                {
                    Interlocked.Increment(ref syntaxParsedClean);
                    missedSyntax.Add((rel, "CLEAN (ожидалась синтаксическая ошибка)"));
                }
                else
                {
                    Interlocked.Increment(ref syntaxRejected);
                    if (!hasError)
                        Interlocked.Increment(ref syntaxRejectedWithMissingOnly);
                }
            }
            else
            {
                if (clean)
                {
                    Interlocked.Increment(ref cleanOk);
                }
                else if (hasError)
                {
                    Interlocked.Increment(ref cleanWithErrors);
                    cleanFailures.Add((rel, "ERROR"));
                }
                else
                {
                    Interlocked.Increment(ref cleanWithMissing);
                    cleanFailures.Add((rel, "MISSING"));
                }
            }
        }
        catch (Exception e)
        {
            Interlocked.Increment(ref crashed);
            crashes.Add((rel, $"CRASH {e.GetType().Name}: {e.Message}"));
        }
        return parser;
    },
    parser => parser.Dispose());

var sortedCleanFailures = cleanFailures.OrderBy(f => f.Path, StringComparer.Ordinal).ToList();
var sortedMissedSyntax = missedSyntax.OrderBy(f => f.Path, StringComparer.Ordinal).ToList();
var sortedCrashes = crashes.OrderBy(f => f.Path, StringComparer.Ordinal).ToList();
var violations = sortedCleanFailures
    .Concat(sortedCrashes)
    .Concat(sortedMissedSyntax)
    .OrderBy(f => f.Path, StringComparer.Ordinal)
    .ToList();

if (outFile != null)
{
    File.WriteAllLines(outFile, violations.Select(f => $"{f.Path}\t{f.Status}"));
    Console.WriteLine($"Полный список нарушений записан: {Path.GetFullPath(outFile)} ({violations.Count} строк)");
}

Console.WriteLine();
Console.WriteLine("Контракт разбора:");
Console.WriteLine($"  Вне errors\\syntax: файлов {expectedClean}, чисто {cleanOk}, ERROR {cleanWithErrors}, MISSING {cleanWithMissing}");
Console.WriteLine($"  errors\\syntax:     файлов {syntaxExpected}, отклонено {syntaxRejected} (из них только MISSING: {syntaxRejectedWithMissingOnly}), разобрано чисто {syntaxParsedClean}");
Console.WriteLine($"  Падения разбора:   {crashed}");
if (statNodes)
{
    Console.WriteLine();
    Console.WriteLine($"Узлов ERROR:               {errorNodes}");
    Console.WriteLine($"Узлов MISSING:             {missingNodes}");
}

PrintGroup("Файлы вне errors\\syntax, не разобранные чисто (ERROR/MISSING):", sortedCleanFailures);
PrintGroup("Файлы из errors\\syntax, разобранные чисто (ожидалась ошибка):", sortedMissedSyntax);
PrintGroup("Падения разбора:", sortedCrashes);

if (byContext && !errorNodesByContext.IsEmpty)
{
    Console.WriteLine();
    Console.WriteLine("Ошибки по контекстам вне errors\\syntax (ближайший не-ERROR родитель):");
    var rows = errorNodesByContext
        .Select(kv => (Ctx: kv.Key, Nodes: kv.Value, Files: filesByContext[kv.Key]))
        .OrderByDescending(r => r.Nodes)
        .ToList();
    foreach (var r in rows.Take(25))
        Console.WriteLine($"  {r.Nodes,7} узлов / {r.Files,4} файлов : {r.Ctx}");
    if (rows.Count > 25)
        Console.WriteLine($"  ... и ещё {rows.Count - 25} контекстов");
}

if (crashed > 0)
{
    Console.WriteLine();
    Console.WriteLine("FAIL: разбор упал хотя бы на одном файле");
    return 1;
}

if (strict && sortedCleanFailures.Count > 0)
{
    Console.WriteLine();
    Console.WriteLine($"FAIL (--strict): {sortedCleanFailures.Count} файлов вне errors\\syntax не разобраны чисто "
        + $"(пропущенных ошибок в errors\\syntax: {sortedMissedSyntax.Count}, они пока soft)");
    return 1;
}

Console.WriteLine();
Console.WriteLine(strict
    ? $"OK (--strict: позитивные тесты чисты; мягких пропусков в errors\\syntax: {sortedMissedSyntax.Count})"
    : "OK (baseline-режим)");
return 0;

// Печать группы нарушений (в --out режиме список уже записан в файл).
void PrintGroup(string title, List<(string Path, string Status)> items)
{
    if (items.Count == 0 || outFile != null)
        return;
    Console.WriteLine();
    Console.WriteLine($"{title} ({items.Count})");
    var shown = listAll ? items : items.Take(25).ToList();
    foreach (var f in shown)
        Console.WriteLine($"  {f.Path}: {f.Status}");
    if (!listAll && items.Count > 25)
        Console.WriteLine($"  ... и ещё {items.Count - 25} (--list-all или --out <файл>)");
}

// Значение опции вида "--name value"; null, если опции нет.
string? OptionValue(string name)
{
    var i = Array.IndexOf(args, name);
    return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
}

bool IsOptionWithValue(string arg) => arg is "--out" or "--native";

// Файл из TestSuite\errors\syntax — синтаксически некорректная программа:
// разбор обязан дать ERROR или MISSING, а не чистое дерево.
static bool IsExpectedSyntaxError(string relPath)
{
    var parts = relPath.Split(new[] { Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar }, StringSplitOptions.RemoveEmptyEntries);
    return parts.Length >= 3
        && parts[0].Equals("errors", StringComparison.OrdinalIgnoreCase)
        && parts[1].Equals("syntax", StringComparison.OrdinalIgnoreCase);
}

static string Md5(string path)
{
    using var md5 = MD5.Create();
    using var fs = File.OpenRead(path);
    return Convert.ToHexString(md5.ComputeHash(fs)).ToLowerInvariant();
}

// Контексты ERROR-узлов: для каждого ERROR — тип ближайшего не-ERROR
// предка (то есть правило грамматики, внутри которого разбор сломался).
static Dictionary<string, int> CountErrorContexts(global::TreeSitter.Node root)
{
    var result = new Dictionary<string, int>();
    var stack = new Stack<(global::TreeSitter.Node Node, string Ctx)>();
    stack.Push((root, "(root)"));
    while (stack.Count > 0)
    {
        var (node, ctx) = stack.Pop();
        if (node.IsError)
        {
            result.TryGetValue(ctx, out var n);
            result[ctx] = n + 1;
        }
        string childCtx = node.IsError ? ctx : (node.Type ?? "(root)");
        var children = node.Children;
        for (int i = 0; i < children.Count; i++)
            stack.Push((children[i], childCtx));
    }
    return result;
}

// Число ERROR и MISSING узлов в дереве.
static (long Error, long Missing) CountErrorAndMissing(global::TreeSitter.Node root)
{
    long e = 0, m = 0;
    var stack = new Stack<global::TreeSitter.Node>();
    stack.Push(root);
    while (stack.Count > 0)
    {
        var node = stack.Pop();
        if (node.IsError) e++;
        if (node.IsMissing) m++;
        var children = node.Children;
        for (int i = 0; i < children.Count; i++)
            stack.Push(children[i]);
    }
    return (e, m);
}
