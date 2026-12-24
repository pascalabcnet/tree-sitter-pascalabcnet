#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "../src/scanner.c"

typedef struct {
    TSLexer base;
    const char *input;
    size_t pos;
    size_t len;
} MockLexer;

static void mock_mark_end(TSLexer *self) { (void)self; }

static int32_t decode_utf8(const char *s, size_t len, size_t pos, size_t *step)
{
    if (pos >= len) {
        *step = 0;
        return 0;
    }
    unsigned char c0 = (unsigned char)s[pos];
    if (c0 < 0x80) {
        *step = 1;
        return c0;
    }
    if ((c0 & 0xE0) == 0xC0 && pos + 1 < len) {
        *step = 2;
        return ((c0 & 0x1F) << 6) | ((unsigned char)s[pos + 1] & 0x3F);
    }
    if ((c0 & 0xF0) == 0xE0 && pos + 2 < len) {
        *step = 3;
        return ((c0 & 0x0F) << 12) |
               (((unsigned char)s[pos + 1] & 0x3F) << 6) |
               ((unsigned char)s[pos + 2] & 0x3F);
    }
    *step = 1;
    return c0;
}

static void mock_advance(TSLexer *self, bool skip)
{
    (void)skip;
    MockLexer *m = (MockLexer *)self;
    size_t step = 0;
    decode_utf8(m->input, m->len, m->pos, &step);
    m->pos += step;
    m->base.lookahead = decode_utf8(m->input, m->len, m->pos, &step);
}

static void init_mock(MockLexer *m, const char *src)
{
    memset(m, 0, sizeof(*m));
    m->input = src;
    m->len = strlen(src);
    m->pos = 0;
    size_t step = 0;
    m->base.lookahead = decode_utf8(m->input, m->len, 0, &step);
    m->base.advance = mock_advance;
    m->base.mark_end = mock_mark_end;
}

static void test_skip_string_literal(void)
{
    MockLexer m;

    // 1. Обычная строка с экранированным апострофом
    init_mock(&m, "'hello ''{$endif}'' world' rest");
    skip_string_literal(&m.base);
    assert(strcmp(m.input + m.pos, " rest") == 0);

    // 2. Многострочная строка: после ''' только пробелы и перевод строки
    init_mock(&m, "'''  \nline1\n{$endif}\nline2''' after");
    skip_string_literal(&m.base);
    assert(strcmp(m.input + m.pos, " after") == 0);

    // 3. ''' без перевода строки — обычная строка с экранированными апострофами
    init_mock(&m, "'''abc''' after");
    skip_string_literal(&m.base);
    assert(strcmp(m.input + m.pos, " after") == 0);

    // 4. Многострочная строка с CRLF после открывающих кавычек
    init_mock(&m, "'''  \r\nline1\nline2''' after");
    skip_string_literal(&m.base);
    assert(strcmp(m.input + m.pos, " after") == 0);

    // 5. Пустая строка
    init_mock(&m, "'' next");
    skip_string_literal(&m.base);
    assert(strcmp(m.input + m.pos, " next") == 0);
}

static void test_skip_comments(void)
{
    MockLexer m;

    // 1. Однострочный комментарий //
    init_mock(&m, "// comment with {$endif}\ncode");
    mock_advance(&m.base, false); // имитируем прочитанный первый '/'
    skip_slash_comment(&m.base);
    assert(strcmp(m.input + m.pos, "\ncode") == 0);

    // 2. Комментарий с CRLF заканчивается перед CR (как DotChr в ABCPascal.lex)
    init_mock(&m, "// comment\r\ncode");
    mock_advance(&m.base, false); // имитируем прочитанный первый '/'
    skip_slash_comment(&m.base);
    assert(strcmp(m.input + m.pos, "\r\ncode") == 0);

    // 3. Блочный комментарий (* ... *)
    init_mock(&m, "(* block * comment {$endif} *) end");
    mock_advance(&m.base, false); // имитируем прочитанную '('
    skip_paren_comment(&m.base);
    assert(strcmp(m.input + m.pos, " end") == 0);
}

