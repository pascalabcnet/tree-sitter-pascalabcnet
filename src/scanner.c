// Внешний сканер для:
// 0: lambdaArrow ('->' или '→')
// 1: ppElseBlock ('{$ELSE} ... {$ENDIF}' с учётом вложенности)

// Токен lambdaArrow вынесен в external, потому что '->' уже занят обычным токеном
// kArrow (функциональные типы T1->T2): сканер отдаёт lambdaArrow только
// когда парсер его ждёт (valid_symbols), иначе лексер сам разбирает kArrow
// или минус/сравнение. Индекс lambdaArrow в externals = 0.

#include "tree_sitter/parser.h"

enum TokenType {
    LAMBDA_ARROW,
    PP_ELSE_BLOCK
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

static inline char to_lower_ascii(int32_t c)
{
    if (c >= 'A' && c <= 'Z')
        return (char)(c + ('a' - 'A'));
    return (c >= 0 && c <= 127) ? (char)c : 0;
}

static inline bool is_ident_char(int32_t c)
{
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
           (c >= '0' && c <= '9') || c == '_';
}

// Проверяет, совпадает ли начало директивы с target (в нижнем регистре)
// Предполагается, что '{' и '$' уже прочитаны.
static bool match_directive_prefix(TSLexer *lexer, const char *target)
{
    for (int i = 0; target[i] != '\0'; i++) {
        if (to_lower_ascii(lexer->lookahead) != target[i])
            return false;
        lexer->advance(lexer, false);
    }
    return !is_ident_char(lexer->lookahead);
}

// Пропускает однострочную ('...') и многострочную ('''...''') строку.
// Предполагается, что lexer->lookahead == '\''.
static void skip_string_literal(TSLexer *lexer)
{
    lexer->advance(lexer, false); // съедаем первую '\''

    if (lexer->lookahead == '\'') {
        lexer->advance(lexer, false); // съедаем вторую '\''
        if (lexer->lookahead == '\'') {
            // Многострочная строка '''...'''
            lexer->advance(lexer, false);
            int quotes = 0;
            while (lexer->lookahead != 0) {
                if (lexer->lookahead == '\'') {
                    quotes++;
                    lexer->advance(lexer, false);
                    if (quotes == 3)
                        return;
                } else {
                    quotes = 0;
                    lexer->advance(lexer, false);
                }
            }
            return;
        }
        // Пустая строка '' уже полностью прочитана
        return;
    }

    // Однострочная строка '...' с экранированием через ''
    while (lexer->lookahead != 0) {
        if (lexer->lookahead == '\'') {
            lexer->advance(lexer, false);
            if (lexer->lookahead == '\'') {
                lexer->advance(lexer, false);
            } else {
                return;
            }
        } else if (lexer->lookahead == '\n') {
            return;
        } else {
            lexer->advance(lexer, false);
        }
    }
}

// Пропускает однострочный комментарий // ... до конца строки.
// Предполагается, что первый '/' уже прочитан и lexer->lookahead == '/'.
static void skip_slash_comment(TSLexer *lexer)
{
    lexer->advance(lexer, false); // съедаем второй '/'
    while (lexer->lookahead != 0 && lexer->lookahead != '\n')
        lexer->advance(lexer, false);
}

// Пропускает блочный комментарий (* ... *).
// Предполагается, что '(' уже прочитана и lexer->lookahead == '*'.
static void skip_paren_comment(TSLexer *lexer)
{
    lexer->advance(lexer, false); // съедаем '*'
    while (lexer->lookahead != 0) {
        if (lexer->lookahead == '*') {
            lexer->advance(lexer, false);
            if (lexer->lookahead == ')') {
                lexer->advance(lexer, false);
                return;
            }
        } else {
            lexer->advance(lexer, false);
        }
    }
}

// Пропускает обычный комментарий { ... } или директиву препроцессора {$...}.
// Обновляет глубину вложенности depth при встрече {$ifdef}, {$ifndef} и {$endif}.
// Предполагается, что lexer->lookahead == '{'.
static void skip_brace_or_directive(TSLexer *lexer, int *depth)
{
    lexer->advance(lexer, false); // съедаем '{'

    if (lexer->lookahead == '$') {
        lexer->advance(lexer, false); // съедаем '$'
        if (to_lower_ascii(lexer->lookahead) == 'i') {
            lexer->advance(lexer, false);
            if (to_lower_ascii(lexer->lookahead) == 'f') {
                lexer->advance(lexer, false);
                if (match_directive_prefix(lexer, "def") ||
                    match_directive_prefix(lexer, "ndef")) {
                    (*depth)++;
                }
            }
        } else if (match_directive_prefix(lexer, "endif")) {
            (*depth)--;
        }
    }

    // Дочитываем комментарий или директиву до закрывающей '}'
    while (lexer->lookahead != 0 && lexer->lookahead != '}')
        lexer->advance(lexer, false);
    if (lexer->lookahead == '}')
        lexer->advance(lexer, false);
}

// Пропускает блок {$ELSE} ... {$ENDIF} с учётом вложенности, строк и комментариев.
static bool scan_pp_else_block(TSLexer *lexer)
{
    if (lexer->lookahead != '{')
        return false;
    lexer->advance(lexer, false);

    if (lexer->lookahead != '$')
        return false;
    lexer->advance(lexer, false);

    if (!match_directive_prefix(lexer, "else"))
        return false;

    // Дочитываем закрывающую '}' у самого "{$ELSE...}"
    while (lexer->lookahead != 0 && lexer->lookahead != '}')
        lexer->advance(lexer, false);
    if (lexer->lookahead == '}')
        lexer->advance(lexer, false);

    int depth = 1;
    while (lexer->lookahead != 0 && depth > 0) {
        if (lexer->lookahead == '\'') {
            skip_string_literal(lexer);
            continue;
        }

        if (lexer->lookahead == '/') {
            lexer->advance(lexer, false);
            if (lexer->lookahead == '/') {
                skip_slash_comment(lexer);
            }
            continue;
        }

        if (lexer->lookahead == '(') {
            lexer->advance(lexer, false);
            if (lexer->lookahead == '*') {
                skip_paren_comment(lexer);
            }
            continue;
        }

        if (lexer->lookahead == '{') {
            skip_brace_or_directive(lexer, &depth);
            continue;
        }

        lexer->advance(lexer, false);
    }

    lexer->result_symbol = PP_ELSE_BLOCK;
    return true;
}

static bool scan_lambda_arrow(TSLexer *lexer) 
{
    // Юникодная стрелка '→' (U+2192)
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

bool tree_sitter_pascalabcnet_external_scanner_scan(void *payload, TSLexer *lexer, const bool *valid_symbols)
{
    (void)payload;

    // При неудаче лексер автоматически откатывает позицию на начало сканирования.
    while (lexer->lookahead == ' ' || lexer->lookahead == '\t' ||
           lexer->lookahead == '\r' || lexer->lookahead == '\n')
        lexer->advance(lexer, true);

    if (valid_symbols[PP_ELSE_BLOCK] && lexer->lookahead == '{') {
        if (scan_pp_else_block(lexer))
            return true;
    }

    if (!valid_symbols[LAMBDA_ARROW])
        return false;
    
    return scan_lambda_arrow(lexer);
}
