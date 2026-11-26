// Внешний сканер для токена lambdaArrow ('->' или '→').
// Объявлен в grammar.js как externals: $ => [$.lambdaArrow].
//
// Токен вынесен в external, потому что '->' уже занят обычным токеном
// kArrow (функциональные типы T1->T2): сканер отдаёт lambdaArrow только
// когда парсер его ждёт (valid_symbols), иначе лексер сам разбирает kArrow
// или минус/сравнение. Индекс lambdaArrow в externals = 0.

#include "tree_sitter/parser.h"

enum TokenType {
    LAMBDA_ARROW,
};

void *tree_sitter_pascalabcnet_external_scanner_create(void) { return NULL; }

void tree_sitter_pascalabcnet_external_scanner_destroy(void *payload) { (void)payload; }

unsigned tree_sitter_pascalabcnet_external_scanner_serialize(void *payload, char *buffer)
{
    (void)payload;
    (void)buffer;
    return 0;
}

void tree_sitter_pascalabcnet_external_scanner_deserialize(void *payload, const char *buffer, unsigned length)
{
    (void)payload;
    (void)buffer;
    (void)length;
}

bool tree_sitter_pascalabcnet_external_scanner_scan(void *payload, TSLexer *lexer, const bool *valid_symbols)
{
    (void)payload;

    if (!valid_symbols[LAMBDA_ARROW])
        return false;

    // Пробелы/табуляции/переводы строк перед стрелкой допустимы:
    //   x -> expr
    // При неудаче лексер сбрасывает позицию, поэтому пропуск безопасен.
    while (lexer->lookahead == ' ' || lexer->lookahead == '\t' ||
           lexer->lookahead == '\r' || lexer->lookahead == '\n')
        lexer->advance(lexer, true);

    // Юникодная стрелка '→' (U+2192) — сравниваем как кодовую точку,
    // чтобы не зависеть от кодировки исходника.
    if (lexer->lookahead == 0x2192) {
        lexer->advance(lexer, false);
        lexer->result_symbol = LAMBDA_ARROW;
        return true;
    }

    if (lexer->lookahead != '-')
        return false;
    lexer->advance(lexer, false);

    if (lexer->lookahead != '>')
        return false;
    lexer->advance(lexer, false);

    lexer->result_symbol = LAMBDA_ARROW;
    return true;
}
