// Feature flags

// Try to support preprocessor better - отключили для PascalABC.NET.
const use_pp      = false;

// Глобальная таблица приоритетов

const PREC = {
	// Инструкции и самые слабые конструкции
	STMT_LOWEST: 0,    // простые инструкции (exprAsStatementTr)
	EXPR_LOWEST: 0,    // x -> expr, if..then..else (тернарное выражение)
	STMT_IF_ELSE: 2,   // if..then..else как инструкция (выше тернарного выражения)
	STMT_COMPOUND: 3,  // repeat, try, case

	// Выражения (от слабых к сильным)
	EXPR_TERNARY: 5,        // cond ? a : b
	EXPR_TO: 6,             // a to b (KeyValuePair)
	EXPR_TUPLE: 8,          // (a, b)
	EXPR_RANGE: 10,         // 1..10
	EXPR_COMPARE: 20,       // =, <>, <, >, <=, >=, in, is, not in, ??
	EXPR_ADD: 30,           // +, -, or, xor
	EXPR_MUL: 40,           // *, /, div, mod, and, shl, shr, as
	EXPR_UNARY: 50,         // not, +x, -x, @x, x^, **
	EXPR_AWAIT: 55,         // await expr (выше + и *, но ниже . и ())
	EXPR_NEW: 58,           // new T(args), new T[n], new class(...)
	EXPR_POSTFIX: 60,       // ., ?., [], ?[], (), &<>, (expr), ^n

	// Составные типы (выше EXPR_NEW и EXPR_COMPARE, чтобы List<T> и T? не рвались)
	TYPE_SUBRANGE: 61,    
	TYPE_COMPLEX: 62,  // typerefDot, typerefTpl, typerefPtr
	TYPE_NULLABLE: 63, // typerefNullable (T?)
};

// Все ключевые слова PascalABC.NET, допустимые после '.' (ABCPascal.y: keyword)
// kOperator тут намеренно нет, он не входит в _identOrKeyword
const keywordTokens = $ => choice(
	$.kDefault, $.kType, $.kClass, $.kRecord, $.kInterface,
	$.kBegin, $.kEnd, $.kVar, $.kConst, $.kResourcestring,
	$.kProcedure, $.kFunction, $.kConstructor, $.kDestructor,
	$.kProperty, $.kRead, $.kWrite, $.kOut, $.kLabel,
	$.kArray, $.kSet, $.kFile, $.kString, $.kSequence, $.kOf,
	$.kFor, $.kTo, $.kDownto, $.kForeach, $.kIn, $.kWhile, $.kRepeat,
	$.kUntil, $.kIf, $.kThen, $.kElse, $.kCase, $.kWith, $.kGoto,
	$.kTry, $.kExcept, $.kFinally, $.kRaise, $.kOn, $.kDo,
	$.kIs, $.kAs, $.kNot, $.kAnd, $.kOr, $.kXor, $.kDiv, $.kMod,
	$.kShl, $.kShr, $.kNil, $.kTrue, $.kFalse, $.kInherited,
	$.kUnit, $.kProgram, $.kLibrary, $.kUses, $.kNamespace,
	$.kImplementation, $.kInitialization, $.kFinalization,
	$.kPublic, $.kPrivate, $.kProtected, $.kInternal,
	$.kStatic, $.kVirtual, $.kAbstract, $.kOverride, $.kOverload,
	$.kReintroduce, $.kForward, $.kExternal, $.kName, $.kExport,
	$.kAuto, $.kAsync, $.kAwait, $.kLock, $.kLoop, $.kYield,
	$.kMatch, $.kWhen, $.kStep, $.kPartial, $.kSealed, $.kParams,
	$.kEvent, $.kWhere, $.kSizeof, $.kTypeof, $.kExit, $.kIndex,
	$.kExtensionmethod, $.kNew, $.kImplicit, $.kExplicit
);

// Helpers

const op = {
	infix:   (prio, lhs, op, rhs)      => prec.left(prio, seq(
		field('lhs',      lhs),
		field('operator', op),
		field('rhs',      rhs)
	)),
	prefix:  (prio, operator, operand) => prec.left(prio, seq(
		field('operator', operator),
		field('operand',  operand)
	)),
	postfix: (prio, operand, operator) => prec.left(prio, seq(
		field('operand',  operand),
		field('operator', operator)
	)),

	args: (prio, entity, open, args, close) => prec.left(prio, seq(
		field('entity', entity), open, field('args', args), close
	))
}

function delimited1(rule, delimiter = ',', precedence=0) {
	return seq(
		optional(repeat1(prec(precedence,seq(rule, delimiter)))),
		rule
	);
}

function delimited(rule, delimiter = ',') {
	return optional(delimited1(rule, delimiter));
}

// _classAttrs<mask>: оставшиеся атрибуты класса/интерфейса без повторов
function classAttributeRules() {
	const attrs = [
		['kAuto', 1],
		['kSealed', 2],
		['kPartial', 4],
		['kAbstract', 8],
		['kStatic', 16],
	];
	const rules = {};
	for (let mask = 0; mask < 31; mask++) {
		rules['_classAttrs' + mask] = $ => {
			const alts = [];
			for (const [name, bit] of attrs) {
				if (mask & bit) continue;
				const next = mask | bit;
				alts.push(next === 31 ? $[name] : seq($[name], optional($['_classAttrs' + next])));
			}
			return choice(...alts);
		};
	}
	return rules;
}

// Preprocessor wrapper.
// This just supports a single `if[def] ... [else[if] ...]* endif` right now.
// It is inteded for code like this:
//
//   procedure foo;
//   {$ifdef bla}
//   var i: integer;
//   begin
//     inc(i);
//   end;
//   {$else}
//   var j: integer;
//   begin
//     dec(j);
//   end;
//   {$endif}
//
// If we don't handle this case explicitly, tree-sitter produces a completely
// broken AST, which severely messes up the syntax highlighting.
//
// Ideally, we would want to support nested ifdefs as well, but that will be
// more complex.
//
// A word of caution: It is tempting to sprinkle this macro in many more
// places, but unfortunately tihs results in a significant performance penalty.
// Use it sparingly! A general rule of thumb is to use it only in situations
// where otherwise a severly broken parse tree would be generated. For small
// errors that TreeSitter can recover from automatically, it is better not to
// use it.
function pp($, ...rule) {
	if (!use_pp)
		return seq(...rule);
	return (
		choice(
			seq(...rule),
			seq(
				alias(/\{\$if[^}]*\}/i, $.pp),
				...rule,
				repeat(seq(
					alias(/\{\$else[^}]*\}/i, $.pp),
					...rule
				)),
				alias(/\{\$end[^}]*\}/i, $.pp)
			),
		)
	);
}

// tr = Trailing
// Return the trailing equivalent of a rule, aliased to the non-trailing version.
const tr = ($,rule) =>
	rule[0] == '_' ? $[rule+'Tr'] : alias($[rule+'Tr'], $[rule])

