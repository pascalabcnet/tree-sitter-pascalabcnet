// Харнес разбора TestSuite основного репозитория PascalABC.NET.
//
// Программы для тестов берутся из папки TestSuite репо pascalabcnet/pascalabcnet
// (передача каталога аргументом или переменной окружения TESTSUITE_DIR).
// Для каждого .pas считается, разбирается ли он деревом tree-sitter без
// ERROR/MISSING узлов. Режим baseline: статистика печатается всегда, код
// выхода 0 (ошибки разбора — рабочий список по доработке грамматики);
// --strict: любой ERROR-узел даёт код выхода 1;
// --by-context: топ контекстов ERROR-узлов (ближайший не-ERROR родитель)
// с числом узлов и файлов — локализация «что чинить первой»;
// --stat-nodes: суммарное число ERROR и MISSING узлов (метрика руководства);
// --list-all: печатать все проблемные файлы (иначе первые 25);
// --out <файл>: записать полный список «путь<TAB>статус» в файл (для diff);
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

var ok = 0;
var withErrors = 0;
var withMissing = 0;
var crashed = 0;
long errorNodes = 0;
long missingNodes = 0;
var failures = new ConcurrentBag<(string Path, string Status)>();
var errorNodesByContext = new ConcurrentDictionary<string, long>();
var filesByContext = new ConcurrentDictionary<string, int>();

Parallel.ForEach(files,
    new ParallelOptions { MaxDegreeOfParallelism = Environment.ProcessorCount },
    () => new Parser(LoadGrammar()),
    (file, state, parser) =>
    {
        var rel = Path.GetRelativePath(dir, file);
        try
        {
            using var tree = parser.Parse(File.ReadAllText(file))!;
            var expr = tree.RootNode.Expression;
            if (byContext)
            {
                foreach (var kv in CountErrorContexts(tree.RootNode))
                {
                    errorNodesByContext.AddOrUpdate(kv.Key, kv.Value, (_, old) => old + kv.Value);
                    filesByContext.AddOrUpdate(kv.Key, 1, (_, old) => old + 1);
                }
            }
            if (statNodes)
            {
                var (e, m) = CountErrorAndMissing(tree.RootNode);
                Interlocked.Add(ref errorNodes, e);
                Interlocked.Add(ref missingNodes, m);
            }
            if (expr.Contains("(ERROR"))
            {
                Interlocked.Increment(ref withErrors);
                failures.Add((rel, "ERROR"));
            }
            else if (expr.Contains("(MISSING"))
            {
                Interlocked.Increment(ref withMissing);
                failures.Add((rel, "MISSING"));
            }
            else
            {
                Interlocked.Increment(ref ok);
            }
        }
        catch (Exception e)
        {
            Interlocked.Increment(ref crashed);
            failures.Add((rel, $"CRASH {e.GetType().Name}: {e.Message}"));
        }
        return parser;
    },
    parser => parser.Dispose());

var sorted = failures.OrderBy(f => f.Path, StringComparer.Ordinal).ToList();

if (outFile != null)
{
    File.WriteAllLines(outFile, sorted.Select(f => $"{f.Path}\t{f.Status}"));
    Console.WriteLine($"Полный список записан: {Path.GetFullPath(outFile)} ({sorted.Count} строк)");
}

Console.WriteLine();
Console.WriteLine($"OK (чистое дерево):        {ok}");
Console.WriteLine($"ERROR-узлы:                {withErrors}");
Console.WriteLine($"MISSING-узлы (без ERROR):  {withMissing}");
Console.WriteLine($"Падения разбора:           {crashed}");
if (statNodes)
{
    Console.WriteLine();
    Console.WriteLine($"Узлов ERROR:               {errorNodes}");
    Console.WriteLine($"Узлов MISSING:             {missingNodes}");
}

if (sorted.Count > 0 && outFile == null)
{
    Console.WriteLine();
    Console.WriteLine("Файлы с проблемами:");
    var shown = listAll ? sorted : sorted.Take(25).ToList();
    foreach (var f in shown)
        Console.WriteLine($"  {f.Path}: {f.Status}");
    if (!listAll && sorted.Count > 25)
        Console.WriteLine($"  ... и ещё {sorted.Count - 25} (--list-all или --out <файл>)");
}

if (byContext && !errorNodesByContext.IsEmpty)
{
    Console.WriteLine();
    Console.WriteLine("Ошибки по контекстам (ближайший не-ERROR родитель):");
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

if (strict && withErrors > 0)
{
    Console.WriteLine();
    Console.WriteLine($"FAIL (--strict): {withErrors} файлов с ERROR-узлами");
    return 1;
}

Console.WriteLine();
Console.WriteLine(strict ? "OK (--strict)" : "OK (baseline-режим)");
return 0;

// Значение опции вида "--name value"; null, если опции нет.
string? OptionValue(string name)
{
    var i = Array.IndexOf(args, name);
    return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
}

bool IsOptionWithValue(string arg) => arg is "--out" or "--native";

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