static void test_skip_brace_or_directive(void)
{
    MockLexer m;
    int depth;

    // 1. Обычный фигурный комментарий (не меняет depth)
    depth = 1;
    init_mock(&m, "{ обычный комментарий } next");
    skip_brace_or_directive(&m.base, &depth);
    assert(depth == 1);
    assert(strcmp(m.input + m.pos, " next") == 0);

    // 2. Директива {$IFDEF FOO} (увеличивает depth)
    depth = 1;
    init_mock(&m, "{$IFDEF FOO} after");
    skip_brace_or_directive(&m.base, &depth);
    assert(depth == 2);
    assert(strcmp(m.input + m.pos, " after") == 0);

    // 3. Директива {$ifndef bar} (увеличивает depth, без учёта регистра)
    depth = 1;
    init_mock(&m, "{$ifndef bar} after");
    skip_brace_or_directive(&m.base, &depth);
    assert(depth == 2);
    assert(strcmp(m.input + m.pos, " after") == 0);

    // 4. Директива {$ENDIF} (уменьшает depth)
    depth = 2;
    init_mock(&m, "{$ENDIF});");
    skip_brace_or_directive(&m.base, &depth);
    assert(depth == 1);
    assert(strcmp(m.input + m.pos, ");") == 0);

    // 5. Сторонняя директива {$APPTYPE CONSOLE} (не меняет depth)
    depth = 1;
    init_mock(&m, "{$APPTYPE CONSOLE} rest");
    skip_brace_or_directive(&m.base, &depth);
    assert(depth == 1);
    assert(strcmp(m.input + m.pos, " rest") == 0);
}

static void test_scan_pp_else_block(void)
{
    MockLexer m;
    const bool valid[4] = { true, true, true, true };

    // Сложный блок: вложенные {$ifdef}/{$ifndef}, строки, многострочные строки и комментарии
    const char *code =
        "{$ELSE}\n"
        "  var s := '{$endif}';\n"
        "  var ms := '''\n{$endif}\n''';\n"
        "  // {$endif}\n"
        "  (* {$endif} *)\n"
        "  {$IFDEF NESTED} x := 1; {$ELSE} x := 2; {$ENDIF}\n"
        "  {$IFNDEF NESTED2} y := 1; {$ENDIF}\n"
        "{$ENDIF});";

    init_mock(&m, code);
    bool ok = tree_sitter_pascalabcnet_external_scanner_scan(NULL, &m.base, valid);
    assert(ok);
    assert(m.base.result_symbol == PP_ELSE_BLOCK);
    assert(strcmp(m.input + m.pos, ");") == 0);
}

static void test_scan_lambda_arrow(void)
{
    MockLexer m;

    // 1. Обычная ASCII-стрелка '->'
    init_mock(&m, "-> x + 1");
    assert(scan_lambda_arrow(&m.base) == true);
    assert(m.base.result_symbol == LAMBDA_ARROW);
    assert(strcmp(m.input + m.pos, " x + 1") == 0);

    // 2. Юникодная стрелка '→' (U+2192)
    init_mock(&m, "\xE2\x86\x92 x * 2");
    assert(scan_lambda_arrow(&m.base) == true);
    assert(m.base.result_symbol == LAMBDA_ARROW);
    assert(strcmp(m.input + m.pos, " x * 2") == 0);

    // 3. Одиночный минус '-' (не стрелка)
    init_mock(&m, "- 5");
    assert(scan_lambda_arrow(&m.base) == false);

    // 4. Составное присваивание '-=' (не стрелка)
    init_mock(&m, "-= 5");
    assert(scan_lambda_arrow(&m.base) == false);

    // 5. Произвольный другой символ
    init_mock(&m, "+ 1");
    assert(scan_lambda_arrow(&m.base) == false);
    assert(m.pos == 0);

    // 6. Конец входного потока
    init_mock(&m, "");
    assert(scan_lambda_arrow(&m.base) == false);
}