// Generate rules for trailing & non-trailing statements
function statements(trailing) {
	let rn            = x => trailing ? x + 'Tr' : x
	let lastStatement = $ => trailing ? optional(tr($,'_statement')) : $._statement;
	let lastStatement1= $ => trailing ? tr($,'_statement') : $._statement;
	let semicolon     = trailing ? [] : [';'];

	return Object.fromEntries([

		// правая ассоциативность для захвата ближайшего первого statement, если он есть
		// В остальных statements то же самое
		[rn('if'),          $ => prec.right(seq(
			$.kIf, field('condition', $._expr), $.kThen,
			field('then', lastStatement($))
		))],

		// Приоритет выше if на всякий случай, чтобы не было проблем с "dangling else"
		// А также выше exprIfThen, чтобы при неоднозначности выбиралась управляющая инструкция, а не expr
		[rn('ifElse'),      $ => prec.right(PREC.STMT_IF_ELSE, seq(
			$.kIf, field('condition', $._expr), $.kThen,
			field('then', optional(tr($,'_statement'))),
			$.kElse,
			field('else', lastStatement($))
		))],

		[rn('while'),       $ => prec.right(seq(
			$.kWhile, field('condition', $._expr), $.kDo,
			field('body', lastStatement($))
		))],

		// 
		[rn('repeat'),      $ => prec(PREC.STMT_COMPOUND, seq(
			$.kRepeat,
			field('body', optional(tr($,'statements'))),
			$.kUntil, field('condition', $._expr),
			...semicolon
		))],

		[rn('for'),         $ => prec.right(seq(
			$.kFor,
			field('start',
				// PascalABC.NET: for var i: integer := 1 to 10 do
				// prec(1) — чтобы for var i выигрывал у varAssignDef как statement
				prec(1, seq(
							optional($.kVar),
							field('varName', $.identifier),
							optional(seq(':', field('varType', $.type))),
							$.kAssign, 
							field('varStart', $._expr)
						)
					)
			),
			seq(
				choice($.kTo, $.kDownto),
				field('end', $._expr),
				optional(seq($.kStep, field('step', $._expr)))
			),
			$.kDo,
			field('body', lastStatement($))
		))],

		[rn('foreach'),     $ => prec.right(seq(
			$.kForeach,
			field('iterator', choice(
				$._expr,
				// PascalABC.NET: foreach var x in arr do
				// PascalABC.NET: foreach var x: integer in arr do
				seq($.kVar, field('varName', $.identifier),
					optional(seq(':', field('varType', $.type)))
				),
				// PascalABC.NET: foreach var (a,b) in dict do — деструктуризация
				seq($.kVar, '(', field('varName', delimited1($.identifier)), ')'),
				// PascalABC.NET: foreach x: integer in arr do
				// (ABCPascal.y: identifier optional_type_specification;
				//  форма без типа парсится как _expr)
				seq(field('varName', $.identifier), ':', field('varType', $.type))
			)),
			$.kIn,
			field('iterable', $._expr),
			// PascalABC.NET: foreach var x in arr index i do
			optional(seq($.kIndex, field('index', $.identifier))),
			$.kDo,
			field('body', lastStatement($))
		))],

		// PascalABC.NET: loop N do stmt — повторить stmt ровно N раз
		[rn('loop'),        $ => prec.right(seq(
			$.kLoop,
			field('count', $._expr), $.kDo,
			field('body', lastStatement($))
		))],

		// PascalABC.NET: lock obj do stmt — захват монитора (аналог C# lock)
		[rn('lock'),        $ => prec.right(seq(
			$.kLock,
			field('expr', $._expr), $.kDo,
			field('body', lastStatement($))
		))],

		// PascalABC.NET: yield expr — возврат значения из генератора
		// yield sequence expr — возврат последовательности
		[rn('yield'),       $ => seq(
			$.kYield,
			optional($.kSequence),
			field('expr', $._expr),
			...semicolon
		)],

		// PascalABC.NET: match expr with pattern: stmt ... end
		[rn('match'),       $ => seq(
			$.kMatch,
			field('expr', $._expr),
			$.kWith,
			optional(seq(
				delimited1(tr($, 'matchArm'), ';'),
				optional(';')
			)),
			// PascalABC.NET: else без ':' тоже допустим
			optional(seq($.kElse, optional(':'), optional(tr($, '_statements')))),
			$.kEnd, ...semicolon
		)],

		// Ветка match: два варианта структуры
		// 1. Паттерн типа:  var : TypeName [when guard] : body  — два ':'
		// 2. Обычный паттерн: pattern [when guard] : body       — одно ':'
		// Паттерн типа выделен отдельно чтобы парсер не путал два ':' с одним
		[rn('matchArm'),    $ => choice(
			seq(
				field('typePattern', $.matchPatternType),
				':',
				field('body', lastStatement($))
			),
			seq(
				field('pattern', $.matchPattern),
				':',
				field('body', lastStatement($))
			),
		)],

		[rn('exceptionHandler'), $ => seq(
			$.kOn,
			field('variable', optional(seq($.identifier, ':'))),
			field('exception', $.typeref), $.kDo,
			field('body', lastStatement($))
		)],

		[rn('exceptionElse'), $ => seq(
			$.kElse, optional(tr($, '_statements'))
		)],

		[rn('_exceptionHandlers'), $ => seq(
			repeat($.exceptionHandler),
			choice($.exceptionHandler, tr($,'exceptionHandler')),
			optional($.exceptionElse)
		)],

		[rn('try'),         $ => prec(PREC.STMT_COMPOUND, seq(
			$.kTry,
			field('try', optional(tr($,'statements'))),
			choice(
				field('except', seq(
					$.kExcept,
					optional(
						choice(tr($,'statements'),
						tr($,'_exceptionHandlers'))
					)
				)),
				field('finally', seq(
					$.kFinally,
					optional(tr($,'statements'))
				))
			),
			$.kEnd, ...semicolon
		))],

		[rn('caseCase'),    $ => seq(
			field('label', $.caseLabel),
			field('body', lastStatement($))
		)],

		[rn('case'),        $ => prec(PREC.STMT_COMPOUND, seq(
			$.kCase, $._expr, $.kOf,
			repeat($.caseCase),
			optional(tr($,'caseCase')),
			optional(seq(
				$.kElse,
				optional(':'),
				optional(tr($,'_statements'))
			)),
			$.kEnd, ...semicolon
		))],

		[rn('block'),       $ => seq(
			$.kBegin,
			optional(tr($,'_statements')),
			$.kEnd, ...semicolon
		)],

		[rn('with'),        $ => prec.right(seq(
			$.kWith, delimited1(field('entity', $._expr)), $.kDo,
			field('body', lastStatement($))
		))],

		// ABCPascal.y: raise_stmt - голый raise (re-raise) и raise с исключением;
		// prec.right: при `raise (e)` скобки принадлежат выражению-исключению
		[rn('raise'),       $ => prec.right(seq(
			$.kRaise,
			optional(field('exception', $._expr)),
			...semicolon
		))],

		[rn('_exprAsStatement'),   $ => choice(
			seq($._stmtRef, ...semicolon),
			// (^expr); — инструкция-выражение: синтаксис допустим, ошибка компилятора семантическая
			seq(alias($.exprParensFromEnd, $.exprParens), ...semicolon),
		)],

		[rn('goto'),        $ => seq($.kGoto, $._labelName, ...semicolon)],

		[rn('_nonEmptyStatementWithoutBlock'), $ => choice(
			seq($.assignment, ...semicolon),
			seq($.varDef, ...semicolon),
			$[rn('_exprAsStatement')],
			alias($[rn('if')],        $.if),
			alias($[rn('ifElse')],    $.ifElse),
			alias($[rn('while')],     $.while),
			alias($[rn('repeat')],    $.repeat),
			alias($[rn('for')],       $.for),
			alias($[rn('foreach')],   $.foreach),
			alias($[rn('loop')],      $.loop),
			alias($[rn('lock')],      $.lock),
			alias($[rn('yield')],     $.yield),
			alias($[rn('match')],     $.match),
			alias($[rn('try')],       $.try),
			alias($[rn('case')],      $.case),
			alias($[rn('with')],      $.with),
			alias($[rn('raise')],     $.raise),
			alias($[rn('goto')],      $.goto)
		)],

		[rn('_nonEmptyStatement'), $ => choice(
			$[rn('_nonEmptyStatementWithoutBlock')],
			alias($[rn('block')], $.block)
		)],

		[rn('_statement'), $ => choice(
			...semicolon,
			$[rn('_nonEmptyStatement')]
		)],

	]);
}

// Завершение модуля (ABCPascal.y: initialization_part tkPoint)
function unitEnding($) {
	return choice(
		seq(tr($, 'block'), $.kEndDot),
		seq(
			optional(seq(
				$.initialization,
				optional($.finalization)
			)),
			$.kEnd, $.kEndDot
		),
	);
}

// Классический модуль с обязательными interface и implementation
function classicUnitBody($, keyword) {
	return seq(
		keyword, $.moduleName, ';',
		$.interface,
		$.implementation,
		unitEnding($)
	);
}

// Упрощённый модуль без interface / implementation
function simpleUnitBody($, keyword) {
	return prec(1, seq(
		keyword, $.moduleName, ';',
		repeat($.declUses),
		repeat($.declExport),
		optional($._definitions),
		unitEnding($)
	));
}

// Вспомогательная функция для сборки заголовка процедуры/функции без дублирования
function procFuncSignature($, kind, withModifiers) {
	return seq(
		...(withModifiers ? [optional($._procModifiers)] : []),
		kind,
		field('name', $.funcName),
		field('args', optional($.declArgs)),
		optional(seq(':', field('type', $.type))),
	);
}

function shortProcFuncRule($, withModifiers) {
	return choice(
		// Короткая функция: тело — выражение (ABCPascal.y: expr_l1_func_decl_lambda)
		seq(
			procFuncSignature($, $.kFunction, withModifiers),
			optional(seq(';', $._shortProcAttributes)),
			$.kAssign,
			field('shortBody', $._expr),
			';'
		),
		// Короткая процедура: тело — инструкция (ABCPascal.y: unlabelled_stmt)
		seq(
			procFuncSignature($, $.kProcedure, withModifiers),
			optional(seq(';', $._shortProcAttributes)),
			$.kAssign,
			field('shortBody', $._nonEmptyStatement)
		),
	);
}

