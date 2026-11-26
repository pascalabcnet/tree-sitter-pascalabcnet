# Сборка нативных библиотек для Linux / macOS.
# Использование: make -C native [RID=linux-x64] [all|runtime|parser|fixtures]
#
# Аргументы RID определяются автоматически (linux-x64, linux-arm64,
# osx-x64, osx-arm64), можно переопределить вручную.

UNAME_S := $(shell uname -s)
UNAME_M := $(shell uname -m)

ifeq ($(UNAME_S),Darwin)
    SOEXT := dylib
    LIBPFX := lib
    ifeq ($(UNAME_M),arm64)
        RID ?= osx-arm64
    else
        RID ?= osx-x64
    endif
else
    SOEXT := so
    LIBPFX := lib
    ifeq ($(UNAME_M),aarch64)
        RID ?= linux-arm64
    else
        RID ?= linux-x64
    endif
endif

BUILD_DIR := ../build/runtimes/$(RID)/native
CC ?= cc
CFLAGS ?= -O2 -fPIC -std=c11
# Feature-test-макросы обязательны при -std=c11 на glibc (как у апстрима
# tree-sitter): иначе fdopen (POSIX) и le16toh/be16toh (endian.h) скрыты.
CFLAGS += -D_POSIX_C_SOURCE=200112L -D_DEFAULT_SOURCE -D_DARWIN_C_SOURCE

TS_DIR := ../external/tree-sitter
TS_INC := -I$(TS_DIR)/lib/include -I$(TS_DIR)/lib/src
# Как у апстрима: runtime экспортирует только API (через TS_PUBLIC)
TS_CFLAGS := $(CFLAGS) -fvisibility=hidden

# Исходники tree-sitter runtime (без lib.c — это амальгамация)
TS_SRCS := alloc get_changed_ranges language lexer node parser point query \
           stack subtree tree tree_cursor wasm_store
TS_SRCS := $(addprefix $(TS_DIR)/lib/src/,$(addsuffix .c,$(TS_SRCS)))

# Тестовые фикстуры для чужих тестов биндингов (bindings/dotnet)
FIXTURES := javascript c json python html rust bash cpp typescript tsx

all: runtime parser

runtime: $(BUILD_DIR)/$(LIBPFX)tree-sitter.$(SOEXT)

parser: $(BUILD_DIR)/$(LIBPFX)tree-sitter-pascalabcnet.$(SOEXT)

fixtures: $(foreach f,$(FIXTURES),$(BUILD_DIR)/$(LIBPFX)tree-sitter-$(f).$(SOEXT))

$(BUILD_DIR):
	mkdir -p $@

$(BUILD_DIR)/$(LIBPFX)tree-sitter.$(SOEXT): $(TS_SRCS) | $(BUILD_DIR)
	$(CC) $(TS_CFLAGS) -shared $(TS_INC) $(TS_SRCS) -o $@

$(BUILD_DIR)/$(LIBPFX)tree-sitter-pascalabcnet.$(SOEXT): ../src/parser.c ../src/scanner.c | $(BUILD_DIR)
	$(CC) $(CFLAGS) -shared -I../src ../src/parser.c ../src/scanner.c -o $@

# Каждая фикстура: parser.c + scanner.c (если есть) из своего субмодуля
$(BUILD_DIR)/$(LIBPFX)tree-sitter-%.$(SOEXT): ../external/tree-sitter-%/src/parser.c | $(BUILD_DIR)
	$(CC) $(CFLAGS) -shared -I../external/tree-sitter-*/src \
	    ../external/tree-sitter-$*/src/parser.c \
	    $(wildcard ../external/tree-sitter-$*/src/scanner.c) -o $@

# TypeScript: два языка в одном репозитории (typescript/ и tsx/)
$(BUILD_DIR)/$(LIBPFX)tree-sitter-typescript.$(SOEXT): ../external/tree-sitter-typescript/typescript/src/parser.c | $(BUILD_DIR)
	$(CC) $(CFLAGS) -shared -I../external/tree-sitter-typescript/typescript/src \
	    ../external/tree-sitter-typescript/typescript/src/parser.c \
	    ../external/tree-sitter-typescript/typescript/src/scanner.c -o $@

$(BUILD_DIR)/$(LIBPFX)tree-sitter-tsx.$(SOEXT): ../external/tree-sitter-typescript/tsx/src/parser.c | $(BUILD_DIR)
	$(CC) $(CFLAGS) -shared -I../external/tree-sitter-typescript/tsx/src \
	    ../external/tree-sitter-typescript/tsx/src/parser.c \
	    ../external/tree-sitter-typescript/tsx/src/scanner.c -o $@

.PHONY: all runtime parser fixtures