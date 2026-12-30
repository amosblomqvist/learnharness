/*
 * Single-dollar inline math tokenizer adapted from `micromark-extension-math`
 * (https://github.com/micromark/micromark-extension-math).
 *
 * (The MIT License)
 *
 * Copyright (c) 2020 Titus Wormer <tituswormer@gmail.com>
 *
 * Permission is hereby granted, free of charge, to any person obtaining
 * a copy of this software and associated documentation files (the
 * 'Software'), to deal in the Software without restriction, including
 * without limitation the rights to use, copy, modify, merge, publish,
 * distribute, sublicense, and/or sell copies of the Software, and to
 * permit persons to whom the Software is furnished to do so, subject to
 * the following conditions:
 *
 * The above copyright notice and this permission notice shall be
 * included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND,
 * EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
 * MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
 * IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
 * CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
 * TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
 * SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */

import { math } from "micromark-extension-math";

type MathExtension = ReturnType<typeof math>;
type TextConstruct = Exclude<NonNullable<NonNullable<MathExtension["text"]>[string]>, unknown[]>;
type Tokenizer = TextConstruct["tokenize"];
type State = ReturnType<Tokenizer>;
type Code = Parameters<State>[0];
type Token = ReturnType<Parameters<Tokenizer>[0]["enter"]>;

const isLineEnding = (code: Code): boolean => code !== null && code < -2;
const isWhitespace = (code: Code): boolean =>
	code !== null && (code < 0 || code === 32 || (code >= 9 && code <= 13) || (code >= 160 && /\s/.test(String.fromCharCode(code))));
const isAsciiDigit = (code: Code): boolean => code !== null && code >= 48 && code <= 57;
const isOpeningWrapper = (code: Code): boolean =>
	code === 40 || // (
	code === 91 || // [
	code === 42 || // *
	code === 95 || // _
	code === 126 || // ~
	code === 34 || // "
	code === 39 || // '
	code === 0x00ab || // «
	code === 0x2018 || // ‘
	code === 0x201c || // “
	code === 0x300c || // 「
	code === 0x300e || // 『
	code === 0x3010 || // 【
	code === 0xff08; // （

function matchingConstructs(
	self: ThisParameterType<Tokenizer>,
	raw: TextConstruct | TextConstruct[] | undefined,
): TextConstruct[] | undefined {
	if (!raw) return undefined;
	const list = Array.isArray(raw) ? raw : [raw];
	const allowed = list.filter(construct => !construct.previous || construct.previous.call(self, self.previous));
	return allowed.length ? allowed : undefined;
}

/** Non-recursive lookahead checking whether the `$` at the current position
 * opens a complete single-dollar inline math span, so wrapped formulas like
 * `($x$)` or `**$x$**` take precedence over an earlier `$5` or `$!`. */
const singleDollarLookahead: TextConstruct = {
	partial: true,
	tokenize(effects, ok, nok) {
		const self = this;
		const codeText = self.parser.constructs.text[96];
		let prevWasWhitespace = false;
		let wrapperState: 0 | 1 | 2 = 0;
		let backslashes = 0;
		return start;

		function start(code: Code): State | undefined {
			if (code !== 36) return nok(code);
			effects.enter("mathTextData");
			effects.consume(code);
			return afterOpen;
		}

		function afterOpen(code: Code): State | undefined {
			if (code === null || code === 36 || isWhitespace(code)) {
				return nok(code);
			}
			return scan(code);
		}

		function scan(code: Code): State | undefined {
			if (code === null) return nok(code);
			if (code === 36) {
				if (backslashes % 2 === 1) {
					backslashes = 0;
					prevWasWhitespace = false;
					wrapperState = 0;
					effects.consume(code);
					return scan;
				}
				if (prevWasWhitespace || wrapperState === 2) {
					return nok(code);
				}
				effects.consume(code);
				return afterClose;
			}
			if (code === 96 && backslashes % 2 === 0) {
				const constructs = matchingConstructs(self, codeText);
				if (constructs) return effects.check(constructs, nok, consumeBacktickRun)(code);
			}
			if (isWhitespace(code)) {
				prevWasWhitespace = true;
				wrapperState = 1;
				backslashes = 0;
			} else {
				wrapperState = (wrapperState === 1 || wrapperState === 2) && isOpeningWrapper(code) ? 2 : 0;
				backslashes = code === 92 ? backslashes + 1 : 0;
				prevWasWhitespace = false;
			}
			effects.consume(code);
			return scan;
		}

		function consumeBacktickRun(code: Code): State | undefined {
			if (code === 96) {
				prevWasWhitespace = false;
				wrapperState = 0;
				backslashes = 0;
				effects.consume(code);
				return consumeBacktickRun;
			}
			return scan(code);
		}

		function afterClose(code: Code): State | undefined {
			if (code === 36 || isAsciiDigit(code)) {
				return nok(code);
			}
			effects.exit("mathTextData");
			return ok(code);
		}
	},
};