static void test_scan_format_token(void)
{
    MockLexer m;
    const bool valid[4] = { true, true, true, true };

    // 1. Обычная форматная строка
    init_mock(&m, "$'Hello {name}' rest");
    assert(scan_format_token(&m.base, valid));
    assert(m.base.result_symbol == LITERAL_FORMAT_STRING);
    assert(strcmp(m.input + m.pos, " rest") == 0);

    // 2. Экранированный апостроф ''
    init_mock(&m, "$'it''s {x}'!");
    assert(scan_format_token(&m.base, valid));
    assert(m.base.result_symbol == LITERAL_FORMAT_STRING);
    assert(strcmp(m.input + m.pos, "!") == 0);

    // 3. Пустая форматная строка
    init_mock(&m, "$'' next");
    assert(scan_format_token(&m.base, valid));
    assert(m.base.result_symbol == LITERAL_FORMAT_STRING);
    assert(strcmp(m.input + m.pos, " next") == 0);

    // 4. Допустимые фигурные скобки
    const char *valid_formats[] = {
        "$'{{'", "$'{{{{'", "$'Hello {{{{{a}}}}}'", "$'{{1 {0}'",
        "$'}'", "$'{{0}} {1}'", "$'{a+1},{b:000}'"
    };
    for (size_t i = 0; i < sizeof(valid_formats) / sizeof(valid_formats[0]); i++) {
        init_mock(&m, valid_formats[i]);
        assert(scan_format_token(&m.base, valid));
        assert(m.base.result_symbol == LITERAL_FORMAT_STRING);
    }

    // 5. Недопустимые фигурные скобки
    const char *invalid_formats[] = {
        "$'{{1} {0}'", "$'{1}}'", "$'{1}} {0}'", "$'{{{'", "$'{}'",
        "$'{a'", "$'a}b{c}'"
    };
    for (size_t i = 0; i < sizeof(invalid_formats) / sizeof(invalid_formats[0]); i++) {
        init_mock(&m, invalid_formats[i]);
        assert(!scan_format_token(&m.base, valid));
    }

    // 6. Многострочная форматная строка
    init_mock(&m, "$'''\n{name} и {'quoted'}: {age:000}\n''' rest");
    assert(scan_format_token(&m.base, valid));
    assert(m.base.result_symbol == LITERAL_FORMAT_MULTILINE_STRING);
    assert(strcmp(m.input + m.pos, " rest") == 0);

    // 6b. $''' без перевода строки — однострочная форматная строка
    init_mock(&m, "$'''abc''' rest");
    assert(scan_format_token(&m.base, valid));
    assert(m.base.result_symbol == LITERAL_FORMAT_STRING);
    assert(strcmp(m.input + m.pos, " rest") == 0);

    // 6c. Пробелы и CRLF после открывающих ''' допустимы
    init_mock(&m, "$'''  \r\nline {x}\r\n''' rest");
    assert(scan_format_token(&m.base, valid));
    assert(m.base.result_symbol == LITERAL_FORMAT_MULTILINE_STRING);
    assert(strcmp(m.input + m.pos, " rest") == 0);

    // 6d. Табуляция после ''' не делает строку многострочной
    init_mock(&m, "$'''\t\nabc''' rest");
    assert(!scan_format_token(&m.base, valid));

    // 6e. Обратный слеш не экранирует закрывающую кавычку (как FORMATSTRINGNUM)
    init_mock(&m, "$'a\\' rest");
    assert(scan_format_token(&m.base, valid));
    assert(m.base.result_symbol == LITERAL_FORMAT_STRING);
    assert(strcmp(m.input + m.pos, " rest") == 0);

    // 7. Выражение в { } перенесено на другую строку
    init_mock(&m, "$'''\n{{text}} {age +\n1}\n'''");
    assert(!scan_format_token(&m.base, valid));

    // 8. Некорректные скобки в многострочной форматной строке
    init_mock(&m, "$'''{1}}'''");
    assert(!scan_format_token(&m.base, valid));

    // 9. Не форматная строка (hex-литерал)
    init_mock(&m, "$FF");
    assert(!scan_format_token(&m.base, valid));

    // 10. Не '$' в начале
    init_mock(&m, "'abc'");
    assert(!scan_format_token(&m.base, valid));
}

int main(void)
{
    test_skip_string_literal();
    test_skip_comments();
    test_skip_brace_or_directive();
    test_scan_pp_else_block();
    test_scan_lambda_arrow();
    test_scan_format_token();
    printf("All scanner unit tests passed!\n");
    return 0;
}
