// Feature flags

// Support fpc's "public name" declaration hint, e.g.
//     procedure foo; public name '_FOO';
const public_name = true;
// Support extended RTTI attributes, e.g.
//     [MyAttr(42)]
//     procedure Foo;
const rtti        = true;
// Support Delphi's anonymous procedures & functions.
const lambda      = true;
// Support fpc-specific features.
const fpc         = true;
// Support delphi-specific features.
const delphi      = true;
// Support FPC PasCocoa extensions (for objective c interopability)
const objc        = true;
// Support generic types.
const templates   = delphi || fpc;
// Try to support preprocessor better.
const use_pp      = true;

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


function enable_if(cond, ...args) {
	return cond ? args : [];
}

// Generate rules for trailing & non-trailing statements
function statements(trailing) {
	let rn            = x => trailing ? x + 'Tr' : x
	let lastStatement = $ => trailing ? optional(tr($,'_statement')) : $._statement;
	let lastStatement1= $ => trailing ? tr($,'_statement') : $._statement;
	let semicolon     = trailing ? [] : [';'];

	return Object.fromEntries([
		[rn('if'),          $ => seq(
			$.kIf, field('condition', $._expr), $.kThen,
			field('then', lastStatement($))
		)],

		[rn('nestedIf'),    $ => prec(1,$.if)],

		[rn('ifElse'),      $ => prec.right(1, seq(
			$.kIf, field('condition', $._expr), $.kThen,
			field('then', optional(choice(tr($,'_statement'), $.if))),
			$.kElse,
			field('else', lastStatement($))
		))],

		[rn('while'),       $ => seq(
			$.kWhile, field('condition', $._expr), $.kDo,
			field('body', lastStatement($))
		)],

		[rn('repeat'),      $ => prec(2,seq(
			$.kRepeat,
			field('body', optional(tr($,'statements'))),
			$.kUntil, field('condition', $._expr),
			...semicolon
		))],

		[rn('for'),         $ => seq(
			$.kFor,
			field('start', choice(
				$.assignment,
				// PascalABC.NET: for var i := 1 to 10 do
				// prec(1) — чтобы for var i выигрывал у varAssignDef как statement
				prec(1, seq($.kVar, field('varName', $.identifier), $.kAssign, field('varStart', $._expr))),
				// PascalABC.NET: for var i in 1..10 do / for i in arr do
				prec(1, seq(
					optional($.kVar),
					field('iterator', $.identifier),
					$.kIn,
					field('iterable', $._expr)
				))
			)),
			optional(seq(
				choice($.kTo, $.kDownto),
				field('end', $._expr),
				optional(seq($.kStep, field('step', $._expr)))
			)),
			$.kDo,
			field('body', lastStatement($))
		)],

		[rn('foreach'),     $ => seq(
			$.kForeach,
			field('iterator', choice(
				$._expr,
				// PascalABC.NET: foreach var x in arr do
				// PascalABC.NET: foreach var x: integer in arr do
				seq($.kVar, field('varName', $.identifier),
					optional(seq(':', field('varType', $.typeref)))
				),
				// PascalABC.NET: foreach var (a,b) in dict do — деструктуризация
				seq($.kVar, '(', field('varName', delimited1($.identifier)), ')'),
				// PascalABC.NET: foreach x: integer in arr do
				// (ABCPascal.y: identifier optional_type_specification;
				//  форма без типа парсится как _expr)
				seq(field('varName', $.identifier), ':', field('varType', $.typeref))
			)),
			$.kIn,
			field('iterable', $._expr),
			// PascalABC.NET: foreach var x in arr index i do
			optional(seq($.kIndex, field('index', $.identifier))),
			$.kDo,
			field('body', lastStatement($))
		)],

		// PascalABC.NET: loop N do stmt — повторить stmt ровно N раз
		[rn('loop'),        $ => seq(
			$.kLoop,
			field('count', $._expr), $.kDo,
			field('body', lastStatement($))
		)],

		// PascalABC.NET: lock obj do stmt — захват монитора (аналог C# lock)
		[rn('lock'),        $ => seq(
			$.kLock,
			field('expr', $._expr), $.kDo,
			field('body', lastStatement($))
		)],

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
			repeat($.matchArm),
			// PascalABC.NET: else без ':' тоже допустим
			optional(seq($.kElse, optional(':'), lastStatement($))),
			$.kEnd, ...semicolon
		)],

		[rn('exceptionHandler'), $ => seq(
			$.kOn,
			field('variable', optional(seq($.identifier, ':'))),
			field('exception', $.typeref), $.kDo,
			field('body', lastStatement($))
		)],

		[rn('exceptionElse'), $ => seq(
			$.kElse, repeat($._statement), lastStatement($)
		)],

		[rn('_exceptionHandlers'), $ => seq(
			repeat($.exceptionHandler),
			choice($.exceptionHandler, tr($,'exceptionHandler')),
			optional($.exceptionElse)
		)],

		[rn('try'),         $ => prec(2,seq(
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

		[rn('case'),        $ => prec(2,seq(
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

		[rn('asm'),         $ => seq(
			$.kAsm,
			optional($.asmBody),
			$.kEnd, ...semicolon
		)],

		[rn('with'),        $ => seq(
			$.kWith, delimited1(field('entity', $._expr)), $.kDo,
			field('body', lastStatement($))
		)],

		[rn('raise'),       $ => seq(
			$.kRaise,
			field('exception', $._expr),
			...semicolon
		)],

		[rn('statement'),   $ => choice(
			seq($._expr, ...semicolon),
		)],

		[rn('goto'),        $ => seq($.kGoto, $.identifier, ...semicolon)],

		[rn('_statement'),   $ => choice(
			...semicolon,
			seq($.assignment, ...semicolon),
			seq($.varDef, ...semicolon),
			alias($[rn('statement')], $.statement),
			alias($[rn('if')],        $.if),
			alias($[rn('ifElse')],    $.ifElse),
			alias($[rn('while')],     $.while),
			alias($[rn('repeat')],    $.repeat),
			alias($[rn('for')],       $.for),
			alias($[rn('foreach')],   $.foreach),
			alias($[rn('loop')],      $.loop),      // PascalABC.NET
			alias($[rn('lock')],      $.lock),      // PascalABC.NET
			alias($[rn('yield')],     $.yield),     // PascalABC.NET
			alias($[rn('match')],     $.match),     // PascalABC.NET
			alias($[rn('try')],       $.try),
			alias($[rn('case')],      $.case),
			alias($[rn('block')],     $.block),
			alias($[rn('with')],      $.with),
			alias($[rn('raise')],     $.raise),
			alias($[rn('goto')],      $.goto),
			alias($[rn('asm')],       $.asm),
		)],

	]);
}

module.exports = grammar({
	name: "pascalabcnet",

	extras: $ => [$._space, $.comment, $.pp],

	word: $ => $.identifier,

	externals: $ => [
		$.lambdaArrow,
	],

	conflicts: $ => [
		// The following conflict rules are only needed because "public" can be
		// a visibility or an attribute. *sigh*
		// TODO: We would probably avoid this by having separate decl* clauses
		// for use inside classes and at unit scope, since the "public"
		// attribute seems to only be valid for standalone routines.
		...enable_if(public_name,
			[$._declProc ], [ $._declOperator], [$.declConst], [$.declVar],
			[$.declType], [$.declProp]
		),
		// RTTI attributes clash with fpc declaration hints syntax since both
		// are surrounded by brackets.
		...enable_if(rtti,
			[ $.declProcFwd ], [ $.declVars], [ $.declConsts ], [ $.declTypes]
		),
		// `procedure (` could be a declaration of an anonymous procedure or
		// the call of a function named "procedure" (which doesn't actually
		// make sense, but for Treesitter it does), so we need another conflict
		// here.
		//...enable_if(lambda, [ $.lambda ]),
		// PascalABC.NET: (x, y) -> лямбда — после ) парсер смотрит на ->
		// чтобы отличить от exprCall (вызова функции) и exprParens
		// PascalABC.NET: [...] в match может быть паттерном коллекции или exprBrackets
		[$.matchPatternCollection, $.exprBrackets],
		// PascalABC.NET: лямбды — cover grammar конфликты
		[$.lambdaAbc, $.exprBinary],
		[$.lambdaAbc, $.exprRange],
		// (x,y)->: GLR должен держать lambdaAbc и exprTuple одновременно
		[$.lambdaAbc, $.exprTuple],
		[$.lambdaAbc, $.exprTuple, $.exprParens],
		[$.lambdaAbc, $.exprTuple, $.exprCall],
		[$.lambdaAbc, $.exprParens],
		[$.lambdaAbc, $.exprParens, $._initializer],
		// lambda body с lambdaArrow: identifier может быть _ref или начало lambdaAbc
		[$._ref, $.lambdaAbc],
		[$._ref, $.recInitializerField],
		// PascalABC.NET: кортежное присваивание
		// (a,b) := ... — tupleTarget vs exprTuple
		[$.tupleTarget, $.exprTuple],
		// var (a,b) := ... — varTupleTarget vs varAssignDef (оба начинаются с kVar)
		[$.varTupleTarget, $.varAssignDef],
		// Две ветки matchArm начинаются одинаково (identifier ':' ...)
		[$.matchArm],
		// Паттерн типа: identifier — конфликт с _ref
		[$._ref, $.matchPatternType],
		// Паттерн диапазона vs exprRange
		[$.matchPatternRange, $.exprRange],
		// PascalABC.NET: if внутри выражения vs if-statement
		[$.exprIfThen, $.ifElse],
		[$.exprIfThen, $.if],
		[$.exprIfThen, $.statementTr],
		[$.lambda, $.exprRange],
		[$.lambda, $.exprBinary],
		[$.exprRange, $.range],
		[$._genericName, $._typeref],
		[$.defProc, $._declClass],
		// auto перед class/record — kAuto может быть идентификатором или модификатором
		[$.declClass],
		[$.simpleUnit, $.blockTr],
		[$.bareProgram, $.blockTr],
		// exprNew: new T[n](...) — '(' может быть инициализатором или следующим exprCall
		[$.exprNew],
		[$.bareProgram, $._definitions],
		[$.tupleTypeRef, $.exprParens],
		[$.tupleTypeRef, $.exprTuple],
		[$.defProcShort, $._declProc],
		[$.defProcShort, $.defProc],
		// operator name(args): Type — Type может быть typeref или declEnum
		[$._typeref, $.declEnumValue],
		// implementation: begin может начинать _definitions или init statements
		[$.implementation, $._definitions],
		[$.implementation, $.blockTr],
		// lambdaAbc body: begin...end может быть block (from _statement) или blockTr
		[$.block, $.blockTr],
	],

	rules: {
		root:               $ => optional(choice(
			$.program,
			$.library,
			$.unit,
			$.simpleUnit,    // PascalABC.NET: unit без interface/implementation
			$.namespaceUnit, // PascalABC.NET: namespace MyLib;
			$.shortProgram,  // PascalABC.NET: ## ...
			$.bareProgram,   // PascalABC.NET: begin...end. без program
			prec(-1, $._definitions),   // For include files (lowest priority)
		)),

		// HIGH LEVEL ----------------------------------------------------------

		program:            $ => seq(
			$.kProgram, $.moduleName, ';',
			optional($._definitions),
			tr($,'block'),
			$.kEndDot
		),

		library:            $ => seq(
			$.kLibrary, $.moduleName, ';',
			optional($._definitions),
			choice(tr($,'block'), $.kEnd),
			$.kEndDot
		),

		unit:               $ => seq(
			$.kUnit, $.moduleName, ';',
			repeat(choice(
				$.interface,
				$.implementation,
				$.initialization,
				$.finalization,
			)),
			$.kEnd, $.kEndDot
		),

		// PascalABC.NET: namespace MyLib; — аналог unit, терминология C#/.NET
		namespaceUnit:      $ => seq(
			$.kNamespace, $.moduleName, ';',
			repeat(choice(
				$.interface,
				$.implementation,
				$.initialization,
				$.finalization,
			)),
			$.kEnd, $.kEndDot
		),

		// PascalABC.NET: упрощённый синтаксис модуля (официальная документация):
		//   unit Foo; <описания> end.
		//   unit Foo; <описания> begin <инициализация> end.
		// Два варианта завершения по аналогии с program/unit:
		//   blockTr содержит begin...end — после него kEndDot (как в program)
		//   без begin — явный kEnd + kEndDot (как в unit)
		simpleUnit:         $ => prec(1, seq(
			$.kUnit, $.moduleName, ';',
			optional($._definitions),
			choice(
				seq(tr($, 'block'), $.kEndDot),
				// С initialization/finalization секциями
				seq(
					optional($.initialization),
					optional($.finalization),
					$.kEnd, $.kEndDot
				),
			)
		)),

		// PascalABC.NET: ## или ### — короткая программа без begin/end/program
		// ## — обычная, ### — с автоподключением модуля SF (School Framework)
		// Может содержать uses перед statements
		shortProgram:       $ => seq(
			choice('##', '###'),
			optional($.declUses),
			optional(tr($, '_statements'))
		),

		// PascalABC.NET: программа без заголовка — официальный учебный стиль.
		// Документация прямо описывает этот формат как основной для начинающих:
		//
		//   begin
		//     var a := 5;
		//     writeln(a);
		//   end.
		//
		// Также допускаются глобальные объявления перед begin:
		//
		//   uses SomeUnit;
		//   var x: integer;
		//   procedure Foo; begin end;
		//   begin
		//     Foo;
		//   end.
		//
		// prec(1) чтобы выигрывать у _definitions когда встречается begin
		bareProgram:        $ => prec(1, seq(
			optional($._definitions),
			tr($, 'block'),
			$.kEndDot
		)),

		interface:       $ => seq($.kInterface, optional($._declarations)),
		implementation:  $ => seq(
			$.kImplementation,
			optional($._definitions),
			// Delphi/PascalABC.NET: begin...statements в конце implementation = блок инициализации
			// end. принадлежит unit, не блоку — поэтому begin без end
			optional(seq($.kBegin, optional(tr($, '_statements'))))
		),
		initialization:  $ => seq($.kInitialization, optional(tr($,'_statements'))),
		finalization:    $ => seq($.kFinalization, optional(tr($,'_statements'))),

		moduleName:      $ => delimited1($.identifier, $.kDot),

		// STATEMENTS ---------------------------------------------------------

		...statements(false),
		...statements(true),

		assignment:      $ => op.infix(1,
			choice(
				$._expr,
				$.varAssignDef,
				// PascalABC.NET: кортежное присваивание (a,b) := (b,a)
				$.tupleTarget,
				// PascalABC.NET: var (a,b) := ReadInteger2
				$.varTupleTarget,
			),
			choice(
				$.kAssign,
				...enable_if(fpc,
					$.kAssignAdd, $.kAssignSub, $.kAssignMul, $.kAssignDiv
				)
			),
			$._expr
		),
		// PascalABC.NET: (a, b, c) — левая часть кортежного присваивания
		// Структура идентична exprTuple чтобы GLR мог совмещать
		tupleTarget:     $ => seq(
			'(', $._expr, ',', delimited1($._expr), ')'
		),
		// PascalABC.NET: var (a, b) := ReadInteger2
		varTupleTarget:  $ => seq(
			$.kVar, '(', $.identifier, ',', delimited1($.identifier), ')'
		),
		varAssignDef:     $ => seq($.kVar, $.identifier,
			optional(seq(':', field('type', $.type)))
		),
		varDef:          $ => seq($.kVar, delimited1($.identifier), ':', field('type', $.type)),
		label:           $ => seq($.identifier, ':'),
		caseLabel:       $ => seq(delimited1(choice($._expr, $.range)), ':'),

		_statements:     $ => repeat1(choice($.varDef, $._statement,  $.label)),
		_statementsTr:   $ => seq(
			repeat(choice($._statement, $.label)),
			choice(tr($,'_statement'), $._statement)
		),

		statements:      $ => $._statements,
		statementsTr:    $ => $._statementsTr,

		asmBody: $ => repeat1(choice(
			///([a-zA-Z0-9_]+([eE][nN][dD])|[eE][nN][dD][a-zA-Z0-9_]+|([^eE]|[eE][^nN]|[eE][nN][^dD]))+/,
			$.identifier,       // Identifiers
			/[0-9a-fA-F]/,      // Numbers
			/[.,:;+\-*\[\]<>&%$]/, // Punctuation
			/\([^*]|\)/         // Parentheses that are not comments
		)),

		// EXPRESSIONS ---------------------------------------------------------

		_expr:           $ => choice(
			$._ref, $.exprBinary, $.exprUnary,
			// PascalABC.NET: C#-style тернарный оператор expr ? a : b
			$.exprTernary,
		),

		_ref:            $ => choice(
			...enable_if(templates && fpc,
				// TODO: Ideally, the kSpecialize should be part of exprTpl,
				// but for some reason this leads to a rule conflict, so for
				// now we just put it here.
				//
				// Also, we have to write the rule in this weird weird way,
				// because if we just do
				//
				//   seq(optional($.kSpecialize), $.identifier)
				//
				// then we can't have a standalone identifier named
				// "specialize". (Bug in tree-sitter?)
				prec.left(choice(
					seq($.kSpecialize, $.identifier),
					seq(alias($.kSpecialize, $.identifier)),
				))
			),
			$.identifier,
			// ABCPascal.y: non_reserved — new можно использовать как
			// имя (New(p) — вызов процедуры указателей, x := new)
			alias($.kNew, $.identifier),
			$._literal,  $.inherited, $.exprDot,
			$.exprBrackets, $.exprParens, $.exprSubscript, $.exprCall,
			alias($.exprDeref, $.exprUnary),
			alias($.exprAs, $.exprBinary),
			...enable_if(templates, $.exprTpl),
			...enable_if(lambda, $.lambda),
			// PascalABC.NET
			$.exprNullDot,
			$.exprNullSubscript,
			$.exprVertArray,
			$.exprTuple,
			$.exprNewAnon,
			$.exprAwait,
			$.exprDefault,
			$.exprSizeof,
			$.exprTypeof,
			$.exprIfThen,
			$.exprAmpersandCall,
			// PascalABC.NET: new T(args) / new T[n]
			$.exprNew,
			// PascalABC.NET: 1..10 как выражение
			$.exprRange,
			// PascalABC.NET: exit / exit(value)
			$.exprExit,
			// Delphi: record constant (Name: 'Иванов'; Age: 20)
			$.exprRecordConst,
			// PascalABC.NET: короткие лямбды x->expr, (x,y)->expr, ()->expr
			$.lambdaAbc,
		),

		// PascalABC.NET: new T(args) — создание объекта (аналог T.Create(args))
		// new T[n] / new T[n,m] — выделение массива
		// new T — создание без аргументов (скобки необязательны)
		exprNew:           $ => prec(6, seq(
			$.kNew,
			field('type', $._typeref),
			optional(choice(
				seq('(', field('args', optional($.exprArgs)), ')'),
				// PascalABC.NET: new T[n](1,2,3) и new T[n,m]((r1),(r2))
				seq(
					'[', field('dims', delimited1($._expr)), ']',
					field('initializer', optional(seq('(', $.exprArgs, ')')))
				),
			))
		)),

		// PascalABC.NET: 1..10 — диапазон как выражение (тип sequence of integer)
		// prec.left(0) — низкий приоритет, не мешает другим операторам
		exprRange:         $ => prec.left(0, seq(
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
		// prec.right(0) — самый низкий приоритет, правоассоциативен
		exprIfThen:        $ => prec.right(0, seq(
			$.kIf,   field('condition', $._expr),
			$.kThen, field('then', $._expr),
			$.kElse, field('else', $._expr)
		)),

		// C#-style тернарный оператор: expr ? trueExpr : falseExpr
		// Используется в ряде файлов PascalABC.NET для совместимости
		exprTernary:       $ => prec.right(0, seq(
			field('condition', $._expr),
			'?',
			field('then', $._expr),
			':',
			field('else', $._expr)
		)),

		// Delphi: record constant — (Name: 'Иванов'; Age: 20; Weight: 64)
		exprRecordConst: $ => seq(
			'(',
			$.recordConstField,
			repeat(seq(';', $.recordConstField)),
			optional(';'),
			')'
		),
		recordConstField: $ => seq(
			field('name', $.identifier), ':', field('value', $._expr)
		),

		// PascalABC.NET: ident&(T1, T2), ident&<T1, T2>, A.B&<T> — явное
		// инстанциирование generic как выражение (ABCPascal.y:
		// variable tkAmpersend template_type_params, const_variable аналогично)
		// Например: var x := Pair&(integer,string).Create(1,'a')
		exprAmpersandCall: $ => prec.left(5, seq(
			field('entity', $._ref), '&',
			choice(
				seq('(', field('typeArgs', delimited1($._typeref)), ')'),
				seq($.kLt, field('typeArgs', delimited1($._typeref)), $.kGt),
			)
		)),

		// PascalABC.NET: x -> expr  — лямбда с одним параметром без типа
		// prec.right(0) — правоассоциативна, тело жадно захватывает выражение
		// PascalABC.NET: sizeof(T) — размер типа в байтах
		exprSizeof:        $ => seq(
			$.kSizeof, '(',
			field('type', $.type),
			')'
		),

		// PascalABC.NET: typeof(T) — объект System.Type для типа T
		exprTypeof:        $ => seq(
			$.kTypeof, '(',
			field('type', $.type),
			')'
		),

		// PascalABC.NET: default(T) — значение по умолчанию для типа T
		// 0 для числовых, nil для указателей/классов, false для boolean
		exprDefault:       $ => seq(
			$.kDefault, '(',
			field('type', $.type),
			')'
		),

		// PascalABC.NET: анонимный тип  new class(Field1 := val1, Field2 := val2)
		// prec(6) как у exprNew: new class(...) побеждает _ref (new как имя)
		exprNewAnon:       $ => prec(6, seq(
			$.kNew, $.kClass, '(',
			delimited(seq(
				field('fieldName', $.identifier),
				$.kAssign,
				field('fieldValue', $._expr)
			)),
			')'
		)),

		// PascalABC.NET: await expr — ожидание асинхронного результата
		exprAwait:         $ => prec.right(6, seq(
			$.kAwait,
			field('expr', $._expr)
		)),

		// PascalABC.NET: кортеж (a, b, c) — минимум два элемента
		// prec(1) выше exprParens чтобы (a, b) читалось как кортеж, а не скобки
		exprTuple:         $ => prec(1, seq(
			'(',
			$._expr, ',', delimited1($._expr),
			')'
		)),

		// PascalABC.NET: массив |1, 2, 3|
		// delimited1 вместо delimited — пустой || не поддерживается,
		// это устраняет конфликт kVertBar kVertBar при парсинге
		exprVertArray:     $ => prec.left(seq($.kVertBar, delimited1($._expr), $.kVertBar)),

		// ── MATCH ──────────────────────────────────────────────────────────────

		// Одна ветка match: pattern: stmt
		// Тело — _statement (не lastStatement, т.к. мы в rules а не в statements())
		// Ветка match: два варианта структуры
		// 1. Паттерн типа:  var : TypeName [when guard] : body  — два ':'
		// 2. Обычный паттерн: pattern [when guard] : body       — одно ':'
		// Паттерн типа выделен отдельно чтобы парсер не путал два ':' с одним
		matchArm:          $ => choice(
			seq(
				field('typePattern', $.matchPatternType),
				':',
				field('body', $._statement)
			),
			seq(
				field('pattern', $.matchPattern),
				':',
				field('body', $._statement)
			),
		),

		// Паттерн = один или несколько вариантов через запятую
		matchPattern:      $ => delimited1($.matchPatternItem),

		matchPatternItem:  $ => seq(
			choice(
				$.matchPatternWild,        // _
				$.matchPatternCollection,  // [1, 2]
				$.matchPatternDeconstr,    // TypeName(fields)
				// PascalABC.NET: кортежный паттерн (a, b)
				$.matchPatternTuple,
				// PascalABC.NET: диапазон 1..10
				prec(2, $.matchPatternRange),
				$._expr,                   // константа или переменная захвата
			),
			optional(seq($.kWhen, field('guard', $._expr)))
		),

		// _ — wildcard
		matchPatternWild:       $ => alias($.kWildcard, '_'),

		// (a, b) — кортежный паттерн в match
		matchPatternTuple:  $ => seq(
			'(', $.matchPatternItem, ',', delimited1($.matchPatternItem), ')'
		),

		// [1, 2, 3] — паттерн коллекции
		matchPatternCollection: $ => seq(
			'[', delimited($._expr), ']'
		),

		// PascalABC.NET: паттерн диапазона в match — 1..10
		matchPatternRange:      $ => seq(
			field('from', $._expr), '..', field('to', $._expr)
		),

		// PascalABC.NET: паттерн типа в match — var: TypeName: body
		// Содержит переменную, имя типа и опциональный when-guard.
		// Размещён в отдельной ветке matchArm (не в matchPatternItem)
		// потому что имеет два ':' — первое внутри паттерна, второе — тела.
		matchPatternType:       $ => seq(
			field('variable', $.identifier),
			':',
			field('typeCheck', $.typeref),
			optional(seq($.kWhen, field('guard', $._expr)))
		),

		// TypeName(a, b) — деструктор; prec(1) чтобы выигрывал у exprCall
		// Поля могут быть: var x / var x: T / x: T (ABCPascal.y:
		// pattern_out_param_optional_var), wildcard _, литерал, выражение
		matchPatternDeconstr:   $ => prec(1, seq(
			field('type', $.identifier),
			'(',
			optional(seq(
				$._matchPatternParam,
				repeat(prec(2, seq(',', $._matchPatternParam)))
			)),
			')'
		)),

		// Параметр деструктора (без обёртки-узла, как в ABCPascal.y)
		_matchPatternParam: $ => choice(
			$.matchPatternWild,
			// var x / var x: T — привязка
			seq($.kVar, field('varName', $.identifier),
				optional(seq(':', field('varType', $.typeref)))),
			// x: T — привязка с типом без var
			seq(field('varName', $.identifier), ':', field('varType', $.typeref)),
			$._expr
		),

		// PascalABC.NET: null-safe доступ к полю  a?.b
		// Тот же приоритет что и exprDot (5)
		exprNullDot:       $ => op.infix(5, $._ref, $.kQuestionDot, $._ref),

		// PascalABC.NET: null-safe индексатор  a?[i]
		// Аналог exprSubscript, но открывающий токен — kQuestionSquare ('?[')
		exprNullSubscript: $ => prec.left(5, seq(
			field('entity', $._ref),
			$.kQuestionSquare,
			field('args', $.exprArgs),
			']'
		)),

		// PascalABC.NET: короткие стрелочные лямбды
		//   x -> expr          — один параметр без скобок
		//   (x, y) -> expr     — несколько параметров
		//   () -> expr         — без параметров
		//   (x) -> expr        — один параметр в скобках
		//
		// Cover grammar: скобочные варианты ИДЕНТИЧНЫ по структуре
		// exprParens ('(' _expr ')') и exprTuple ('(' _expr ',' delimited1 ')').
		// GLR может совмещать правила только если начальные токены одинаковы.
		lambdaAbc:       $ => prec.right(0, seq(
			field('args', choice(
				// x -> expr
				$.identifier,
				// () -> expr
				seq('(', ')'),
				// (x) -> expr — зеркалит exprParens
				seq('(', $._expr, ')'),
				// (x, y, ...) -> expr — зеркалит exprTuple
				seq('(', $._expr, ',', delimited1($._expr), ')')
			)),
			$.lambdaArrow,
			// PascalABC.NET: тело может быть expr, block (begin...end),
			// или statement (case...end, if...then, for...do и т.д.)
			// ИЗВЕСТНАЯ ДЫРА: statement-тело потребляет ';' (см. README);
			// fix требует разрешения конфликтов statementTr x expr-продолжений
			field('body', choice($._expr, tr($, 'block'), $._statement))
		)),

		lambda:          $ => prec(3, seq(
    		choice($.kProcedure, $.kFunction),
    		// PascalABC.NET: procedure(x,y,mb) -> ... — args без типов
    		field('args', optional(choice($.declArgs, $.lambdaDeclArgs))),
    		optional(seq(':', field('type', $.typeref))),
    		field('local', optional($._definitions)),
   		 field('body', choice(
      		  seq($.lambdaArrow, prec(2, $._expr)),
      		  // PascalABC.NET: procedure(x,y,mb) -> begin...end
      		  seq($.lambdaArrow, tr($, 'block')),
       		 tr($, 'block'),
       		 tr($, 'asm')
    		)),
		)),
		inherited:       $ => prec.right(seq($.kInherited, optional($.identifier))),

		exprDot:         $ => op.infix(5, $._ref, $.kDot, $._ref),
		exprDeref:       $ => op.postfix(4, $._expr, $.kHat),

		exprAs:          $ => op.infix(3, $._expr, $.kAs,  $._expr),

		// Unfortunately, we can't use $.exprArgs for $.exprTpl because the
		// parser cannot handle it.
		//
		// There are two conflicting rules:
		//
		//   0. Binary comparison: a < b
		//   1. Template use:      a < b >
		//                         ^^^^^
		//                         prefix
		//
		// In order for this to work, the prefix must produce the same nodes in
		// both cases. This is not the case when we introduce a wrapper node.
		//
		// Example:
		//
		//   exprBinary
		//     identifier
		//     <
		//     identifier
		//
		//   vs.
		//
		//   exprTpl
		//     exprArgs <-- extra node
		//       identifier
		//       <
		//       identifier
		//       >
		//
		// Basically the way this works is that there is a tentative node like
		// "exprTplOrBinary", which looks like this:
		//
		//   exprTplOrBinary
		//     identifier
		//     <
		//     identifier
		//
		// At this point we don't yet know what we are dealing with.  The next
		// token will determine whether we are dealing with a comparison or a
		// template. Then the existing node is simply "renamed". Because of
		// this, we can't have an extra node in only one of the branches.
		//
		// PascalABC.NET: B&<integer> — явное инстанцирование generic в выражении
		// (ABCPascal.y: variable tkAmpersend template_type_params) — см. exprAmpersandCall
		exprTpl:         $ => op.args(5, $._ref, $.kLt, delimited1($._expr, ',', 5),  $.kGt),
		// PascalABC.NET: индексатор поддерживает срезы a[1:5], a[::2], a[1:10:2]
		exprSubscript:   $ => op.args(5, $._ref, '[', $.subscriptArgs, ']'),
		exprCall:        $ => op.args(5, $._ref, '(',   optional($.exprArgs), ')'  ),

		// Pascal legacy string formatting for WriteLn(foo:4:3) etc.
		legacyFormat:    $ => repeat1(seq(':', $._expr)),

		exprArgs:        $ => delimited1(choice(
			// PascalABC.NET 3.9+: именованный аргумент  name := value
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
		subscriptArgs:   $ => delimited1(choice($.sliceArg, $.range, $.exprFromEnd, $._expr)),
		_sliceExpr:      $ => choice($.exprFromEnd, $._expr),
		sliceArg:        $ => seq(
			optional(field('start', $._sliceExpr)),
			':',
			optional(field('stop',  $._sliceExpr)),
			optional(seq(':', optional(field('step', $._sliceExpr))))
		),
		// PascalABC.NET: ^n — индекс с конца (C#-style Index from end)
		exprFromEnd:     $ => prec(5, seq('^', $._expr)),

		exprBinary:      $ => choice(
			op.infix(1, $._expr, $.kLt,  $._expr),
			op.infix(1, $._ref,  $.kLt,  $._expr),
			op.infix(1, $._expr, $.kEq,  $._expr),
			op.infix(1, $._expr, $.kNeq, $._expr),
			op.infix(1, $._expr, $.kGt,  $._expr),
			op.infix(1, $._expr, $.kLte, $._expr),
			op.infix(1, $._expr, $.kGte, $._expr),
			op.infix(1, $._expr, $.kIn,  $._expr),
			op.infix(1, $._expr, $.kIs,  $._expr),
			// PascalABC.NET: x not in set
			op.infix(1, $._expr, seq($.kNot, $.kIn), $._expr),

			op.infix(2, $._expr, $.kAdd, $._expr),
			op.infix(2, $._expr, $.kSub, $._expr),
			op.infix(2, $._expr, $.kOr,  $._expr),
			op.infix(2, $._expr, $.kXor, $._expr),

			op.infix(3, $._expr, $.kMul, $._expr),
			op.infix(3, $._expr, $.kFdiv,$._expr),
			op.infix(3, $._expr, $.kDiv, $._expr),
			op.infix(3, $._expr, $.kMod, $._expr),
			op.infix(3, $._expr, $.kAnd, $._expr),
			op.infix(3, $._expr, $.kShl, $._expr),
			op.infix(3, $._expr, $.kShr, $._expr),

			op.infix(4, $._expr, $.kPower,         $._expr), // PascalABC.NET: **
			op.infix(1, $._expr, $.kDoubleQuestion, $._expr), // PascalABC.NET: ??
		),

		exprUnary:       $ => choice(
			op.prefix(4,  $.kNot,  $._expr),
			op.prefix(4,  $.kAdd,  $._expr),
			op.prefix(4,  $.kSub,  $._expr),
			op.prefix(4,  $.kAt,   $._expr),
		),

		exprParens:      $ => prec.left(5,seq('(', $._expr, ')')),

		// Set or array literal
		exprBrackets:       $ => seq(
			'[', delimited(choice($._expr, $.range)), ']'
		),

		// TYPES ---------------------------------------------------------------

		type:            $ => pp($,choice(
			$.typeref,
			$.declMetaClass,
			$.declEnum,
			$.declSet,
			$.declArray,
			$.declFile,
			$.declString,
			$.declProcRef,
			// PascalABC.NET
			$.declSequence,
			$.typerefFunc,
			// Поддиапазонный тип: 1..10, 'a'..'z', one..three, false..true
			// (ABCPascal.y: simple_type: range_expr tkDotDot range_expr — diapason)
			$.declSubrange,
		)),

		// PascalABC.NET: sequence of T — ленивая последовательность элементов
		declSequence:    $ => seq($.kSequence, $.kOf, $.type),

		// PascalABC.NET: T1->T2 — функциональный тип (тип лямбды)
		// Правоассоциативен: integer->integer->boolean = integer->(integer->boolean)
		typerefFunc:     $ => prec.right(0, seq(
			field('from', choice($._typeref, $.typerefVoid)), $.kArrow, field('to', choice($.type, $.typerefVoid))
		)),

		// PascalABC.NET: () как пустой тип (void/unit) в функциональных типах
		typerefVoid:     $ => seq('(', ')'),

		typeref:         $ => seq(
			...enable_if(fpc, field('_dummy', optional($.kSpecialize))),
			$._typeref,
			...enable_if(delphi, optional(seq($.kDeprecated, $._expr))),
		),

		_typeref:        $ => choice(
			$.identifier, $.typerefDot,
			...enable_if(templates, $.typerefTpl),
			$.typerefPtr,
			// PascalABC.NET: T? — Nullable тип
			$.typerefNullable,
			// PascalABC.NET: List& — generic-тип с параметрами через &
			$.typerefAmpersand,
		),

		typerefDot:      $ => op.infix(1,$._typeref, $.kDot, $._typeref),
		typerefTpl:      $ => op.args(1, $._typeref, $.kLt, $.typerefArgs, $.kGt),
		typerefPtr:      $ => op.prefix(1,$.kHat, $._typeref),
		typerefArgs:     $ => delimited1($._typeref),

		// PascalABC.NET: T? — постфиксный ? делает тип nullable
		// prec(2) чтобы выигрывать у typerefDot при T?.Member
		typerefNullable:   $ => prec(2, seq($._typeref, '?')),

		// PascalABC.NET: List& или List&(integer, string)
		// & после имени означает generic-арность; опциональные аргументы в скобках
		typerefAmpersand:  $ => prec.left(2, seq(
			$.identifier, '&',
			optional(seq('(', delimited1($._typeref), ')'))
		)),

		// PascalABC.NET: кортежный тип возврата: (T1, T2)
		//   function DivMod(a,b: integer): (integer, integer)
		tupleTypeRef:      $ => prec(1, seq(
			'(', delimited1($.typeref), ')'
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
			$.identifier, $.genericDot, ...enable_if(templates, $.genericTpl)
		),

		// PascalABC.NET: имя метода расширения типа  integer.IsEven  или  TList<T>.Add
		extensionMethodName: $ => seq($._typeref, $.kDot, $.identifier),
		genericArgs:     $ => delimited1($.genericArg, ';'),
		genericArg:      $ => seq(
			field('name', delimited1($.identifier)),
			field('type', optional(seq(':', $.typeref))),
			field('defaultValue', optional($.defaultValue))
		),

		// PascalABC.NET: where T: class, new()  /  where T: IComparable
		// Несколько секций where разделяются запятой или пишутся подряд
		whereClause:     $ => repeat1(seq(
			$.kWhere,
			field('param', $.identifier),
			':',
			field('constraints', delimited1($.whereConstraint))
		)),

		whereConstraint: $ => choice(
			$.kClass,       // T: class       — ссылочный тип
			$.kRecord,      // T: record      — значимый тип
			$.kConstructor, // T: constructor — тип с конструктором без параметров
			$.typeref,      // T: IComparable, T: TFoo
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
		literalString:   $ => repeat1($._literalString),
		_literalString:  $ => choice(/'([^']|'{2})*'/, $.literalChar),
		literalChar:     $ => seq('#', $._literalInt),
		literalNumber:   $ => choice(
			$._literalInt, $._literalFloat,
			$.literalBigInt, // PascalABC.NET: 123bi
		),
		_literalInt:     $ => choice(
			token.immediate(/[-+]?[0-9][0-9_]*/),
			token.immediate(/\$[a-fA-F0-9][a-fA-F0-9_]*/)
		),
		_literalFloat:   $ => prec(10, /[-+]?[0-9]*\.?[0-9]+(e[+-]?[0-9]+)?/),

		// PascalABC.NET: 123bi — BigInteger литерал
		literalBigInt:          $ => token(/[0-9]+[bB][iI]/),

		// PascalABC.NET: $'Hello {name}' — форматная строка
		// Интерполяция внутри {} — единый токен (полный разбор требует C-сканера)
		// '' внутри строки = экранированный апостроф
		literalFormatString:    $ => token(/\$'([^'\\]|\\.|\'{2})*'/),

		// PascalABC.NET: '''...\n...''' — многострочная строка
		// [\s\S] вместо . потому что tree-sitter не поддерживает флаг s (dotall)
		literalMultilineString: $ => token(/'''[\s\S]*?'''/),

		range:           $ => seq(
			$._expr, '..', $._expr
		),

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
		_subrangeFactor: $ => choice(
			$._literal,
			$._typeref, // расширено относительно ABCPascal.y (любой тип)
			$.subrangeUnary,
			$.subrangeCall, // допускается так же, как в ABCPascal.y, хотя по сути не требуется
		),
		subrangeUnary:   $ => op.prefix(3, choice($.kAdd, $.kSub), $._subrangeFactor), // -5..5
		subrangeCall:    $ => op.args(3, $._subrangeFactor, '(', delimited($._subrangeExpr), ')'), // f(1)..f(2)

		// DEFINITIONS --------------------------------------------------------

		_definitions:    $ => repeat1($._definition),
		_definition:     $ => choice(
			$.declTypes, $.declVars, $.declConsts, $.defProc,
			alias($.declProcFwd, $.declProc),
			$.declLabels, $.declUses, $.declExports,
			// PascalABC.NET: function f(x) := expr; без ; после заголовка
			$.defProcShort,
			// Not actually valid syntax, but helps the parser recover:
			prec(-1,$.blockTr)
		),

		defProc:         $ => seq(
			/*pp($,*/ field('header', $.declProc)/*)*/,
			pp(
			 	$,
				field('local', optional($._definitions)),
				field('body', choice(
					tr($, 'block'),
					tr($, 'asm'),
					// PascalABC.NET: function f(x) := expr — короткая форма
					seq($.kAssign, field('shortBody', $._expr), ';')
				)),
				';'
			)
		),

		// PascalABC.NET: короткая функция без ; после заголовка:
		//   function f(x: real) := exp(x) - 4;
		// _declProc требует ';' в конце заголовка, поэтому для короткой формы
		// используем отдельный путь: заголовок без ';', сразу ':= expr ;'
		defProcShort:    $ => seq(
			...enable_if(fpc, optional($.kGeneric)),
			optional($._procModifiers),
			choice(
				// ABCPascal.y: proc_name обязателен для procedure/function,
				// имя может быть оператором: function operator+(a,b: T) := ...
				seq(
					choice($.kProcedure, $.kFunction),
					field('name', prec(1, choice(
						$._genericName,
						seq($._typeref, $.kDot, $.identifier),
						$.operatorNameIdent
					))),
				),

				// ABCPascal.y: optional_proc_name — имя конструктора/деструктора
				// необязательно: constructor(args) := stmt;
				seq(
					choice($.kConstructor, $.kDestructor),
					optional(field('name', prec(1, choice(
						$._genericName,
						seq($._typeref, $.kDot, $.identifier)
					)))),
				),

				// PascalABC.NET: operator +(a, b: Vec3) := ...
				seq(
					$.kOperator,
					field('name', $._operatorName),
				),
			),
			field('args', optional($.declArgs)),
			optional(seq(':', field('type', choice($.type, $.tupleTypeRef)))),
			optional($.whereClause),
			$.kAssign,
			// ABCPascal.y: короткая procedure принимает unlabelled_stmt (в т.ч. присваивание)
			field('shortBody', choice($._expr, $.assignment)),
			';'
		),

		declProcFwd:     $ => seq(
			$._declProc,
			choice(seq($.kForward, ';'), $.procExternal),
			repeat($._procAttribute)
		),

		// DECLARATIONS -------------------------------------------------------

		_visibility:     $ => choice(
			$.kInternal, $.kPublic, $.kProtected, $.kPrivate
		),

		// PascalABC.NET атрибуты классов
		_classAttribute: $ => choice(
			$.kSealed,
			$.kPartial,
			$.kAbstract,
			$.kAuto,
			$.kStatic
		),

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
			$.declUses, $.declLabels, $.declExports
		)),
		_classDeclarations: $ => repeat1(choice(
			$.declTypes, $.declVars, $.declConsts, $.declProc, $.declProp,
			// PascalABC.NET: тело метода прямо внутри class/record
			$.defProc,
			$.defProcShort,
		)),

		defaultValue:    $ => seq($.kEq, $._initializer),

		// Declaration sections

		// FPC/Delphi: uses Unit1, Unit2 in '..\path\Unit2.pas';
		declUses:        $ => seq($.kUses, delimited($.usesItem), ';'),
		usesItem:        $ => seq($.moduleName, optional(seq($.kIn, $.literalString))),
		declExports:     $ => seq($.kExports, delimited($.declExport), ';'),

		declTypes:       $ => seq(
			$.kType,
			repeat($.declType)
		),

		declVars:        $ => seq(
			optional($.kClass),
			choice($.kVar, $.kThreadvar),
			repeat(choice(
				$.declVar,
				// PascalABC.NET: var (width,height) := (1024,768); в секции var
				$.declVarTuple,
			))
		),

		// PascalABC.NET: кортежное объявление в секции var
		declVarTuple:    $ => seq(
			'(', field('name', delimited1($.identifier)), ')',
			$.kAssign,
			field('initValue', $._expr),
			';'
		),

		declConsts:      $ => seq(
			optional($.kClass),
			choice($.kConst, $.kResourcestring),
			repeat($.declConst),
		),

		// Declarations

		declType:        $ => seq(
			...enable_if(rtti, optional($.rttiAttributes)),
			...enable_if(fpc, optional($.kGeneric)),
			field('name', $._genericName), $.kEq,
			field('type',
				choice(
					seq(optional($.kType), $.type),
					choice($.type),
					$.declClass,
					$.declIntf,
					$.declHelper,
				)
			),
			';',
			repeat($._procAttribute)
		),

		declProc:        $ => seq(
			...enable_if(rtti, optional($.rttiAttributes)),
			choice($._declProc, $._declOperator),
		),

		declVar:         $ => choice(
			// Стандартное: name: Type [:= value];
			seq(
				...enable_if(rtti, optional($.rttiAttributes)),
				field('name', delimited1($.identifier)),
				':',
				field('type', $.type),
				optional(choice(
					seq($.kAbsolute, $._ref),
					field('defaultValue', $.defaultValue),
					// PascalABC.NET: var f: real->real := x -> expr
					seq($.kAssign, field('initValue', $._expr)),
				)),
				';',
				repeat(choice($._procAttribute, $.procExternal))
			),
			// PascalABC.NET: var name := expr; (без типа, автовывод)
			seq(
				...enable_if(rtti, optional($.rttiAttributes)),
				field('name', $.identifier),
				$.kAssign,
				field('initValue', $._expr),
				';'
			),
		),

		declConst:       $ => seq(
			...enable_if(rtti, optional($.rttiAttributes)),
			field('name', $.identifier),
			optional(seq(':', field('type', $.type))),
			field('defaultValue', $.defaultValue),
			';',
			repeat($._procAttribute)
		),

		declLabels:      $ => seq($.kLabel, delimited1($.declLabel), ';'),
		declLabel:       $ => field('name', $.identifier),

		declExport:      $ => seq($._genericName, repeat(seq(choice($.kName, $.kIndex), $._expr))),

		// Type declarations

		declEnum:        $ => seq('(', delimited1($.declEnumValue), ')'),
		declEnumValue:   $ => seq(field('name', $.identifier), field('value', optional($.defaultValue))),
		declSet:         $ => seq($.kSet, $.kOf, $.type),
		declArray:       $ => seq(
			optional($.kPacked),
			$.kArray,
			// PascalABC.NET: array [,] of T, array [,,] of T — многомерные динамические
			// Обычный статический: array [1..10] of T
			optional(seq('[', choice(
				delimited(choice($.range, $._expr)),  // [1..10] или [expr]
				repeat1(',')                           // [,] или [,,]
			), ']')),
			$.kOf, $.type
		),
		declFile:        $ => seq($.kFile, optional(seq($.kOf, $.type))),
		declString:      $ => prec.left(seq(
			$.kString,
			optional(seq('[', choice($._expr), ']'))
		)),

		declProcRef:     $ => prec.right(1,seq(
			optional(seq($.kReference, $.kTo)),
			choice($.kProcedure, $.kFunction),
			field('args', optional($.declArgs)),
			optional(seq(
				':',
				field('type', $.typeref),
			)),
			optional(seq($.kOf, $.kObject))
		)),

		declMetaClass:   $ => seq($.kClass, $.kOf, $.typeref),

		declClass:       $ => seq(
			// PascalABC.NET атрибуты класса
			repeat($._classAttribute),
			choice(
				$.kClass, $.kRecord, $.kObject,
				...enable_if(objc,
					$.kObjcclass, $.kObjccategory, $.kObjcprotocol
				)
			),
			field('parent', optional(seq('(',delimited($.typeref),')'))),
			// PascalABC.NET: where T: constraint
			optional($.whereClause),
			optional($._declClass)
		),

		declIntf:        $ => seq(
			optional($.kPacked),
			choice(
				$.kInterface,
				...enable_if(delphi, $.kDispInterface)
			),
			field('parent', optional(seq('(',delimited($.typeref),')'))),
			field('guid', optional($.guid)),
			optional($._declClass)
		),

		declHelper:      $ => seq(
			choice($.kClass, $.kRecord, $.kType), $.kHelper,
			field('parent', optional(seq('(',delimited($.typeref),')'))),
			$.kFor, $.typeref,
			$._declClass
		),

		// Stuff for class/record/interface declarations

		guid:            $ => prec(1,seq('[', $._ref, ']')),

		_declClass:      $ => seq(
			optional($._declFields),
			optional($._classDeclarations),
			repeat($.declSection),
			optional($.declVariant),
			$.kEnd
		),

		declSection:     $ => seq(
			optional($.kStrict),
			choice($._visibility, ...enable_if(objc, $.kRequired, $.kOptional)),
			optional($._declFields),
			optional($._classDeclarations)
		),

		_declFields:     $ => repeat1($.declField),

		declField:       $ => choice(
			// Стандартное поле: name: Type [= value | := value];
			seq(
				...enable_if(rtti, optional($.rttiAttributes)),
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
					seq($.kAssign, field('initValue', $._expr))
				))),
				';'
			),
			// PascalABC.NET auto class: поле без типа, только инициализатор
			// albedo := v4(1, 0, 0, 0);
			seq(
				...enable_if(rtti, optional($.rttiAttributes)),
				optional($._classOrStatic),
				field('name', $.identifier),
				$.kAssign,
				field('initValue', $._expr),
				';'
			),
		),

		declProp:        $ => seq(
			...enable_if(rtti, optional($.rttiAttributes)),
			optional($._classOrStatic),
			// PascalABC.NET: auto property X: T — автосвойство без геттера/сеттера
			optional($.kAuto),
			$.kProperty,
			// ABCPascal.y: func_name — имя может быть квалифицированным:
			// property I1.X: byte read 2; (явная реализация интерфейса)
			field('name', prec(1, choice(
				$._genericName,
				seq($._typeref, $.kDot, $.identifier)
			))),
			field('args', optional($.declPropArgs)),
			':',
			field('type', $.type),
			// ABCPascal.y: optional_property_initialization — auto property X: T := value
			optional(seq($.kAssign, field('initValue', $._expr))),
			repeat(choice(
				seq($.kIndex, field('index', $._expr)),
				...enable_if(delphi, seq($.kDispId, field('dispid', $._expr))),
				// ABCPascal.y: read optional_read_expr — геттер-выражение
				// (wrappee.Count, 2, T(object(2)), a[i, j])
				seq($.kRead, field('getter', optional($._expr))),
				// ABCPascal.y: write unlabelled_stmt — сеттер-оператор
				seq($.kWrite, field('setter', optional(choice(
					$.identifier, $.assignment, tr($, 'block')
				)))),
				seq($.kImplements, field('implements', delimited($._expr))),
				seq($.kDefault, field('defaultValue', $._expr)),
				seq($.kStored, field('stored', $._expr)),
				$.kNodefault,
			)),
			';',
			repeat($._procAttribute)
		),

		declPropArgs:    $ => seq('[', delimited($.declArg, ';'), ']'),

		// Variant records

		declVariant:     $ => prec.right(seq(
			$.kCase,
			field('name', optional(seq($.identifier, ':'))),
			field('type', $.typeref), $.kOf,
			delimited1($.declVariantClause, ';'),
			optional(';'),
		)),

		declVariantClause: $ => seq(
			$.caseLabel,
			'(',
			choice(
				seq(delimited(alias($.declVariantField, $.declField), ';'), optional(seq(';', $.declVariant))),
				seq($.declVariant),
			),
			optional(';'),
			')',
		),

		declVariantField: $ => seq(
			field('name', delimited1($.identifier)),
			':',
			field('type', $.type),
			field('defaultValue', optional($.defaultValue))
		),

		// Stuff for procedure / function / operator declarations

		_declProc:       $ => seq(
   				...enable_if(fpc, optional($.kGeneric)),
   				optional($._procModifiers),
   				choice(
   					// ABCPascal.y: proc_name обязателен для procedure/function;
   					// имя может быть оператором: function operator+(a, b: T): T
   					// (ABCPascal.y: func_meth_name_ident включает operator_name_ident)
   					seq(
   						choice($.kProcedure, $.kFunction),
   						field('name', prec(1, choice(
       						$._genericName,
       						seq($._typeref, $.kDot, $.identifier),
       						$.operatorNameIdent
   						))),
   					),
   					// ABCPascal.y: optional_proc_name — имя конструктора/деструктора
   					// необязательно: constructor(args); begin...end;
   					seq(
   						choice($.kConstructor, $.kDestructor),
   						optional(field('name', prec(1, choice(
       						$._genericName,
       						seq($._typeref, $.kDot, $.identifier)
   						)))),
   					),
   				),
    			field('args', optional($.declArgs)),
    			optional(seq(
        			':',
        			// PascalABC.NET: тип возврата может быть кортежем (T1, T2)
        			// или сложным типом (array of T, array[,] of Color)
        			field('type', choice($.type, $.tupleTypeRef)),
    			)),
    			field('assign', optional($.defaultValue)),
    			optional($.whereClause),
    			';',
   			 repeat($._procAttributeNoExt)
		),

		_declOperator:   $ => seq(
			optional($._procModifiers),
			$.kOperator,
			field('name', $._operatorName),
			field('args', optional($.declArgs)),
			...enable_if(fpc, field('resultName', optional($.identifier))),
			':',
			field('type', $.type),
			field('assign', optional($.defaultValue)),
			';',
			repeat($._procAttributeNoExt)
		),

		operatorDot:     $ => op.infix(0, $._genericName, $.kDot, $.operatorName),
		_operatorName:   $ => choice(
			$._genericName,
			// PascalABC.NET: operator+, operator<, operator= и т.д.
			$.operatorName,
			...enable_if(fpc,
				alias($.operatorDot, $.genericDot)
			)
		),
		operatorName:    $ => choice(
			$.kDot, $.kLt, $.kEq, $.kNeq, $.kGt, $.kLte, $.kGte,
			$.kAdd, $.kSub, $.kMul, $.kFdiv, $.kDiv, $.kMod,
			$.kAssign,
			// PascalABC.NET: составные операторы и степень
			$.kAssignAdd, $.kAssignSub, $.kAssignMul, $.kAssignDiv,
			$.kPower,
			// PascalABC.NET: implicit/explicit операторы преобразования типов
			/implicit/i, /explicit/i,
			$.kOr, $.kXor, $.kAnd, $.kShl, $.kShr, $.kNot,
			$.kIn,
		),

		// PascalABC.NET: имя метода-оператора (ABCPascal.y: operator_name_ident):
		// class function operator+(a, b: Frac): Frac;
		// с template-аргументами (ABCPascal.y: operator_name_ident template_arguments):
		// function operator implicit<T>(f: System.Func<T>): System.Action;
		operatorNameIdent: $ => seq(
			$.kOperator,
			$.operatorName,
			optional(seq($.kLt, $.genericArgs, $.kGt)),
		),

		declArgs:        $ => seq('(', delimited($.declArg, ';'), ')'),

		// PascalABC.NET: параметры lambda без типов — procedure(x,y,mb) -> ...
		lambdaDeclArgs:  $ => seq('(', delimited1($.identifier), ')'),

		declArg:         $ => choice(
			seq(
				// Delphi/PascalABC.NET: атрибут на параметре [NotNull] var x: T
				...enable_if(rtti, optional($.rttiAttributes)),
				// PascalABC.NET: params — массив переменного числа аргументов
				choice($.kVar, $.kConst, $.kOut, $.kConstref, $.kParams),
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
				// Delphi/PascalABC.NET: атрибут на параметре [NotNull] x: T
				...enable_if(rtti, optional($.rttiAttributes)),
				field('name', delimited1($.identifier)), ':',
				field('type', $.type),
				// PascalABC.NET: значение по умолчанию через := (depth: integer := 0)
				// Delphi: значение по умолчанию через = (depth: integer = 0)
				field('defaultValue', optional(choice(
					$.defaultValue,
					seq($.kAssign, field('initValue', $._expr))
				)))
			),
		),

		// Attributes & declaration hints

		_procAttribute:  $ => /*pp($,*/choice(
			seq(field('attribute', $.procAttribute), ';'),
			// FPC-specific syntax, e.g. procedure myproc; [public; alias:'bla'; cdecl];
			...enable_if(fpc, seq(
				'[',
				delimited(field('attribute', choice($.procAttribute, $.procExternal))),
				']', ';'
			))
		)/*)*/,
		_procAttributeNoExt: $ => /*pp($,*/ choice(
			seq(field('attribute', $.procAttribute), ';'),
			// FPC-specific syntax, e.g. procedure myproc; [public; alias:'bla'; cdecl];
			...enable_if(fpc, seq('[', delimited(field('attribute', choice($.procAttribute)), ';'), ']', ';'))
		)/*)*/,

		procAttribute:   $ => choice(
			$.kStatic, $.kVirtual, $.kDynamic, $.kAbstract, $.kOverride,
			$.kOverload, $.kReintroduce, $.kInline, $.kStdcall,
			$.kCdecl, $.kPascal, $.kRegister, $.kSafecall, $.kAssembler,
			$.kNoreturn, $.kLocal,  $.kFar, $.kNear,
			$.kDefault, $.kNodefault, $.kDeprecated, $.kExperimental,
			// PascalABC.NET: extensionmethod
			$.kExtensionmethod,

			seq(
				choice(
					seq($.kMessage, optional($.kName)),
					$.kDeprecated
				),
				$._expr
			),

			...enable_if(fpc,
				$.kPlatform, $.kUnimplemented,
				$.kCppdecl, $.kCvar, $.kMwpascal, $.kNostackframe,
				$.kInterrupt, $.kIocheck, $.kHardfloat,
				$.kSoftfloat, $.kMs_abi_default, $.kMs_abi_cdecl,
				$.kSaveregisters, $.kSysv_abi_default, $.kSysv_abi_cdecl,
				$.kVectorcall, $.kVarargs, $.kWinapi,
				...enable_if(public_name, $.kPublic),
				seq(
					choice(
						$.kExport,
						seq($.kAlias, ':'),
						...enable_if(public_name, seq($.kPublic, $.kName)),
					),
					$._expr
				)
			),

			...enable_if(delphi, field('dispid', seq($.kDispId, $._expr))),
		),

		rttiAttributes:  $ => repeat1(seq(
			// Note: "Identifier:" is for tagging parameters of procedures (Delphi)
			'[', optional(seq($.identifier, ':')), delimited($._ref), ']'
		)),

		procExternal:    $ => seq(
			$.kExternal,
			optional($._expr),
			optional(seq(choice($.kName, $.kIndex), $._expr)),
			...enable_if(delphi, optional($.kDelayed)),
			';'
		),

		// INITIALIZERS --------------------------------------------------------

		_initializer:    $ => prec(2,seq(
			choice($._expr, $.recInitializer, $.arrInitializer)
		)),

		// record initializer
		recInitializer:  $ => seq(
			'(',
			delimited1( $.recInitializerField, ';'),
			')'
		),

		recInitializerField: $ => choice(
			seq(field('name',$.identifier), ':', field('value', $._initializer)),
			field('value', $._initializer)
		),

		// array initializer
		arrInitializer:  $ => prec(1,seq('(', delimited1($._initializer), ')')),

		// TERMINAL SYMBOLS ----------------------------------------------------

		kProgram:          $ => /program/i,
		kLibrary:          $ => /library/i,
		kUnit:             $ => /unit/i,
		kUses:             $ => /uses/i,
		kInterface:        $ => /interface/i,
		kDispInterface:    $ => /dispinterface/i,
		kImplementation:   $ => /implementation/i,
		kInitialization:   $ => /initialization/i,
		kFinalization:     $ => /finalization/i,
		kEndDot:           $ => '.',

		kBegin:            $ => /begin/i,
		kEnd:              $ => /end/i,
		kAsm:              $ => /asm/i,

		kVar:              $ => /var/i,
		kThreadvar:        $ => /threadvar/i,
		kConst:            $ => /const/i,
		kConstref:         $ => /constref/i,
		kResourcestring:   $ => /resourcestring/i,
		kOut:              $ => /out/i,
		kType:             $ => /type/i,
		kLabel:            $ => /label/i,
		kExports:          $ => /exports/i,

		kAbsolute:         $ => /absolute/i,

		kProperty:         $ => /property/i,
		kRead:             $ => /read/i,
		kWrite:            $ => /write/i,
		kImplements:       $ => /implements/i,
		kDefault:          $ => /default/i,
		kNodefault:        $ => /nodefault/i,
		kStored:           $ => /stored/i,
		kIndex:            $ => token(prec(1, /index/i)),
		kDispId:           $ => /dispid/i,

		kClass:            $ => /class/i,
		kInterface:        $ => /interface/i,
		kObject:           $ => /object/i,
		kRecord:           $ => /record/i,
		kObjcclass:        $ => /objcclass/i,
		kObjccategory:     $ => /objccategory/i,
		kObjcprotocol:     $ => /objcprotocol/i,
		kArray:            $ => /array/i,
		kFile:             $ => /file/i,
		kString:           $ => /string/i,
		kSet:              $ => /set/i,
		kOf:               $ => /of/i,
		kHelper:           $ => /helper/i,
		kPacked:           $ => /packed/i,

		kGeneric:          $ => /generic/i,
		kSpecialize:       $ => /specialize/i,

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
		kAssignAdd:        $ => '+=', // Freepascal
		kAssignSub:        $ => '-=', // Freepascal
		kAssignMul:        $ => '*=', // Freepascal
		kAssignDiv:        $ => '/=', // Freepascal
		kPower:            $ => '**', // PascalABC.NET: степень
		kDoubleQuestion:   $ => '??', // PascalABC.NET: null-coalescing
		kQuestionDot:      $ => '?.', // PascalABC.NET: null-safe точка
		kQuestionSquare:   $ => '?[', // PascalABC.NET: null-safe индексатор
		kVertBar:          $ => '|',  // PascalABC.NET: массив |1,2,3|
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
		kReference:        $ => /reference/i,

		kInternal:        $ => /internal/i,
		kPublic:           $ => /public/i,
		kProtected:        $ => /protected/i,
		kPrivate:          $ => /private/i,
		kStrict:           $ => /strict/i,
		kRequired:         $ => /required/i,
		kOptional:         $ => /optional/i,

		kForward:          $ => /forward/i,

		kStatic:           $ => /static/i,
		kVirtual:          $ => /virtual/i,
		kAbstract:         $ => /abstract/i,
		kDynamic:          $ => /dynamic/i,
		kOverride:         $ => /override/i,
		kOverload:         $ => /overload/i,
		kReintroduce:      $ => /reintroduce/i,
		kInherited:        $ => /inherited/i,
		kInline:           $ => /inline/i,

		kStdcall:          $ => /stdcall/i,
		kCdecl:            $ => /cdecl/i,
		kCppdecl:          $ => /cppdecl/i,
		kPascal:           $ => /pascal/i,
		kRegister:         $ => /register/i,
		kMwpascal:         $ => /mwpascal/i,
		kExternal:         $ => /external/i,
		kName:             $ => /name/i,
		kMessage:          $ => /message/i,
		kDeprecated:       $ => /deprecated/i,
		kExperimental:     $ => /experimental/i,
		kPlatform:         $ => /platform/i,
		kUnimplemented:    $ => /unimplemented/i,
		kCvar:             $ => /cvar/i,
		kExport:           $ => /export/i,
		kFar:              $ => /far/i,
		kNear:             $ => /near/i,
		kSafecall:         $ => /safecall/i,
		kAssembler:        $ => /assembler/i,
		kNostackframe:     $ => /nostackframe/i,
		kInterrupt:        $ => /interrupt/i,
		kNoreturn:         $ => /noreturn/i,
		kIocheck:          $ => /iocheck/i,
		kLocal:            $ => /local/i,
		kHardfloat:        $ => /hardfloat/i,
		kSoftfloat:        $ => /softfloat/i,
		kMs_abi_default:   $ => /ms_abi_default/i,
		kMs_abi_cdecl:     $ => /ms_abi_cdecl/i,
		kSaveregisters:    $ => /saveregisters/i,
		kSysv_abi_default: $ => /sysv_abi_default/i,
		kSysv_abi_cdecl:   $ => /sysv_abi_cdecl/i,
		kVectorcall:       $ => /vectorcall/i,
		kVarargs:          $ => /varargs/i,
		kWinapi:           $ => /winapi/i,
		kAlias:            $ => /alias/i,
		// Delphi
		kDelayed:          $ => /delayed/i,

		kNil:              $ => /nil/i,
		kTrue:             $ => /true/i,
		kFalse:            $ => /false/i,

		kIfdef:            $ => /ifdef/i,
		kIfndef:           $ => /ifndef/i,
		kEndif:            $ => /endif/i,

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