module.exports = grammar({
	name: "pascalabcnet",

	extras: $ => [$._space, $.comment, $.ppElseBlock, $.pp],

	word: $ => $.identifier,

	externals: $ => [
		$.lambdaArrow,
		$.ppElseBlock
	],

	conflicts: $ => [
		// PascalABC.NET: лямбды — cover grammar конфликты.
		// Все — из семейства «const x = (y: ...»: record-инициализатор (name: значение),
		// аргументы лямбды (name: тип) и скобочное выражение начинаются одинаково, а
		// после «name:» значение и тип пересекаются сами (лямбда против proc-типа,
		// кортеж против кортежного типа, enum против сравнения). GLR держит обе ветки
		// до ')' / '->', которые и разрешают неоднозначность — как ABCPascal.y, где
		// параметры парсятся как выражения и переинтерпретируются в ident_list.
		[$._stmtRef, $.lambdaArgGroup, $._simpleOrTemplateTyperef, $.declEnumValue], // (y: (z, ...: expr / имя параметра / кортежный тип / enum-тип
		[$._stmtRef, $.lambdaArgs, $.lambdaArgGroup, $._simpleOrTemplateTyperef, $.declEnumValue],
		[$._stmtRef, $.lambdaArgs, $.lambdaArgGroup, $._simpleOrTemplateTyperef],
		[$._stmtRef, $.lambdaArgGroup],                         // (x, y ...: кортеж-выражение против списка имён параметров
		[$._stmtRef, $.lambdaArgs, $.lambdaArgGroup],
		[$.lambdaArgs, $.lambdaArgGroup],
		[$._ref, $._exprAsStatementTr],                
		[$._stmtRef, $.lambdaArgGroup, $._simpleOrTemplateTyperef],             // (y: ((z, ...: вложенная скобка после «name:»                
		[$._stmtRef, $._simpleOrTemplateTyperef],               // (y: z;: значение против типа после «name:»                         
		[$._stmtRef, $.declEnumValue],                          // (y: (z = 1): сравнение (z = 1) против enum со значением
		[$.lambdaArgs, $.declArgs],                             // function() ...: лямбда против proc-типа function(args): T
		[$.lambdaArgGroup, $.declArg],                          // function(x: T; ...: параметры лямбды против параметров процедуры
		// Паттерн типа: конфликты из-за разных веток в matchArm
		[$._simpleOrTemplateTyperef, $.matchPatternType],
		[$.matchPatternItem, $.matchPatternType],
		[$.defProc, $._declClassBody],
		[$._declClassBody],
		// operator name(args): Type — Type может быть typeref или declEnum
		[$._simpleOrTemplateTyperef, $.declEnumValue],
		[$.tupleTarget, $._addrExpr],
		[$.varAssignDef, $.exprLetVar, $.letBinding],
	],

	rules: {
		root:               $ => optional(choice(
			$.program,
			$.library,
			$.simpleLibrary,
			$.unit,
			$.simpleUnit,    // PascalABC.NET: unit без interface/implementation
			$.namespaceUnit, // PascalABC.NET: namespace MyLib;
			$.simpleNamespaceUnit,
			$.shortProgram,  // PascalABC.NET: ## ...
			$.bareProgram,   // PascalABC.NET: begin...end. без program
			prec(-1, $._definitions),   // For include files (lowest priority)
		)),

		// HIGH LEVEL ----------------------------------------------------------

		program:            $ => seq(
			$.kProgram, 
			$.moduleName,
			optional(seq('(', field('params', delimited1($.identifier)), ')')),
			';',
			repeat($.declUses),
			optional($._definitions),
			tr($,'block'),
			$.kEndDot
		),

		library:             $ => classicUnitBody($, $.kLibrary),
		simpleLibrary:       $ => simpleUnitBody($, $.kLibrary),

		unit:                $ => classicUnitBody($, $.kUnit),
		simpleUnit:          $ => simpleUnitBody($, $.kUnit),

		namespaceUnit:       $ => classicUnitBody($, $.kNamespace),
		simpleNamespaceUnit: $ => simpleUnitBody($, $.kNamespace),

		// PascalABC.NET: ## или ### — короткая программа без begin/end/program
		// ## — обычная, ### — с автоподключением модуля SF
		// Может содержать uses перед statements
		shortProgram:       $ => seq(
			choice('##', '###'),
			optional($.declUses),
			repeat($._shortProgramDecl),
			optional(tr($, '_statements'))
		),

		// prec(1) чтобы выигрывать у _definitions когда встречается begin
		bareProgram:        $ => prec(1, seq(
			repeat($.declUses),
			optional($._definitions),
			tr($, 'block'),
			$.kEndDot
		)),

		interface:       $ => seq(
			$.kInterface, 
			repeat($.declUses),
			repeat($.declExport),
			optional($._declarations)
		),

		implementation:  $ => seq(
			$.kImplementation,
			repeat($.declUses),
			optional($._definitions)
		),

		initialization:  $ => seq($.kInitialization, optional(tr($,'_statements'))),
		finalization:    $ => seq($.kFinalization, optional(tr($,'_statements'))),

		moduleName: $ => delimited1($._identOrReserved, $.kDot),

		// STATEMENTS ---------------------------------------------------------

		...statements(false),
		...statements(true),

		assignment:      $ => choice(
			// Обычное присваивание: x := 1, a[i] += 2, obj.prop := 3, p^ := 4
			// (ABCPascal.y: var_reference assign_operator expr_with_func_decl_lambda)
			op.infix(1,
				$._ref,
				choice(
					$.kAssign,
					$.kAssignAdd,
					$.kAssignSub,
					$.kAssignMul,
					$.kAssignDiv
				),
				$._expr
			),
			// PascalABC.NET: кортежное присваивание (a, b) := (b, a) — только :=
			op.infix(1,
				$.tupleTarget,
				$.kAssign,
				$._expr
			),
			// PascalABC.NET: var x := 0, var (a,b) := ..., (var a, var b) := ... (строго :=)
			op.infix(1,
				choice(
					$.varAssignDef,
					$.varTupleTarget,
					$.varTupleInlineTarget,
				),
				$.kAssign,
				$._expr
			),
			// PascalABC.NET: var x: integer := 0 или var x: integer = 0 (допускает := и =)
			op.infix(1,
				$.varTypedAssignDef,
				choice($.kAssign, $.kEq),
				choice($._expr, $.recInitializer, $.arrInitializer)
			),
		),
		
		// PascalABC.NET: (a, b, c) — левая часть кортежного присваивания
		// (ABCPascal.y: tkRoundOpen variable tkComma variable_list tkRoundClose)
		tupleTarget:     $ => seq(
			'(', $._ref, ',', delimited1($._ref), ')'
		),
		
		// PascalABC.NET: var (a, b) := ReadInteger2
		varTupleTarget:  $ => seq(
			$.kVar, '(', $.identifier, ',', delimited1($.identifier), ')'
		),

		// PascalABC.NET: (var a, var b) := (1, 2)
		varTupleInlineTarget: $ => seq(
			'(',
			$.kVar, $.identifier,
			',',
			delimited1(seq($.kVar, $.identifier)),
			')'
		),
 
		// var x := 0 (без явного типа — только :=)
		varAssignDef:      $ => seq(
			$.kVar, delimited1($.identifier)
		),
		
		// var x: integer := 0 / var x: integer = 0 (с явным типом — := или =)
		varTypedAssignDef: $ => prec(1, seq(
			$.kVar, delimited1($.identifier), ':', field('type', $.type)
		)),

		// var x, y: integer;
		varDef:            $ => seq(
			$.kVar, delimited1($.identifier), ':', field('type', $.type)
		),
		
		_labelName:      $ => choice($.identifier, $._decimalInt),

		label:           $ => seq($._labelName, ':'),
		caseLabel:       $ => seq(delimited1($._expr), ':'),

		_statements:     $ => repeat1(choice($._statement,  $.label)),
		_statementsTr:   $ => seq(
			repeat(choice($._statement, $.label)),
			choice(tr($,'_statement'), $._statement, $.label)
		),

		statements:      $ => $._statements,
		statementsTr:    $ => $._statementsTr,

		// EXPRESSIONS ---------------------------------------------------------

		_expr:           $ => choice(
			$.exprFromEnd,
			$._addrExpr,
		),

		// Выражение, которое в ABCPascal.y является addressed_value: всё то же,
		// что _expr, кроме префиксного ^ (index).
		_addrExpr:       $ => choice(
			$._ref, 
			$.exprBinary, 
			$.exprUnary,
			$.exprIs,
			$.exprAs,
			// PascalABC.NET: C#-style тернарный оператор expr ? a : b
			$.exprTernary,
		),

		// Ссылки и вызовы, допустимые как самостоятельная инструкция
		// (ABCPascal.y: proc_call / var_reference + new_expr + await + exit)
		_stmtRef:        $ => choice(
			$.identifier,
			// ABCPascal.y: non_reserved — new можно использовать как
			// имя (New(p) — вызов процедуры указателей, x := new)
			alias($.kNew, $.identifier),
			$.inherited,
			$.exprDot,
			$.exprParens,
			$.exprSubscript,
			$.exprCall,
			alias($.exprDeref, $.exprUnary),
			$.exprNullDot,
			$.exprNullSubscript,
			$.exprAmpersandCall,
			// PascalABC.NET: new T(args) / new T[n]
			$.exprNew,
			$.exprNewAnon,
			$.exprAwait,
			// PascalABC.NET: exit / exit(value)
			$.exprExit,
		),

		_ref:            $ => choice(
			$._stmtRef,
			$._literal,
			// PascalABC.NET: (var x := expr)
			$.exprLetVar,
			$.exprWithLet,
			$.exprBrackets,
			$.lambda,
			$.exprVertArray,
			$.exprTuple,
			// PascalABC.NET: default(T), sizeof(T), typeof(T)
			$.exprDefault,
			$.exprSizeof,
			$.exprTypeof,
			$.exprIfThen,
			// PascalABC.NET: 1..10 как выражение
			$.exprRange,
			// PascalABC.NET: короткие лямбды x->expr, (x,y)->expr, ()->expr
			$.lambdaAbc,
		),

		// PascalABC.NET: new T(args) — создание объекта (аналог T.Create(args))
		// new T[n] / new T[n,m] — выделение массива
		// new T — создание без аргументов (скобки необязательны)
		exprNew:           $ => prec.right(PREC.EXPR_NEW, seq(
			$.kNew,
			field('type', $._simpleOrTemplateTyperef),
			optional(choice(
				seq('(', field('args', optional($.exprArgs)), ')'),
				// PascalABC.NET: new T[n](1,2,3) и new T[n,m]((r1),(r2))
				seq(
					'[', field('dims', delimited($._expr)), ']',
					field('initializer', optional(seq('(', optional($.exprArgs), ')')))
				),
			))
		)),

		// PascalABC.NET: 1..10 — диапазон как выражение
		exprRange:         $ => prec.left(PREC.EXPR_RANGE, seq(
		    field('from', $._expr), '..', field('to', $._expr)
		)),

		// PascalABC.NET: exit — выход из процедуры
		// exit(value) — выход из функции с возвратом значения
		// prec.left(1) — жадно захватывает ( если есть
		exprExit:          $ => prec.left(1, seq(
			$.kExit,
			optional(seq('(', field('value', $._expr), ')'))
		)),

		// PascalABC.NET: if cond then expr else expr — тернарное выражение
		exprIfThen:        $ => prec.right(PREC.EXPR_LOWEST, seq(
			$.kIf,   field('condition', $._expr),
			$.kThen, field('then', $._expr),
			$.kElse, field('else', $._expr)
		)),

		// C#-style тернарный оператор: expr ? trueExpr : falseExpr
		exprTernary:       $ => prec.right(PREC.EXPR_TERNARY, seq(
			field('condition', $._expr),
			'?',
			field('then', $._expr),
			':',
			field('else', $._expr)
		)),

		// PascalABC.NET: (var x := expr) — объявление переменной внутри выражения
		// (ABCPascal.y: var_reference -> tkRoundOpen tkVar identifier tkAssign expr_dq tkRoundClose)
		exprLetVar:        $ => seq(
			'(',
			$.kVar,
			field('name', $.identifier),
			$.kAssign,
			field('value', $._expr),
			')'
		),

		// PascalABC.NET: (var a := 1; var b := 2; a + b) — выражение с локальными объявлениями
		// (ABCPascal.y: variable -> tkRoundOpen var_with_init_for_expr_with_let_list expr tkRoundClose)
		exprWithLet:       $ => seq(
			'(',
			repeat1($.letBinding),
			field('expr', $._expr),
			')'
		),

		letBinding:        $ => seq(
			$.kVar,
			field('name', $.identifier),
			$.kAssign,
			field('value', $._expr),
			';'
		),

		// PascalABC.NET: ident&<T1, T2>, A.B&<T> — явное
		// инстанциирование generic как выражение (ABCPascal.y:
		// variable tkAmpersend template_type_params)
		// Например: var x := Pair&<integer,string>.Create(1,'a')
		exprAmpersandCall: $ => prec.left(PREC.EXPR_POSTFIX, seq(
			field('entity', $._ref), '&',
			$.kLt, field('typeArgs', $.typerefArgs), $.kGt
		)),

		// PascalABC.NET: x -> expr  — лямбда с одним параметром без типа
		// prec.right(0) — правоассоциативна, тело жадно захватывает выражение
		// PascalABC.NET: sizeof(T) — размер типа в байтах
		exprSizeof:        $ => seq(
			$.kSizeof, '(',
			field('type', $._simpleOrTemplateTyperef),
			')'
		),

		// PascalABC.NET: List<>, Dictionary<,>, List&<> — открытый generic-тип в typeof()
		// (ABCPascal.y: empty_template_type_reference)
		typerefOpenTpl:    $ => prec(1, seq(
			field('entity', $._simpleOrTemplateTyperef),
			optional('&'),
			choice(
				$.kNeq,                       // <> как единый токен лексера
				seq($.kLt, repeat(','), $.kGt) // < > или <,>, <,,>
			)
		)),

		// PascalABC.NET: typeof(T) — объект System.Type для типа T
		exprTypeof:        $ => seq(
			$.kTypeof, '(',
			field('type', choice($.type, $.typerefOpenTpl)),
			')'
		),

		// PascalABC.NET: default(T) — значение по умолчанию для типа T
		// 0 для числовых, nil для указателей/классов, false для boolean
		exprDefault:       $ => seq(
			$.kDefault, '(',
			field('type', $._simpleOrTemplateOrQuestionTyperef),
			')'
		),

		// PascalABC.NET: анонимный тип  new class(Field1 := val1, Field2 := val2)
		// prec как у exprNew: new class(...) побеждает _ref (new как имя)
		exprNewAnon:       $ => prec(PREC.EXPR_NEW, seq(
			$.kNew, $.kClass, '(',
			delimited(choice(
				seq(
					field('fieldName', $.identifier),
					$.kAssign,
					field('fieldValue', $._expr)
				),
				field('fieldValue', $._expr)
			)),
			')'
		)),

		// PascalABC.NET: await expr — ожидание асинхронного результата
		exprAwait:         $ => prec.right(PREC.EXPR_AWAIT, seq(
			$.kAwait,
			field('expr', $._expr)
		)),

		// PascalABC.NET: кортеж (a, b, c) — минимум два элемента
		// prec(1) выше exprParens чтобы (a, b) читалось как кортеж, а не скобки
		exprTuple:         $ => prec(PREC.EXPR_TUPLE, seq(
			'(',
			$._expr, ',', delimited1($._expr),
			')'
		)),

		// PascalABC.NET: массив |1, 2, 3|
		// delimited1 вместо delimited — пустой || не поддерживается,
		// это устраняет конфликт kVertBar kVertBar при парсинге
		exprVertArray:     $ => prec.left(seq($.kVertBar, delimited1($._expr), $.kVertBar)),

		// ── MATCH ──────────────────────────────────────────────────────────────

		// Паттерн = один или несколько вариантов через запятую
		matchPattern:      $ => delimited1($.matchPatternItem),

		matchPatternItem:  $ => seq(
			choice(
				$.matchPatternWild,        // _
				$.matchPatternCollection,  // [1, 2]
				$.matchPatternDeconstr,    // TypeName(fields)
				// PascalABC.NET: кортежный паттерн (a, b)
				$.matchPatternTuple,
				$._matchConstExpr,         // константа, литерал или переменная захвата
			),
			optional(seq($.kWhen, field('guard', $._expr)))
		),

		// _ — wildcard
		matchPatternWild:       $ => alias($.kWildcard, '_'),

		// (a, b) — кортежный паттерн в match
		matchPatternTuple:  $ => seq(
			'(', $._matchTupleParam, ',', delimited1($._matchTupleParam), ')'
		),

		// Элемент кортежного паттерна (ABCPascal.y: tuple_pattern_item)
		_matchTupleParam: $ => choice(
			$.matchPatternWild,
			seq($.kVar, field('varName', $.identifier)),
			$.matchPatternDeconstr,
			$.matchPatternCollection,
			$.matchPatternTuple,
			$._signedLiteral
		),

		// [1, var x, _, ..] — паттерн коллекции
		matchPatternCollection: $ => seq(
			'[', delimited($._matchCollectionParam), ']'
		),

		// Элемент коллекционного паттерна (ABCPascal.y: collection_pattern_list_item)
		_matchCollectionParam: $ => choice(
			$._matchTupleParam,
			'..',
		),

		// PascalABC.NET: паттерн типа в match — var: TypeName: body
		// Содержит переменную, имя типа и опциональный when-guard.
		// Размещён в отдельной ветке matchArm (не в matchPatternItem)
		// потому что имеет два ':' — первое внутри паттерна, второе — тела.
		matchPatternType:       $ => seq(
			optional($.kVar),
			field('variable', choice($.identifier, $.matchPatternWild)),
			':',
			field('typeCheck', $._typeArg),
			optional(seq($.kWhen, field('guard', $._expr)))
		),

		// TypeName(a, b) — деструктор
		// Поля могут быть: var x / var x: T / x: T (ABCPascal.y:
		// pattern_out_param_optional_var), wildcard _, литерал, выражение
		matchPatternDeconstr:   $ => seq(
			field('type', $._simpleOrTemplateTyperef),
			'(',
			optional(seq(
				$._matchPatternParam,
				repeat(seq(choice(',', ';'), $._matchPatternParam)))
			),
			')'
		),

		// Параметр деструктора (без обёртки-узла, как в ABCPascal.y)
		_matchPatternParam: $ => choice(
			$.matchPatternWild,
			seq($.kVar, field('varName', $.identifier),
				optional(seq(':', field('varType', $.type)))),
			seq(field('varName', $.identifier), ':', field('varType', $.type)),
			$.matchPatternDeconstr,
			$.matchPatternCollection,
			$.matchPatternTuple,
			$._matchConstExpr,
		),

		// Допустимые атомарные значения в паттерне (ABCPascal.y: const_pattern_expression)
		_matchConstExpr:   $ => choice(
			$._signedLiteral,
			$._simpleOrTemplateTyperef,
			$.exprSizeof,
			$.exprTypeof,
		),

		_signedLiteral:  $ => choice(
			$._literal,
			seq(choice($.kAdd, $.kSub), $.literalNumber),
		),

		// PascalABC.NET: null-safe доступ к полю  a?.b
		exprNullDot: $ => op.infix(PREC.EXPR_POSTFIX, $._ref, $.kQuestionDot, $._identOrKeyword),

		// PascalABC.NET: null-safe индексатор  a?[i]
		// Аналог exprSubscript, но открывающий токен — kQuestionSquare ('?[')
		exprNullSubscript: $ => op.args(PREC.EXPR_POSTFIX,
			$._ref, 
			$.kQuestionSquare,
			$.subscriptArgs, 
			']'
		),

		// PascalABC.NET: короткие стрелочные лямбды
		//   x -> expr          — один параметр без скобок
		//   (x, y) -> expr     — несколько параметров
		//   () -> expr         — без параметров
		//   (x) -> expr        — один параметр в скобках
		//
		// Cover grammar: скобочные варианты ИДЕНТИЧНЫ по структуре
		// exprParens ('(' _expr ')') и exprTuple ('(' _expr ',' delimited1 ')').
		// GLR может совмещать правила только если начальные токены одинаковы.
		lambdaAbc:       $ => prec.right(PREC.EXPR_LOWEST, seq(
			choice(
				// x -> expr (без скобок — без возвращаемого типа)
				field('args', $.identifier),
				// \(a, b) [: ReturnType] -> expr — одиночный распакованный кортеж без внешних скобок
				seq(
					field('args', $.lambdaUnpackedTuple),
					optional(seq(':', field('type', $.type)))
				),
				// (...) [: ReturnType] -> expr
				seq(
					field('args', $.lambdaArgs),
					optional(seq(':', field('type', $.type)))
				),
			),
			$.lambdaArrow,
			field('body', choice($._expr, $.lambdaAssignment, tr($, '_nonEmptyStatement')))
		)),

		// ABCPascal.y: common_lambda_body -> tkRoundOpen assignment tkRoundClose
		lambdaAssignment: $ => seq('(', $.assignment, ')'),

		// Общие параметры лямбд (ABCPascal.y: full_lambda_fp_list):
		//   ()
		//   (x, y)
		//   (x: string)
		//   (x, y: integer; z: real)
		//   (x; y: integer)
		//   (\(a, b), c)
		//   (\(y1, y2), \(x, z))
		lambdaArgs:      $ => seq(
			'(',
			optional(choice(
				// 1. Стандартные группы параметров через ';' (без распаковки)
				delimited1($.lambdaArgGroup, ';'),
				// 2. Список параметров через ',' с распаковкой кортежей (минимум 2 элемента, без ';')
				seq(
					choice($.identifier, $.lambdaUnpackedTuple),
					',',
					delimited1(choice($.identifier, $.lambdaUnpackedTuple))
				)
			)),
			')'
		),

		lambdaArgGroup:  $ => choice(
			seq(
				field('name', delimited1($.identifier)),
				optional(seq(':', field('type', $.type)))
			)
		),

		// PascalABC.NET: распаковка кортежа в параметрах лямбды \(a, b) или \(a, \(b, c))
		// Минимум два элемента (как в ABCPascal.y: lambda_unpacked_params)
		lambdaUnpackedTuple: $ => seq(
			$.kBackSlashParen,
			$._lambdaUnpackedItem,
			',',
			delimited1($._lambdaUnpackedItem),
			')'
		),

		_lambdaUnpackedItem: $ => choice(
			$.identifier,
			$.lambdaUnpackedTuple
		),

		// PascalABC.NET полная запись лямбды в старом стиле
		lambda: $ => prec(3, seq(
			choice($.kProcedure, $.kFunction),
			// PascalABC.NET: function(x, y) -> ..., function(x, y: integer): integer -> ...
			field('args', optional($.lambdaArgs)),
			optional(seq(':', field('type', $.type))),
			$.lambdaArrow,
			field('body', choice($._expr, $.lambdaAssignment, tr($, '_nonEmptyStatement')))
		)),
		inherited:       $ => prec.right(seq($.kInherited, optional($.identifier))),

		exprDot:     $ => op.infix(PREC.EXPR_POSTFIX, $._ref, $.kDot, $._identOrKeyword),
		exprDeref:       $ => op.postfix(PREC.EXPR_UNARY, $._expr, $.kHat),

		// На rhs ограничения аналогично ABCPascal.y
		exprIs:          $ => op.infix(PREC.EXPR_COMPARE, $._addrExpr, $.kIs, 
			choice(
					$._simpleOrTemplateTyperef,
					$.declArray,
					$.isPatternDeconstr,
					$.matchPatternCollection,
					$.matchPatternTuple,
				  )
		),
		exprAs:          $ => op.infix(PREC.EXPR_MUL, $._addrExpr, $.kAs,  choice($._simpleOrTemplateTyperef, $.declArray)),

		// PascalABC.NET: деконструктор в операторе `is` (p is Point(var x, var y))
		// В отличие от match (где var необязателен), здесь привязка требует `var`
		// (ABCPascal.y: is_type_expr tkRoundOpen pattern_out_param_list tkRoundClose)
		isPatternDeconstr: $ => seq(
			field('type', choice($._simpleOrTemplateTyperef, $.declArray)),
			'(',
			delimited1($._isPatternParam, choice(',', ';')),
			')'
		),

		// Параметры деконструктора в `is` (ABCPascal.y: pattern_out_param)
		_isPatternParam: $ => choice(
			$.matchPatternWild,                                 // _
			$._signedLiteral,                                   // литерал или число
			seq($.kVar, field('varName', $.identifier),         // var x / var x: T
				optional(seq(':', field('varType', $.type)))
			),
			$.isPatternDeconstr,                                // вложенный деконструктор
			$.matchPatternCollection,                           // [1, 2, var x]
			$.matchPatternTuple,                                // (var a, var b)
		),

		// В PascalABC.NET работает только версия с амперсандом (B&<integer>) в выражении
		// exprTpl:         $ => op.args(PREC.EXPR_POSTFIX, $._ref, $.kLt, delimited1($._expr, ',', 5),  $.kGt),
		// PascalABC.NET: индексатор поддерживает срезы a[1:5], a[::2], a[1:10:2]
		exprSubscript:   $ => op.args(PREC.EXPR_POSTFIX, $._ref, '[', $.subscriptArgs, ']'),
		exprCall:        $ => op.args(PREC.EXPR_POSTFIX, $._ref, '(',   optional($.exprArgs), ')'  ),

		// Pascal legacy string formatting for WriteLn(foo:4:3) etc.
		legacyFormat:    $ => repeat1(seq(':', $._expr)),

		exprArgs:        $ => delimited1(choice(
			// PascalABC.NET именованный аргумент  name := value
			$.namedArg,
			seq($._expr, optional($.legacyFormat))
		)),

		// PascalABC.NET: именованный аргумент при вызове
		namedArg:        $ => prec(1, seq(
			field('name', $.identifier),
			$.kAssign,
			field('value', $._expr)
		)),

		// Аргументы индексатора: обычные выражения, срезы, диапазоны или ^n (from-end)
		subscriptArgs:   $ => delimited1(choice($.sliceArg, $._expr)),
		sliceArg:        $ => seq(
			optional(field('start', $._expr)),
			':',
			optional(field('stop',  $._expr)),
			optional(seq(':', optional(field('step', $._expr))))
		),
		// PascalABC.NET: ^n — индекс с конца (C#-style Index from end)
		exprFromEnd:     $ => prec(PREC.EXPR_POSTFIX, seq('^', $._expr)),

		exprBinary:      $ => choice(
			op.infix(PREC.EXPR_TO,      $._expr, $.kTo,  $._expr), // PascalABC.NET: a to b (KeyValuePair)
			op.infix(PREC.EXPR_COMPARE, $._expr, $.kLt,  $._expr),
			op.infix(PREC.EXPR_COMPARE, $._expr, $.kEq,  $._expr),
			op.infix(PREC.EXPR_COMPARE, $._expr, $.kNeq, $._expr),
			op.infix(PREC.EXPR_COMPARE, $._expr, $.kGt,  $._expr),
			op.infix(PREC.EXPR_COMPARE, $._expr, $.kLte, $._expr),
			op.infix(PREC.EXPR_COMPARE, $._expr, $.kGte, $._expr),
			op.infix(PREC.EXPR_COMPARE, $._expr, $.kIn,  $._expr),
			// PascalABC.NET: x not in set
			op.infix(PREC.EXPR_COMPARE, $._expr, seq($.kNot, $.kIn), $._expr),

			op.infix(PREC.EXPR_ADD, $._expr, $.kAdd, $._expr),
			op.infix(PREC.EXPR_ADD, $._expr, $.kSub, $._expr),
			op.infix(PREC.EXPR_ADD, $._expr, $.kOr,  $._expr),
			op.infix(PREC.EXPR_ADD, $._expr, $.kXor, $._expr),

			op.infix(PREC.EXPR_MUL, $._expr, $.kMul, $._expr),
			op.infix(PREC.EXPR_MUL, $._expr, $.kFdiv,$._expr),
			op.infix(PREC.EXPR_MUL, $._expr, $.kDiv, $._expr),
			op.infix(PREC.EXPR_MUL, $._expr, $.kMod, $._expr),
			op.infix(PREC.EXPR_MUL, $._expr, $.kAnd, $._expr),
			op.infix(PREC.EXPR_MUL, $._expr, $.kShl, $._expr),
			op.infix(PREC.EXPR_MUL, $._expr, $.kShr, $._expr),

			op.infix(PREC.EXPR_UNARY, $._expr, $.kPower,         $._expr), // PascalABC.NET: **
			op.infix(PREC.EXPR_COMPARE, $._expr, $.kDoubleQuestion, $._expr), // PascalABC.NET: ??
		),

		exprUnary:       $ => choice(
			op.prefix(PREC.EXPR_UNARY,  $.kNot,  $._expr),
			op.prefix(PREC.EXPR_UNARY,  $.kAdd,  $._expr),
			op.prefix(PREC.EXPR_UNARY,  $.kSub,  $._expr),
			op.prefix(PREC.EXPR_UNARY,  $.kAt,   $._expr),
		),

		exprParens:      $ => prec.left(PREC.EXPR_POSTFIX, seq('(', $._addrExpr, ')')),
		// (^ref) только как инструкция-выражение (см. _exprAsStatement)
		exprParensFromEnd: $ => prec.left(PREC.EXPR_POSTFIX, seq('(', alias($.exprFromEndStmt, $.exprFromEnd), ')')),
		// Операнд только _ref, чтобы ^ не съедал `as`
		exprFromEndStmt: $ => seq('^', $._ref),

		// Set or array literal
		exprBrackets:       $ => seq(
			'[', delimited($._expr), ']'
		),

		// TYPES ---------------------------------------------------------------

		type:            $ => pp($, choice(
			$._typeArg,
			$.declEnum,
			$.declString,
			// Поддиапазонный тип: 1..10, 'a'..'z', one..three, false..true
			$.declSubrange,
		)),

		// Любой тип, допустимый в аргументах шаблонов (<T>), кортежах ((T1, T2))
		// и функциональных типах (T1 -> T2). Исключает declEnum, чтобы не было
		// конфликта скобок '(' ... ')' с tupleTypeRef.
		_typeArg:        $ => choice(
			$.typeref,
			$.tupleTypeRef,
			$._structuredType,
			$._procType,
		),

		_structuredType: $ => choice(
			$.declRecord,
			$.declArray,
			$.declSet,
			$.declFile,
			$.declSequence,
		),

		_procType:       $ => choice(
			$.typerefFunc,
			$.declProcRef,
		),

		// PascalABC.NET: sequence of T — ленивая последовательность элементов
		declSequence:    $ => seq($.kSequence, $.kOf, $.type),

		// PascalABC.NET: T1->T2 — функциональный тип (тип лямбды)
		// Правоассоциативен: integer->integer->boolean = integer->(integer->boolean)
		// prec.right(1) — выше typeref (0), чтобы ^integer->boolean читалось как ^(integer->boolean)
		typerefFunc:     $ => prec.right(1, seq(
			field('from', choice($._typeref, $.tupleTypeRef, $.typerefVoid)),
			$.kArrow,
			field('to', choice($._typeArg, $.typerefVoid))
		)),

		// PascalABC.NET: () как пустой тип (void/unit) в функциональных типах
		typerefVoid:     $ => seq('(', ')'),

		typeref:         $ => $._typeref,

		_typeref:        $ => choice(
			$._simpleOrTemplateTyperef,
			$.typerefPtr,
			// PascalABC.NET: T? — Nullable тип
			$.typerefNullable
		),

		typerefDot: $ => op.infix(PREC.TYPE_COMPLEX, $._simpleOrTemplateTyperef, $.kDot, $._identOrReserved),
		typerefTpl:      $ => op.args(PREC.TYPE_COMPLEX, $._simpleOrTemplateTyperef, seq(optional('&'), $.kLt), $.typerefArgs, $.kGt),
		typerefPtr:      $ => op.prefix(PREC.TYPE_COMPLEX, $.kHat, $.type),
		typerefArgs:     $ => delimited1($._typeArg),

		// PascalABC.NET: T? — постфиксный ? делает тип nullable
		// нужно выигрывать у typerefDot при T?.Member
		typerefNullable:   $ => prec(PREC.TYPE_NULLABLE, seq($._simpleOrTemplateTyperef, '?')),

		// ABCPascal.y: simple_or_template_type_reference
		// (без T? и ^T — для is, as, new, sizeof, typeof)
		_simpleOrTemplateTyperef: $ => choice(
			$.identifier,
			alias($.kString, $.identifier),
			$.typerefDot,
			$.typerefTpl,
		),

		// ABCPascal.y: simple_or_template_or_question_type_reference
		// для default отдельное
		_simpleOrTemplateOrQuestionTyperef: $ => choice(
			$._simpleOrTemplateTyperef,
			$.typerefNullable
		),

		// PascalABC.NET: кортежный тип возврата: (T1, T2)
		//   function DivMod(a,b: integer): (integer, integer)
		tupleTypeRef:      $ => prec(1, seq(
			'(', delimited1($._typeArg), ')'
		)),

		// GENERIC TYPE DECLARATION --------------------------------------------
		//
		// E.g. Foo<A: B, C: D<E>>.XYZ<T>
		//           ^     ^
		//     Note the optional constraints, which makes this different from a
		//     specialization
		//
		// We treat regular names as a special case of generic names. I.e. if
		// you see $._genericName somewhere, it doesn't mean that the name HAS
		// to be generic, it could just be a regular name like "TFoobar" or
		// "MyUnit.Foo".

		genericDot:      $ => op.infix(1,$._genericName, $.kDot, $._genericName),
		genericTpl:      $ => op.args(2,$._genericName, $.kLt, $.genericArgs, $.kGt),

		_genericName:    $ => choice(
			$.identifier, $.genericDot, $.genericTpl
		),

		genericArgs:     $ => delimited1($.genericArg, ';'),
		genericArg:      $ => seq(
			field('name', delimited1($.identifier)),
			field('type', optional(seq(':', $.typeref))),
			field('defaultValue', optional($.defaultValue))
		),

		// PascalABC.NET: where T: class, new(); where U: IComparable;
		whereClause:     $ => repeat1(seq(
			$.kWhere,
			field('param', delimited1($.identifier)),
			':',
			field('constraints', delimited1($.whereConstraint)),
			';'
		)),

		whereConstraint: $ => choice(
			$.kClass,       // T: class       — ссылочный тип
			$.kRecord,      // T: record      — значимый тип
			$.kConstructor, // T: constructor — тип с конструктором без параметров
			$.type,         // T: IComparable, T: TFoo
		),

		// LITERALS -----------------------------------------------------------

		_literal:        $ => choice(
			$.literalString,
			$.literalNumber,
			$.kNil, $.kTrue, $.kFalse,
			// PascalABC.NET
			$.literalFormatString,
			$.literalMultilineString,
		),
		// Литерал строки; #-коды могут чередоваться с ней (literal_list в ABCPascal.y)
		literalString:   $ => choice(
			/'([^']|'{2})*'/,
			seq($.literalChar, optional($._literalStringRest)),
			seq(/'([^']|'{2})*'/, $.literalChar, optional($._literalStringRest)),
		),
		// Скрытая рекурсия, чтобы не плодить кучу узлов в дереве literalString
		_literalStringRest: $ => choice(
			/'([^']|'{2})*'/,
			seq($.literalChar, optional($._literalStringRest)),
			seq(/'([^']|'{2})*'/, $.literalChar, optional($._literalStringRest)),
		),
		literalChar:     $ => seq('#', token.immediate(/[0-9][0-9_]*/)),
		literalNumber:   $ => choice(
			$._literalInt, 
			$._literalFloat,
			$.literalBigInt, // PascalABC.NET: 123bi
		),

		_decimalInt: $ => /[0-9][0-9_]*/,

		_literalInt:     $ => choice(
			$._decimalInt,
			/\$[a-fA-F0-9][a-fA-F0-9_]*/
		),
		_literalFloat:   $ => prec(10, /[0-9]*\.?[0-9]+(e[+-]?[0-9]+)?/),

		// PascalABC.NET: 123bi — BigInteger литерал
		literalBigInt:          $ => token(/[0-9]+[bB][iI]/),

		// PascalABC.NET: '''...\n...''' и $'''...\n...''' — многострочная строка
		// После открывающих ''' первый символ обязан быть [^'], чтобы не захватывать ''''
		literalMultilineString: $ => token(prec(1, /\$?'''[^']([^']|'[^']|''[^'])*'''/)),

		// PascalABC.NET: $'Hello {name}' — форматная строка
		// Интерполяция внутри {} — единый токен (полный разбор требует C-сканера)
		// '' внутри строки = экранированный апостроф
		literalFormatString:    $ => token(/\$'([^'\\\r\n]|\\.|\'{2})*'/),

		// Поддиапазонный тип (diapason): 1..10, 'a'..'z' (ABCPascal.y: simple_type)
		declSubrange:    $ => seq(
			field('from', $._subrangeExpr), '..',
			field('to', $._subrangeExpr)
		),
		// Константные выражения границ (ABCPascal.y: range_expr/range_term/range_factor)
		_subrangeExpr:   $ => choice(
			$._subrangeFactor,
			$.subrangeBinary,
		),
		subrangeBinary:  $ => choice(
			// const_addop: + - or xor
			op.infix(1, $._subrangeExpr, $.kAdd, $._subrangeExpr),
			op.infix(1, $._subrangeExpr, $.kSub, $._subrangeExpr),
			op.infix(1, $._subrangeExpr, $.kOr,  $._subrangeExpr),
			op.infix(1, $._subrangeExpr, $.kXor, $._subrangeExpr),
			// const_mulop: * / div mod shl shr and
			op.infix(2, $._subrangeExpr, $.kMul,  $._subrangeExpr),
			op.infix(2, $._subrangeExpr, $.kFdiv, $._subrangeExpr),
			op.infix(2, $._subrangeExpr, $.kDiv,  $._subrangeExpr),
			op.infix(2, $._subrangeExpr, $.kMod,  $._subrangeExpr),
			op.infix(2, $._subrangeExpr, $.kShl,  $._subrangeExpr),
			op.infix(2, $._subrangeExpr, $.kShr,  $._subrangeExpr),
			op.infix(2, $._subrangeExpr, $.kAnd,  $._subrangeExpr),
		),
		// prec(1) для приоритета над просто _typeref
		_subrangeFactor: $ => prec(PREC.TYPE_SUBRANGE, choice(
			$._literal,
			$._typeref, // расширено относительно ABCPascal.y (любой тип)
			$.subrangeUnary,
			$.subrangeCall
		)),
		subrangeUnary:   $ => op.prefix(3, choice($.kAdd, $.kSub), $._subrangeFactor), // -5..5
		// нужно для явного преобразования типа выражение: byte(1)
		subrangeCall:    $ => op.args(3, $._subrangeFactor, '(', delimited($._subrangeExpr), ')'), // f(1)..f(2)

		// DEFINITIONS --------------------------------------------------------

		_definitions:    $ => repeat1($._definition),
		_definition:     $ => choice(
			$.declTypes, $.declVars, $.declConsts, $.defProc,
			alias($.declProcFwd, $.declProc),
			alias($.declProcExternal, $.declProc),
			$.declLabels,
			// PascalABC.NET: function f(x) := expr; без ; после заголовка
			$.defProcShort,
			// Not actually valid syntax, but helps the parser recover:
			// prec(-1,$.blockTr)
		),

		defProc:         $ => seq(
			/*pp($,*/ field('header', $.declProc)/*)*/,
			pp(
			 	$,
				field('local', optional($._definitions)),
				field('body', tr($, 'block')),
				';'
			)
		),

		// PascalABC.NET: короткие процедуры, функции, конструкторы и операторы:
		//   function f(x: real) := exp(x) - 4;
		//   procedure p1 := try ... except ... end;
		// _declProc требует ';' в конце заголовка, поэтому для короткой формы
		// используем отдельный путь: заголовок без ';', сразу ':= expr ;'
		defProcShort: $ => choice(
			seq(
				optional($.rttiAttributes),
				shortProcFuncRule($, true),
			),
			// Конструктор / деструктор: тело — инструкция
			seq(
				optional($.rttiAttributes),
				optional($._procModifiers),
				choice($.kConstructor, $.kDestructor),
				optional(field('name', $.funcName)),
				field('args', optional($.declArgs)),
				optional(seq(':', field('type', $.type))),
				optional(seq(';', $._shortProcAttributes)),
				$.kAssign,
				field('shortBody', $._nonEmptyStatement)
			)
		),

		// ABCPascal.y: decl_sect_list_proc_func_only для ## и ###
		_shortProgramDecl:  $ => choice(
			alias(seq(
				alias($._declProcFuncNoMod, $.declProc),
				field('local', optional($._definitions)),
				field('body', tr($, 'block')),
				';'
			), $.defProc),
			alias(shortProcFuncRule($, false), $.defProcShort),
			alias(seq(
				$._declProcFuncNoMod,
				choice(seq($.kForward, ';'), $.procExternal)
			), $.declProc),
		),

		declProcFwd:      $ => seq(
			$._declProcFunc,
			$.kForward, ';'
		),

		declProcExternal: $ => seq(
			$._declProcFunc,
			$.procExternal
		),

		// DECLARATIONS -------------------------------------------------------

		_visibility:     $ => choice(
			$.kInternal, $.kPublic, $.kProtected, $.kPrivate
		),

		// Атрибуты класса/интерфейса без повторов в любом порядке
		...classAttributeRules(),

		// PascalABC.NET: static/class — модификатор статического члена класса.
		_classOrStatic: $ => choice($.kClass, $.kStatic),

		// PascalABC.NET: class|static и async — в произвольном порядке
		_procModifiers: $ => choice(
			$._classOrStatic,
			$.kAsync,
			seq($.kAsync, $._classOrStatic),
			seq($._classOrStatic, $.kAsync)
		),

		_declarations:   $ => repeat1(choice(
			$.declTypes, $.declVars, $.declConsts, $.declProc, $.declProp,
			alias($.declProcFwd, $.declProc),
			$.declLabels
		)),
		_classDeclarations: $ => repeat1(choice(
			$.declTypes, $.declConsts, $.declProc, $.declProp,
			alias($.declProcExternal, $.declProc),
			// PascalABC.NET: тело метода прямо внутри class/record
			$.defProc,
			$.defProcShort,
		)),

		defaultValue:    $ => seq($.kEq, $._initializer),

		// Declaration sections

		declUses: $ => seq(
			$.kUses,
			choice(
				// 1. Стандартный список модулей: uses Unit1, Unit2 in 'path\Unit2.pas';
				delimited1($.usesItem),
				// 2. Реэкспорт символов из одного модуля: uses GraphWPF export Font, Colors;
				seq(
					$.usesItem,
					$.kExport,
					field('exports', delimited1($.inlineExportItem))
				)
			),
			';'
		),

		usesItem: $ => seq(
			field('module', $.moduleName),
			optional(seq($.kIn, field('path', $.literalString)))
		),

		inlineExportItem: $ => seq(
			field('name', $.identifier),
			optional(seq($.kAs, field('alias', $.identifier)))
		),

		// PascalABC.NET: отдельная секция реэкспорта в interface / simpleUnit
		// (ABCPascal.y: unit_reexport_nonempty)
		declExport: $ => seq(
			$.kExport,
			delimited1($.exportItem),
			';'
		),

		exportItem: $ => seq(
			field('module', $.identifier),
			$.kDot,
			field('name', $.identifier),
			optional(seq($.kAs, field('alias', $.identifier)))
		),

		declTypes:       $ => prec.right(seq(
			$.kType,
			repeat1($.declType)
		)),

		declVars:        $ => prec.right(seq(
			choice($.kVar, $.kEvent),
			repeat1(choice(
				$.declVar,
				// PascalABC.NET: var (width,height) := (1024,768); в секции var
				$.declVarTuple,
			))
		)),

		// PascalABC.NET: кортежное объявление в секции var
		declVarTuple:    $ => seq(
			'(', field('name', delimited1($.identifier)), ')',
			$.kAssign,
			field('initValue', $._expr),
			';'
		),

		declConsts:      $ => prec.right(seq(
			choice($.kConst, $.kResourcestring),
			repeat1($.declConst),
		)),

		// Declarations

		declType:        $ => seq(
			optional($.rttiAttributes),
			field('name', $._genericName), $.kEq,
			field('type',
				choice(
					seq(optional($.kType), $.type),
					$.type,
					$.declClass,
					$.declIntf
				)
			),
			';'
		),

		declProc:        $ => $._declProc,

		declVar:         $ => choice(
			// Стандартное: name: Type [= value | := value];
			seq(
				field('name', delimited1($.identifier)),
				':',
				field('type', $.type),
				optional(choice(
					field('defaultValue', $.defaultValue),
					seq($.kAssign, field('initValue', choice($._expr, $.recInitializer, $.arrInitializer))),
				)),
				';'
			),
			// PascalABC.NET: var name := expr; (без типа, автовывод)
			seq(
				field('name', $.identifier),
				$.kAssign,
				field('initValue', $._expr),
				';'
			)
		),

		declConst:       $ => seq(
			field('name', $.identifier),
			optional(seq(':', field('type', $.type))),
			field('defaultValue', $.defaultValue),
			';'
		),

		declLabels:      $ => seq($.kLabel, delimited1($.declLabel), ';'),
		declLabel:       $ => field('name', $._labelName),

		// Type declarations

		declEnum:        $ => seq('(', delimited1($.declEnumValue), ')'),
		declEnumValue:   $ => seq(field('name', $.identifier), field('value', optional($.defaultValue))),
		declSet:         $ => seq($.kSet, $.kOf, $.type),
		declArray:       $ => seq(
			$.kArray,
			// PascalABC.NET: array [,] of T, array [,,] of T — многомерные динамические
			// Обычный статический: array [1..10] of T
			optional(seq('[', choice(
				delimited($._expr),
				repeat1(',')                           // [,] или [,,]
			), ']')),
			$.kOf, $.type
		),
		// Правая ассоциативность для жадности при захватывании kOf
		declFile:        $ => prec.right(seq($.kFile, optional(seq($.kOf, $.type)))),
		declString: $ => prec(1, seq(
			$.kString,
			'[', $._expr, ']'
		)),

		declProcRef:     $ => prec.right(1,seq(
			choice($.kProcedure, $.kFunction),
			field('args', optional($.declArgs)),
			optional(seq(
				':',
				field('type', $.type),
			))
		)),

		// record не поддерживает атрибуты, но может быть анонимным внутри класса
		declRecord:      $ => seq(
			$.kRecord,
			field('parent', optional(seq('(', delimited($.typeref), ')'))),
			optional($.whereClause),
			$._declClass
		),

		declClass:       $ => seq(
			// PascalABC.NET атрибуты класса
			optional($._classAttrs0),
			$.kClass,
			field('parent', optional(seq('(',delimited($.typeref),')'))),
			// PascalABC.NET: where T: constraint;
			optional($.whereClause),
			optional($._declClass)
		),

		declIntf:        $ => seq(
			// для совместимости с ABCPascal.y здесь разрешены артибуты классов
			optional($._classAttrs0),
			$.kInterface,
			field('parent', optional(seq('(',delimited($.typeref),')'))),
			optional($.whereClause),
			optional($._declClass)
		),

		// Stuff for class/record/interface declarations

		_declClassBody:  $ => choice(
			// Только поля (завершающая ';' перед end или visibility опциональна)
			seq(delimited1($.declField, ';'), optional(';')),
			// Поля + методы/свойства (';' после последнего поля обязательна)
			seq(delimited1($.declField, ';'), ';', $._classDeclarations),
			// Только методы/свойства (без полей)
			$._classDeclarations,
		),

		_declClass:      $ => seq(
			optional($._declClassBody),
			repeat($.declSection),
			$.kEnd
		),

		declSection:     $ => seq(
			$._visibility,
			optional($._declClassBody)
		),

		declField:       $ => choice(
			// Стандартное поле: name: Type [= value | := value];
			seq(
				optional($.rttiAttributes),
				// PascalABC.NET: class var / static — статическое поле
				optional($._classOrStatic),
				// PascalABC.NET: event — поле-событие (делегат)
				optional($.kEvent),
				field('name', delimited1($.identifier)),
				':',
				field('type', $.type),
				// Delphi: field: T = value  /  PascalABC.NET: field: T := value
				field('defaultValue', optional(choice(
					$.defaultValue,
					seq($.kAssign, field('initValue', choice($._expr, $.recInitializer, $.arrInitializer))),
				))),
			),
			// PascalABC.NET auto class: поле без типа, только инициализатор
			// albedo := v4(1, 0, 0, 0);
			seq(
				optional($.rttiAttributes),
				optional($._classOrStatic),
				field('name', $.identifier),
				$.kAssign,
				field('initValue', $._expr),
			),
		),

		declProp:        $ => seq(
			optional($.rttiAttributes),
			optional($._classOrStatic),
			// PascalABC.NET: auto property X: T — автосвойство без геттера/сеттера
			optional($.kAuto),
			$.kProperty,
			// ABCPascal.y: func_name — имя может быть квалифицированным:
			// property I1.X: byte read 2; (явная реализация интерфейса)
			field('name', $.funcName),
			field('args', optional($.declPropArgs)),
			':',
			field('type', $.type),
			// ABCPascal.y: optional_property_initialization — auto property X: T := value
			optional(seq($.kAssign, field('initValue', $._expr))),
			repeat(choice(
				// ABCPascal.y: read optional_read_expr — геттер-выражение
				// (wrappee.Count, 2, T(object(2)), a[i, j])
				seq($.kRead, field('getter', optional($._expr))),
				// ABCPascal.y: write unlabelled_stmt — сеттер-оператор
				seq($.kWrite, field('setter', optional(tr($, '_nonEmptyStatement'))))
			)),
			';',
			optional($._procAttributes),
			// PascalABC.NET default index property
			optional(seq($.kDefault, ';'))
		),

		declPropArgs:    $ => seq('[', delimited($.declArg, ';'), ']'),

		// Stuff for procedure / function / operator declarations

		// Заголовок только procedure / function
		_declProcFunc:   $ => seq(
				optional($.rttiAttributes),
				procFuncSignature($, choice($.kProcedure, $.kFunction), true),
				';',
    			optional($._procAttributes),
    			optional($.whereClause),
		),

		// Заголовок procedure / function для ## (без модификаторов)
		_declProcFuncNoMod: $ => seq(
			procFuncSignature($, choice($.kProcedure, $.kFunction), false),
			';',
			optional($._procAttributes),
			optional($.whereClause),
		),

		// Общий заголовок: procedure, function, constructor, destructor
		_declProc:       $ => choice(
				$._declProcFunc,
				// ABCPascal.y: optional_proc_name — имя конструктора/деструктора
				// необязательно: constructor(args); begin...end;
				seq(
					optional($.rttiAttributes),
					optional($._procModifiers),
					choice($.kConstructor, $.kDestructor),
					optional(field('name', $.funcName)),
					field('args', optional($.declArgs)),
					optional(seq(
						':',
						field('type', $.type),
					)),
					';',
					optional($._procAttributes),
					optional($.whereClause),
				),
		),

		operatorName:    $ => choice(
			$.kLt, $.kEq, $.kNeq, $.kGt, $.kLte, $.kGte,
			$.kAdd, $.kSub, $.kMul, $.kFdiv, $.kDiv, $.kMod,
			$.kAssign,
			// PascalABC.NET: составные операторы и степень
			$.kAssignAdd, $.kAssignSub, $.kAssignMul, $.kAssignDiv,
			$.kPower,
			// PascalABC.NET: implicit/explicit операторы преобразования типов
			$.kImplicit, $.kExplicit,
			$.kOr, $.kXor, $.kAnd, $.kShl, $.kShr, $.kNot,
			$.kIn,
		),

		// ABCPascal.y: func_name_with_template_args (для имени класса в заголовке метода)
		_funcClassNameItem: $ => choice(
			$.identifier,
			seq($.identifier, $.kLt, $.genericArgs, $.kGt)
		),

		// ABCPascal.y: func_class_name_ident_list
		_funcClassName: $ => choice(
			$._funcClassNameItem,
			seq($._funcClassName, $.kDot, $._funcClassNameItem)
		),

		_funcMethName: $ => choice(
			$._funcClassNameItem,
			$.operatorNameIdent,
			$.genericOperatorName
		),

		// ABCPascal.y: func_name — имя процедуры/функции/свойства/оператора:
		// простое (MyMethod), generic (Foo<T>), оператор (operator+) или
		// квалифицированное (TClass<T>.MyMethod, I1.X).
		funcName: $ => prec(1, choice(
			$._funcMethName,
			seq($._funcClassName, $.kDot, $._funcMethName)
		)),

		// PascalABC.NET: имя метода-оператора (ABCPascal.y: operator_name_ident):
		// class function operator+(a, b: Frac): Frac;
		operatorNameIdent: $ => seq(
			$.kOperator,
			$.operatorName
		),

		// PascalABC.NET: шаблонное имя оператора в объявлении метода
		// (ABCPascal.y: func_meth_name_ident -> operator_name_ident template_arguments)
		// function operator implicit<T>(f: System.Func<T>): System.Action;
		genericOperatorName: $ => seq(
			$.kOperator,
			$.operatorName,
			$.kLt,
			$.genericArgs,
			$.kGt,
		),

		declArgs:        $ => seq('(', delimited($.declArg, ';'), ')'),

		declArg:         $ => choice(
			seq(
				// PascalABC.NET: атрибут на параметре [NotNull] var x: T
				optional($.rttiAttributes),
				// PascalABC.NET: params — массив переменного числа аргументов
				choice($.kVar, $.kConst, $.kOut, $.kParams),
				field('name', delimited1($.identifier)),
				optional(seq(
					':', field('type', $.type),
					// PascalABC.NET: var depth: integer := 0
					field('defaultValue', optional(choice(
						$.defaultValue,
						seq($.kAssign, field('initValue', $._expr))
					)))
				))
			),
			seq(
				// PascalABC.NET: атрибут на параметре [NotNull] x: T
				optional($.rttiAttributes),
				field('name', delimited1($.identifier)), ':',
				field('type', $.type),
				// PascalABC.NET: значение по умолчанию через := (depth: integer := 0)
				field('defaultValue', optional(
					seq($.kAssign, field('initValue', $._expr))
				))
			),
		),

		// Attributes & declaration hints
		_procAttributes:  $ => seq(delimited1($._procAttribute, ';'), ';'),

		_shortProcAttributes: $ => delimited1($._procAttribute, ';'),

		_procAttribute:  $ => /*pp($,*/choice(
			seq(field('attribute', $.procAttribute))
		)/*)*/,

		procAttribute:   $ => choice(
            $.kVirtual, $.kAbstract, $.kOverride,
			$.kOverload, $.kReintroduce,
			$.kExtensionmethod
		),

		rttiAttributes:  $ => repeat1(seq(
			'[', optional(seq($.identifier, ':')), delimited($._ref), ']'
		)),

		// ABCPascal.y: external_block
		//   external;
		//   external 'lib.dll';
		//   external 'lib.dll' name 'Func';
		procExternal:    $ => seq(
			$.kExternal,
			optional(seq(
				$._externalDirectiveIdent,
				optional(seq($.kName, $._externalDirectiveIdent))
			)),
			';'
		),

		_externalDirectiveIdent: $ => choice(
			$.identifier,
			$.literalString
		),

		// INITIALIZERS --------------------------------------------------------

		_initializer:    $ => prec(2,seq(
			choice($._expr, $.recInitializer, $.arrInitializer)
		)),

		// Инициализатор записи: (Name: 'Иванов'; Age: 20;)
		// Имя поля обязательно (как в ABCPascal.y: const_field)
		recInitializer:      $ => seq(
			'(',
			delimited1($.recInitializerField, ';'),
			optional(';'),
			')'
		),

		recInitializerField: $ => seq(
			field('name', $.identifier),
			':',
			field('value', $._initializer)
		),

		// Инициализатор массива: (), (1), (1, 2), ((1, 2), (3, 4))
		// prec(-1), чтобы плоские (1) и (1, 2) уступали exprParens и exprTuple,
		// а срабатывали только пустые () или вложенные ((...), (...))
		arrInitializer:      $ => prec(-1, seq(
			'(',
			delimited($._initializer),
			')'
		)),

		// ABCPascal.y: identifier_keyword_operatorname (после '.' в выражениях: a.Default, a.Type)
		_identOrKeyword: $ => choice(
			$.identifier,
			$.operatorNameIdent,
			alias(keywordTokens($), $.identifier)
		),

		// ABCPascal.y: identifier_or_keyword (в именах модулей, типах System.Type и т.д.)
		_identOrReserved: $ => choice(
			$.identifier,
			alias(choice(keywordTokens($), $.kOperator), $.identifier)
		),

		// TERMINAL SYMBOLS ----------------------------------------------------

		kProgram:          $ => /program/i,
		kLibrary:          $ => /library/i,
		kUnit:             $ => /unit/i,
		kUses:             $ => /uses/i,
		kInterface:        $ => /interface/i,
		kImplementation:   $ => /implementation/i,
		kInitialization:   $ => /initialization/i,
		kFinalization:     $ => /finalization/i,
		kEndDot:           $ => '.',

		kBegin:            $ => /begin/i,
		kEnd:              $ => /end/i,

		kVar:              $ => /var/i,
		kConst:            $ => /const/i,
		kResourcestring:   $ => /resourcestring/i,
		kOut:              $ => /out/i,
		kType:             $ => /type/i,
		kLabel:            $ => /label/i,

		kProperty:         $ => /property/i,
		kRead:             $ => /read/i,
		kWrite:            $ => /write/i,
		kDefault:          $ => /default/i,
		kIndex:            $ => /index/i,

		kClass:            $ => /class/i,
		kRecord:           $ => /record/i,
		kArray:            $ => /array/i,
		kFile:             $ => /file/i,
		kString:           $ => /string/i,
		kSet:              $ => /set/i,
		kOf:               $ => /of/i,

		kDot:              $ => '.',
		kLt:               $ => '<',
		kEq:               $ => '=',
		kNeq:              $ => '<>',
		kGt:               $ => '>',
		kLte:              $ => '<=',
		kGte:              $ => '>=',
		kAdd:              $ => '+',
		kSub:              $ => '-',
		kMul:              $ => '*',
		kFdiv:             $ => '/',
		kAt:               $ => '@',
		kHat:              $ => '^',
		kAssign:           $ => ':=',
		kAssignAdd:        $ => '+=',
		kAssignSub:        $ => '-=',
		kAssignMul:        $ => '*=',
		kAssignDiv:        $ => '/=',
		kPower:            $ => '**', // PascalABC.NET: степень
		kDoubleQuestion:   $ => '??', // PascalABC.NET: null-coalescing
		kQuestionDot:      $ => '?.', // PascalABC.NET: null-safe точка
		kQuestionSquare:   $ => '?[', // PascalABC.NET: null-safe индексатор
		kVertBar:          $ => '|',  // PascalABC.NET: массив |1,2,3|
		kBackSlashParen:   $ => '\\(',// PascalABC.NET: распаковка кортежа в лямбде \(a, b)
		kOr:               $ => /or/i,
		kXor:              $ => /xor/i,
		kDiv:              $ => /div/i,
		kMod:              $ => /mod/i,
		kAnd:              $ => /and/i,
		kShl:              $ => /shl/i,
		kShr:              $ => /shr/i,
		kNot:              $ => /not/i,
		kIs:               $ => /is/i,
		kAs:               $ => /as/i,
		kIn:               $ => /in/i,

		kFor:              $ => /for/i,
		kTo:               $ => /to/i,
		kDownto:           $ => /downto/i,
		kIf:               $ => /if/i,
		kThen:             $ => /then/i,
		kElse:             $ => /else/i,
		kDo:               $ => /do/i,
		kWhile:            $ => /while/i,
		kRepeat:           $ => /repeat/i,
		kUntil:            $ => /until/i,
		kTry:              $ => /try/i,
		kExcept:           $ => /except/i,
		kFinally:          $ => /finally/i,
		kRaise:            $ => /raise/i,
		kOn:               $ => /on/i,
		kCase:             $ => /case/i,
		kWith:             $ => /with/i,
		kGoto:             $ => /goto/i,

		kFunction:         $ => /function/i,
		kProcedure:        $ => /procedure/i,
		kConstructor:      $ => /constructor/i,
		kDestructor:       $ => /destructor/i,
		kOperator:         $ => /operator/i,

		kInternal:        $ => /internal/i,
		kPublic:           $ => /public/i,
		kProtected:        $ => /protected/i,
		kPrivate:          $ => /private/i,

		kForward:          $ => /forward/i,

		kStatic:           $ => /static/i,
		kVirtual:          $ => /virtual/i,
		kAbstract:         $ => /abstract/i,
		kOverride:         $ => /override/i,
		kOverload:         $ => /overload/i,
		kReintroduce:      $ => /reintroduce/i,
		kInherited:        $ => /inherited/i,

		kExternal:         $ => /external/i,
		kName:             $ => /name/i,
		kExport:           $ => /export/i,

		kNil:              $ => /nil/i,
		kTrue:             $ => /true/i,
		kFalse:            $ => /false/i,

		// PascalABC.NET keywords
		kForeach:          $ => /foreach/i,
		kLoop:             $ => /loop/i,
		kYield:            $ => /yield/i,
		kMatch:            $ => /match/i,
		kWhen:             $ => /when/i,
		kWildcard:         $ => '_',  // PascalABC.NET: wildcard _ в match
		kAuto:             $ => /auto/i,
		kAsync:            $ => /async/i,
		kAwait:            $ => /await/i,
		kNew:              $ => /new/i,  // PascalABC.NET: new class(...)
		kExit:             $ => /exit/i, // PascalABC.NET: exit / exit(value)
		kArrow:            $ => choice('->', '→'),    // PascalABC.NET: -> или →
		kSizeof:           $ => /sizeof/i,  // PascalABC.NET: sizeof(T)
		kTypeof:           $ => /typeof/i,  // PascalABC.NET: typeof(T)
		kSequence:         $ => /sequence/i,
		kNamespace:        $ => /namespace/i,
		kLock:             $ => /lock/i,
		kStep:             $ => /step/i,
		kPartial:          $ => /partial/i,
		kSealed:           $ => /sealed/i,
		kParams:           $ => /params/i,
		kEvent:            $ => /event/i,
		kWhere:            $ => /where/i,
		kExtensionmethod:  $ => /extensionmethod/i,
		kExplicit:         $ => /explicit/i,
		kImplicit:         $ => /implicit/i,

		// PascalABC.NET: кириллические идентификаторы (ВерныхОтветов, Оценка, ...)
		// ABCPascal.lex: [&]?[!]?{ID} — префиксы & и ! ({$HiddenIdents}: !format)
		identifier:        $ => /[&]?[!]?[a-zA-Z_\u0400-\u04FF][0-9_a-zA-Z\u0400-\u04FF]*/,

	  	_space:            $ => /[\s\r\n\t]+/,
		pp:                $ => /\{\$[^}]*\}/,
		comment:           $ => token(choice(
			seq('//', /.*/),
			seq('{', /([^$}][^}]*)?/, '}'),
			/[(][*]([^*]*[*]+[^)*])*[^*]*[*]+[)]/
		)),
	}
});