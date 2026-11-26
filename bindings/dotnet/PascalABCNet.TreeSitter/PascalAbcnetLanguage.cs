using System;

namespace PascalABCNet.TreeSitter
{
    /// <summary>
    /// Загрузка нативного парсера PascalABC.NET для tree-sitter.
    /// Точка входа для потребителей пакета PascalABCNet.TreeSitter:
    /// остальной API (Language, Parser, Tree, Node, Query) — из namespace TreeSitter.
    /// </summary>
    public static class PascalAbcnetLanguage
    {
        /// <summary>Имя нативной библиотеки парсера (без префикса/суффикса платформы).</summary>
        public const string LibraryName = "tree-sitter-pascalabcnet";

        /// <summary>Имя экспортируемой C-функции языка.</summary>
        public const string FunctionName = "tree_sitter_pascalabcnet";

        /// <summary>Загружает грамматику PascalABC.NET из нативной библиотеки.</summary>
        public static global::TreeSitter.Language Load()
        {
            return new global::TreeSitter.Language(LibraryName, FunctionName);
        }

        /// <summary>Разбирает исходный текст и возвращает синтаксическое дерево.</summary>
        public static global::TreeSitter.Tree Parse(string source)
        {
            using (var parser = new global::TreeSitter.Parser(Load()))
            {
                return parser.Parse(source) ?? throw new InvalidOperationException("Parse returned null.");
            }
        }
    }
}