using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace PascalABCNet.TreeSitter.Tests
{
    /// <summary>
    /// Smoke-тесты собственной цепочки: фасад PascalAbcnetLanguage ->
    /// вендоренные биндинги -> нативный парсер tree-sitter-pascalabcnet.
    /// Качество разбора живёт в test/corpus (tree-sitter test) и в
    /// TestSuite-харнесе; здесь проверяется, что цепочка работает.
    /// </summary>
    [TestClass]
    public class SmokeTests
    {
        [TestMethod]
        public void LoadsPascalAbcnetLanguage()
        {
            using var language = PascalAbcnetLanguage.Load();
            Assert.IsNotNull(language);
        }

        [TestMethod]
        public void ParsesSimpleProgram()
        {
            using var tree = PascalAbcnetLanguage.Parse("program Hello;\nbegin\n  writeln('hi');\nend.");
            StringAssert.Contains(tree.RootNode.Expression, "(program");
        }

        [TestMethod]
        public void ParsesArrowLambda()
        {
            using var tree = PascalAbcnetLanguage.Parse("var f := (x, y) -> x + y;");
            StringAssert.Contains(tree.RootNode.Expression, "(lambdaAbc");
        }

        [TestMethod]
        public void ParsesUnicodeArrowLambda()
        {
            using var tree = PascalAbcnetLanguage.Parse("var f := x → x * x;");
            StringAssert.Contains(tree.RootNode.Expression, "(lambdaAbc");
        }

        [TestMethod]
        public void ParsesFunctionType()
        {
            using var tree = PascalAbcnetLanguage.Parse("type F = integer->integer;");
            StringAssert.Contains(tree.RootNode.Expression, "(typerefFunc");
        }

        [TestMethod]
        public void SubtractionIsNotMisparsedAsArrow()
        {
            using var tree = PascalAbcnetLanguage.Parse("var i := a[1] - 1 > 0;");
            var expr = tree.RootNode.Expression;
            StringAssert.Contains(expr, "(kSub)");
            StringAssert.Contains(expr, "(kGt)");
            Assert.IsFalse(expr.Contains("(lambdaArrow)"), "минус со сравнением не должен давать lambdaArrow");
        }

        [TestMethod]
        public void ParsesDelegateWithBlock()
        {
            using var tree = PascalAbcnetLanguage.Parse("var d := function(x: integer): integer -> begin Result := x * 2; end;");
            StringAssert.Contains(tree.RootNode.Expression, "(lambda");
        }
    }
}