/**
 * The in-page half of the demo math runtime (plan §5): finds TeX between
 * delimiters in a demo's ordinary HTML text and renders it with KaTeX —
 * once at load, then again for exactly the elements whose text the demo's
 * own JS changes (live readouts).
 *
 * scripts/build-demo-math.mjs serializes every export below with
 * Function.prototype.toString (under plain node: tsx would rewrite the
 * source) into lib/demo-math-runtime.generated.js. So each function may use
 * only its parameters, its own locals, browser globals and the other exports
 * by name, never module-level values. Tests import them directly.
 *
 * Delimiters: $…$ and $$…$$ (taught), \(…\) and \[…\] (accepted). An inline
 * $ follows the pandoc rule: the opener is not followed by whitespace, the
 * closer is not preceded by whitespace nor followed by a digit — so "$5 and
 * $10" stays text. \$ is a literal dollar sign everywhere.
 */

/** Split text into plain, math and escaped-dollar pieces; null when it holds
 *  neither math nor an escaped dollar (the node stays untouched). */
export function splitMath(text) {
	if (text.indexOf("$") < 0 && text.indexOf("\\(") < 0 && text.indexOf("\\[") < 0) return null;
	var parts = [];
	var plain = "";
	var changed = false;
	var i = 0;
	var n = text.length;
	function flush() {
		if (plain) parts.push({ type: "text", value: plain });
		plain = "";
	}
	function math(tex, display, end) {
		flush();
		parts.push({ type: "math", tex: tex, display: display });
		changed = true;
		i = end;
	}
	/** The next "$" (or "$$") at or after `from` that no backslash escapes. */
	function closer(from, double) {
		for (var at = text.indexOf(double ? "$$" : "$", from); at >= 0; at = text.indexOf(double ? "$$" : "$", at + 1)) {
			if (text.charAt(at - 1) !== "\\") return at;
		}
		return -1;
	}
	while (i < n) {
		var c = text.charAt(i);
		var next = text.charAt(i + 1);
		if (c === "\\" && next === "$") {
			// Kept apart from the text around it: a later re-render must not
			// pair this dollar with another one.
			flush();
			parts.push({ type: "dollar" });
			changed = true;
			i += 2;
			continue;
		}
		if (c === "\\" && (next === "(" || next === "[")) {
			var end = text.indexOf(next === "(" ? "\\)" : "\\]", i + 2);
			if (end > i + 2 && text.slice(i + 2, end).trim()) {
				math(text.slice(i + 2, end), next === "[", end + 2);
				continue;
			}
		}
		if (c === "$" && next === "$") {
			var close = closer(i + 2, true);
			if (close > i + 2 && text.slice(i + 2, close).trim()) {
				math(text.slice(i + 2, close), true, close + 2);
				continue;
			}
			plain += "$$";
			i += 2;
			continue;
		}
		if (c === "$" && next && !/\s/.test(next)) {
			var shut = closer(i + 1, false);
			if (shut > i + 1 && !/\s/.test(text.charAt(shut - 1)) && !/\d/.test(text.charAt(shut + 1))) {
				math(text.slice(i + 1, shut), false, shut + 1);
				continue;
			}
		}
		plain += c;
		i += 1;
	}
	flush();
	return changed ? parts : null;
}

/** True when math never renders inside this element itself: scripts, form
 *  fields, code, canvas, foreign (SVG, MathML) content, editable regions
 *  and the rendered formulas. */
export function mathSkipZone(el) {
	if (el.namespaceURI && el.namespaceURI !== "http://www.w3.org/1999/xhtml") return true;
	if (/^(SCRIPT|STYLE|TEXTAREA|INPUT|SELECT|OPTION|CODE|PRE|CANVAS|NOSCRIPT|TEMPLATE|TITLE|IFRAME|OBJECT)$/.test(String(el.nodeName).toUpperCase())) return true;
	if (el.classList && (el.classList.contains("lh-math") || el.classList.contains("lh-dollar") || el.classList.contains("katex"))) return true;
	var editable = el.getAttribute && el.getAttribute("contenteditable");
	return editable !== null && editable !== undefined && editable !== "false";
}

/** True when the element or any ancestor is a skip zone. */
export function mathSkipped(el) {
	for (var node = el; node && node.nodeType === 1; node = node.parentNode) {
		if (mathSkipZone(node)) return true;
	}
	return false;
}

/** Render every formula in the text under `root` (not already rendered,
 *  outside skip zones). Adjacent text nodes are read as one run. Returns the
 *  number of runs replaced. */