/** Pandoc-style single-dollar boundaries for micromark math tokenization:
 * opening `$` must be followed by non-whitespace, closing `$` must be preceded
 * by non-whitespace (not an escaped `\$`) and not followed by an ASCII digit.
 * Inline code spans and whitespace-preceded wrapped formulas take precedence
 * over an unclosed single-dollar candidate. Multi-dollar inline (`$$...$$`)
 * and display fences keep upstream behavior. */
const tokenizeMathText: Tokenizer = function (effects, ok, nok) {
	const self = this;
	const codeText = self.parser.constructs.text[96];
	let sizeOpen = 0;
	let size = 0;
	let token: Token;
	let prevWasWhitespace = false;
	let wrapperState: 0 | 1 | 2 = 0;
	let backslashes = 0;
	return start;

	function start(code: Code): State | undefined {
		effects.enter("mathText");
		effects.enter("mathTextSequence");
		return sequenceOpen(code);
	}

	function sequenceOpen(code: Code): State | undefined {
		if (code === 36) {
			effects.consume(code);
			sizeOpen++;
			return sequenceOpen;
		}
		if (sizeOpen === 1 && (code === null || isWhitespace(code))) {
			return nok(code);
		}
		effects.exit("mathTextSequence");
		return between(code);
	}

	function between(code: Code): State | undefined {
		if (code === null) {
			return nok(code);
		}
		if (code === 36) {
			if (sizeOpen === 1 && wrapperState === 2) {
				return effects.check(singleDollarLookahead, nok, startSequenceClose)(code);
			}
			return startSequenceClose(code);
		}
		if (code === 32) {
			prevWasWhitespace = true;
			wrapperState = 1;
			backslashes = 0;
			effects.enter("space");
			effects.consume(code);
			effects.exit("space");
			return between;
		}
		if (isLineEnding(code)) {
			prevWasWhitespace = true;
			wrapperState = 1;
			backslashes = 0;
			effects.enter("lineEnding");
			effects.consume(code);
			effects.exit("lineEnding");
			return between;
		}
		effects.enter("mathTextData");
		return data(code);
	}

	function startSequenceClose(code: Code): State | undefined {
		token = effects.enter("mathTextSequence");
		size = 0;
		return sequenceClose(code);
	}

	function data(code: Code): State | undefined {
		if (code === 36 && sizeOpen === 1 && backslashes % 2 === 1) {
			backslashes = 0;
			prevWasWhitespace = false;
			wrapperState = 0;
			effects.consume(code);
			return data;
		}
		if (code === 96 && sizeOpen === 1 && backslashes % 2 === 0) {
			const constructs = matchingConstructs(self, codeText);
			if (constructs) return effects.check(constructs, nok, consumeBacktickRun)(code);
		}
		if (code === null || code === 32 || code === 36 || isLineEnding(code)) {
			effects.exit("mathTextData");
			return between(code);
		}
		if (isWhitespace(code)) {
			prevWasWhitespace = true;
			wrapperState = 1;
			backslashes = 0;
		} else {
			wrapperState = (wrapperState === 1 || wrapperState === 2) && isOpeningWrapper(code) ? 2 : 0;
			backslashes = code === 92 ? backslashes + 1 : 0;
			prevWasWhitespace = false;
		}
		effects.consume(code);
		return data;
	}

	function consumeBacktickRun(code: Code): State | undefined {
		if (code === 96) {
			prevWasWhitespace = false;
			wrapperState = 0;
			backslashes = 0;
			effects.consume(code);
			return consumeBacktickRun;
		}
		return data(code);
	}

	function sequenceClose(code: Code): State | undefined {
		if (code === 36) {
			effects.consume(code);
			size++;
			return sequenceClose;
		}
		if (size === sizeOpen) {
			if (sizeOpen === 1 && (prevWasWhitespace || isAsciiDigit(code))) {
				return nok(code);
			}
			effects.exit("mathTextSequence");
			effects.exit("mathText");
			return ok(code);
		}
		// Unescaped `$` runs cannot appear inside single-dollar math; aborting
		// lets a literal `$?` or `$5` fail cleanly before a later `$x$` or `$$x$$`.
		if (sizeOpen === 1) {
			return nok(code);
		}
		token.type = "mathTextData";
		prevWasWhitespace = false;
		wrapperState = 0;
		backslashes = 0;
		return data(code);
	}
};

export function mathSyntax(): MathExtension {
	const base = math({ singleDollarTextMath: true });
	const baseText = base.text?.[36];
	if (!baseText || Array.isArray(baseText) || !baseText.resolve || !baseText.previous) {
		throw new Error("Unexpected micromark-extension-math text construct shape");
	}
	const mathText: TextConstruct = {
		...baseText,
		tokenize: tokenizeMathText,
	};
	return {
		...base,
		text: {
			...base.text,
			[36]: mathText,
		},
	};
}