export function renderMathIn(root, render) {
	if (!root || mathSkipped(root)) return 0;
	var texts = [];
	(function collect(node) {
		for (var child = node.firstChild; child; child = child.nextSibling) {
			if (child.nodeType === 3) texts.push(child);
			else if (child.nodeType === 1 && !mathSkipZone(child)) collect(child);
		}
	})(root);
	var replaced = 0;
	for (var t = 0; t < texts.length; t++) {
		var first = texts[t];
		if (!first.parentNode) continue; // already replaced with an earlier run
		var prev = first.previousSibling;
		if (prev && prev.nodeType === 3) continue; // read with the run it belongs to
		var run = [first];
		var source = first.data;
		for (var sib = first.nextSibling; sib && sib.nodeType === 3; sib = sib.nextSibling) {
			run.push(sib);
			source += sib.data;
		}
		var parts = splitMath(source);
		if (!parts) continue;
		var doc = first.ownerDocument;
		var fragment = doc.createDocumentFragment();
		for (var p = 0; p < parts.length; p++) {
			var part = parts[p];
			var piece;
			if (part.type === "text") piece = doc.createTextNode(part.value);
			else if (part.type === "math") piece = render(part.tex, part.display);
			else {
				piece = doc.createElement("span");
				piece.className = "lh-dollar";
				piece.textContent = "$";
			}
			fragment.appendChild(piece);
		}
		first.parentNode.insertBefore(fragment, first);
		for (var r = 0; r < run.length; r++) run[r].parentNode.removeChild(run[r]);
		replaced += 1;
	}
	return replaced;
}

/** One formula → a span.lh-math holding KaTeX's HTML (the chat's output
 *  mode). Rendered HTML is kept in a small LRU, so a readout cycling through
 *  values does not re-typeset. A formula KaTeX cannot parse is reported once
 *  (report → console.error, which run_demo counts as a failure) and shows as
 *  KaTeX's red raw TeX, like the chat. */
export function createMathRenderer(doc, katex, report) {
	var cache = new Map();
	var LIMIT = 500;
	return function render(tex, display) {
		var key = (display ? "D" : "I") + tex;
		var html = cache.get(key);
		if (html === undefined) {
			try {
				html = katex.renderToString(tex, { displayMode: display, throwOnError: true, output: "html" });
			} catch (error) {
				report(tex, display, error);
				try {
					html = katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: "ignore", output: "html" });
				} catch (_) {
					html = '<span class="katex-error" style="color:#cc0000">' + tex.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") + "</span>";
				}
			}
			if (cache.size >= LIMIT) cache.delete(cache.keys().next().value);
		} else {
			cache.delete(key);
		}
		cache.set(key, html);
		var span = doc.createElement("span");
		span.className = "lh-math";
		span.setAttribute("data-tex", tex);
		span.innerHTML = html;
		return span;
	};
}

/** The elements to re-render for a batch of MutationRecords: the element
 *  whose children changed, or the parent of a text node whose data changed.
 *  Detached targets are dropped, and so is any target inside another. */
export function mutationTargets(records) {
	var targets = [];
	for (var i = 0; i < records.length; i++) {
		var record = records[i];
		var node = record.type === "characterData" ? record.target.parentNode : record.target;
		if (!node || node.nodeType !== 1 || node.isConnected === false || targets.indexOf(node) >= 0) continue;
		targets.push(node);
	}
	return targets.filter(function (target) {
		return !targets.some(function (other) {
			return other !== target && other.contains(target);
		});
	});
}

/** Per-element render budget (plan §5.8): at most `limit` renders in one
 *  wall-clock second; past that the element waits for the next second. */
export function createRenderBudget(limit, now) {
	var counts = new WeakMap();
	return function allow(el) {
		var second = Math.floor(now() / 1000);
		var entry = counts.get(el);
		if (!entry || entry.second !== second) {
			entry = { second: second, count: 0 };
			counts.set(el, entry);
		}
		entry.count += 1;
		return entry.count <= limit;
	};
}

/** Wire it up: render the document once, then follow the demo's own text
 *  changes. The observer is off while formulas are written, so rendering
 *  never re-triggers itself. */
export function startDemoMath(win, doc, katex) {
	var render = createMathRenderer(doc, katex, function (tex, display, error) {
		var source = display ? "$$" + tex + "$$" : "$" + tex + "$";
		win.console.error("[math] KaTeX could not parse " + source + " — " + ((error && error.message) || String(error)));
	});
	var allow = createRenderBudget(240, function () {
		return win.Date.now();
	});
	var waiting = [];
	var timer = 0;
	var warned = new WeakSet();
	var observer = new win.MutationObserver(function (records) {
		update(mutationTargets(records));
	});
	function write(fn) {
		observer.disconnect();
		try {
			fn();
		} finally {
			observer.takeRecords();
			observer.observe(doc.body, { childList: true, characterData: true, subtree: true });
		}
	}
	function hold(el) {
		if (waiting.indexOf(el) < 0) waiting.push(el);
		if (!warned.has(el)) {
			warned.add(el);
			win.console.warn("[math] an element's text changes too often to re-render every time; its formulas catch up each second");
		}
		if (!timer) {
			timer = win.setTimeout(function () {
				timer = 0;
				var due = waiting;
				waiting = [];
				update(due);
			}, 1005 - (win.Date.now() % 1000));
		}
	}
	function update(targets) {
		var due = [];
		for (var i = 0; i < targets.length; i++) {
			var el = targets[i];
			if (!el.isConnected || mathSkipped(el)) continue;
			if (allow(el)) due.push(el);
			else hold(el);
		}
		if (due.length === 0) return;
		write(function () {
			for (var d = 0; d < due.length; d++) renderMathIn(due[d], render);
		});
	}
	write(function () {
		renderMathIn(doc.body, render);
	});
}
