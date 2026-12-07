/**
 * lh/electron-open-external — docs/electron-security.md.
 *
 * Any member access to `openExternal` on `shell` (including `electron.shell`,
 * aliases of `shell`, or destructured `openExternal` bindings) is reported
 * unless it is the direct callee of a call inside an approved function for
 * that file in the rule's `allow` option. Renderer-originated links must go
 * through `openExternalLink`. `shell` stored in an object literal
 * (`const api = { shell }; api.shell.openExternal(u)`) counts as an alias.
 * Functions in the `mainOnly` option (main-generated URLs only) are reported,
 * called or passed as a value, inside a callback registered with
 * `.handle/.handleOnce/.on/.once` on `ipcMain` or any `*Ipc` object: that code
 * runs on renderer input.
 * Known limits: shell passed as a function argument (`((s) => s.openExternal(u))(shell)`),
 * runtime-computed keys (`shell[k]`, `"open" + "External"`), object literals
 * mutated after creation, IPC handlers passed by name instead of inline, and
 * IPC registrations on `webContents.ipc` or on an alias not named `ipcMain`/`*Ipc`
 * are not tracked.
 */

import path from "node:path";

function normalizePath(p) {
	return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

function repoRelativeFile(context) {
	const filename = context.filename ?? "";
	if (!filename || filename === "<input>" || filename === "<text>") return "";
	const cwd = context.cwd ?? process.cwd();
	const rel = path.isAbsolute(filename) ? path.relative(cwd, filename) : filename;
	return normalizePath(rel);
}

function staticStringValue(node) {
	if (!node) return null;
	if (node.type === "Literal" && typeof node.value === "string") return node.value;
	if (node.type === "TemplateLiteral" && node.expressions.length === 0 && node.quasis.length === 1) {
		return node.quasis[0].value.cooked ?? null;
	}
	return null;
}

function propertyName(node) {
	if (!node.computed && node.property.type === "Identifier") return node.property.name;
	return staticStringValue(node.property);
}

function keyName(prop) {
	if (!prop.computed && prop.key.type === "Identifier") return prop.key.name;
	return staticStringValue(prop.key);
}

function importedName(spec) {
	if (spec.type !== "ImportSpecifier") return null;
	return spec.imported.type === "Identifier" ? spec.imported.name : spec.imported.value;
}

function isRequireCall(node, moduleName) {
	return (
		node.type === "CallExpression" &&
		node.callee.type === "Identifier" &&
		node.callee.name === "require" &&
		node.arguments.length === 1 &&
		staticStringValue(node.arguments[0]) === moduleName
	);
}

function isDynamicImport(node, moduleName) {
	return node?.type === "ImportExpression" && staticStringValue(node.source) === moduleName;
}

const IPC_METHODS = new Set(["handle", "handleOnce", "on", "once"]);
const IPC_OBJECT_NAME = /(?:Ipc|^ipcMain)$/;

function isIpcRegistrationCallback(fnNode) {
	const call = fnNode.parent;
	if (call?.type !== "CallExpression" || !call.arguments.includes(fnNode)) return false;
	const { callee } = call;
	if (callee.type !== "MemberExpression" || !IPC_METHODS.has(propertyName(callee))) return false;
	const { object } = callee;
	const name =
		object.type === "Identifier" ? object.name : object.type === "MemberExpression" ? propertyName(object) : null;
	return Boolean(name && IPC_OBJECT_NAME.test(name));
}

function isInsideIpcHandler(node) {
	for (let cur = node.parent; cur; cur = cur.parent) {
		if (
			(cur.type === "FunctionExpression" || cur.type === "ArrowFunctionExpression") &&
			isIpcRegistrationCallback(cur)
		) {
			return true;
		}
	}
	return false;
}

const GLOBAL_NAMES = new Set(["globalThis", "global", "window"]);

function isGlobalObjectExpr(node, sourceCode) {
	if (node?.type !== "Identifier" || !GLOBAL_NAMES.has(node.name)) return false;
	const variable = findVariable(sourceCode.getScope(node), node.name);
	return !variable || variable.defs.length === 0;
}

function isElectronThenCallback(fnNode) {
	const call = fnNode?.parent;
	return (
		call?.type === "CallExpression" &&
		call.arguments[0] === fnNode &&
		call.callee.type === "MemberExpression" &&
		propertyName(call.callee) === "then" &&
		isDynamicImport(call.callee.object, "electron")
	);
}

function findVariable(scope, name) {
	for (let s = scope; s; s = s.upper) {
		const variable = s.set.get(name);
		if (variable) return variable;
	}
	return null;
}

function patternBoundIdentifiers(pattern, propName) {
	const ids = [];
	if (pattern.type !== "ObjectPattern") return ids;
	for (const prop of pattern.properties) {
		if (prop.type !== "Property" || keyName(prop) !== propName) continue;
		const target = prop.value.type === "AssignmentPattern" ? prop.value.left : prop.value;
		if (target.type === "Identifier") ids.push(target);
	}
	return ids;
}

function patternBindsProperty(pattern, propName, localName) {
	return patternBoundIdentifiers(pattern, propName).some((id) => id.name === localName);
}

function patternNestedPropertyIdentifiers(pattern, outerProp, innerProp) {
	const ids = [];
	if (pattern.type !== "ObjectPattern") return ids;
	for (const prop of pattern.properties) {
		if (prop.type !== "Property" || keyName(prop) !== outerProp) continue;
		const target = prop.value.type === "AssignmentPattern" ? prop.value.left : prop.value;
		ids.push(...patternBoundIdentifiers(target, innerProp));
	}
	return ids;
}

function patternHasRestBinding(pattern, localName) {
	if (pattern.type !== "ObjectPattern") return false;
	return pattern.properties.some(
		(prop) => prop.type === "RestElement" && prop.argument.type === "Identifier" && prop.argument.name === localName,
	);
}

function assignedRhsForVariable(variable) {
	const exprs = [];
	for (const ref of variable.references) {
		if (!ref.isWrite()) continue;
		const parent = ref.identifier.parent;
		if (parent?.type === "AssignmentExpression" && parent.left === ref.identifier) {
			exprs.push(parent.right);
		} else if (
			parent?.type === "RestElement" &&
			parent.argument === ref.identifier &&
			parent.parent?.type === "ObjectPattern" &&
			parent.parent.parent?.type === "AssignmentExpression" &&
			parent.parent.parent.left === parent.parent
		) {
			exprs.push(parent.parent.parent.right);
		}
	}
	return exprs;
}

function isVariableElectron(variable, sourceCode, visited) {
	if (visited.has(variable)) return false;
	visited.add(variable);

	for (const def of variable.defs) {
		if (def.type === "ImportBinding") {
			if (
				def.parent?.type === "ImportDeclaration" &&
				def.parent.source.value === "electron" &&
				(def.node.type === "ImportDefaultSpecifier" || def.node.type === "ImportNamespaceSpecifier")
			) {
				return true;
			}
		} else if (def.type === "Variable" && def.node.type === "VariableDeclarator") {
			const { id, init } = def.node;
			if (init && id.type === "Identifier" && id.name === variable.name && isElectronExpr(init, sourceCode, visited)) {
				return true;
			}
		} else if (def.type === "Parameter" && isElectronThenCallback(def.node)) {
			if (def.node.params[0] === def.name) return true;
		}
	}

	for (const rhs of assignedRhsForVariable(variable)) {
		if (isElectronExpr(rhs, sourceCode, visited)) return true;
	}
	return false;
}

function isElectronExpr(node, sourceCode, visited = new Set()) {
	if (!node) return false;
	if (isRequireCall(node, "electron")) return true;
	if (node.type === "AwaitExpression") return isDynamicImport(node.argument, "electron");
	if (node.type === "SequenceExpression") {
		return isElectronExpr(node.expressions[node.expressions.length - 1], sourceCode, visited);
	}
	if (node.type === "LogicalExpression") {
		return isElectronExpr(node.left, sourceCode, visited) || isElectronExpr(node.right, sourceCode, visited);
	}
	if (node.type === "Identifier") {
		const variable = findVariable(sourceCode.getScope(node), node.name);
		if (node.name === "electron" && (!variable || variable.defs.length === 0)) return true;
		if (!variable) return false;
		return isVariableElectron(variable, sourceCode, visited);
	}
	return false;
}

function isVariableShell(variable, sourceCode, visited) {
	if (visited.has(variable)) return false;
	visited.add(variable);

	for (const def of variable.defs) {
		if (def.type === "ImportBinding") {
			if (def.parent?.type !== "ImportDeclaration") continue;
			const src = def.parent.source.value;
			if (
				src === "shell" &&
				(def.node.type === "ImportDefaultSpecifier" || def.node.type === "ImportNamespaceSpecifier")
			) {
				return true;
			}
			if (src === "electron" && importedName(def.node) === "shell") {
				return true;
			}
		} else if (def.type === "Variable" && def.node.type === "VariableDeclarator") {
			const { id, init } = def.node;
			if (!init) continue;
			if (id.type === "Identifier" && id.name === variable.name && isShellExpr(init, sourceCode, visited)) {
				return true;
			}
			if (
				id.type === "ObjectPattern" &&
				(isElectronExpr(init, sourceCode, visited) || isGlobalObjectExpr(init, sourceCode)) &&
				patternBindsProperty(id, "shell", variable.name)
			) {
				return true;
			}
			if (
				id.type === "ObjectPattern" &&
				isShellExpr(init, sourceCode, visited) &&
				patternHasRestBinding(id, variable.name)
			) {
				return true;
			}
		} else if (def.type === "Parameter" && isElectronThenCallback(def.node)) {
			const firstParam = def.node.params[0];
			if (firstParam?.type === "ObjectPattern" && patternBindsProperty(firstParam, "shell", variable.name)) {
				return true;
			}
		}
	}

	for (const rhs of assignedRhsForVariable(variable)) {
		if (isShellExpr(rhs, sourceCode, visited)) return true;
	}
	return false;
}

function objectLiteralsOf(node, sourceCode, visited) {
	if (node?.type === "ObjectExpression") return [node];
	if (node?.type !== "Identifier") return [];
	const variable = findVariable(sourceCode.getScope(node), node.name);
	if (!variable || visited.has(variable)) return [];
	visited.add(variable);
	const out = [];
	for (const def of variable.defs) {
		if (def.type !== "Variable" || def.node.type !== "VariableDeclarator") continue;
		const { id, init } = def.node;
		if (id.type === "Identifier" && id.name === variable.name) out.push(...objectLiteralsOf(init, sourceCode, visited));
	}
	for (const rhs of assignedRhsForVariable(variable)) out.push(...objectLiteralsOf(rhs, sourceCode, visited));
	return out;
}

function isObjectLiteralShellMember(node, sourceCode, visited) {
	const name = propertyName(node);
	if (name === null) return false;
	for (const obj of objectLiteralsOf(node.object, sourceCode, new Set())) {
		if (visited.has(obj)) continue;
		visited.add(obj);
		for (const prop of obj.properties) {
			if (prop.type === "Property" && keyName(prop) === name && isShellExpr(prop.value, sourceCode, visited)) {
				return true;
			}
		}
	}
	return false;
}

function isShellExpr(node, sourceCode, visited = new Set()) {
	if (!node) return false;
	if (isRequireCall(node, "shell")) return true;
	if (node.type === "SequenceExpression") {
		return isShellExpr(node.expressions[node.expressions.length - 1], sourceCode, visited);
	}
	if (node.type === "LogicalExpression") {
		return isShellExpr(node.left, sourceCode, visited) || isShellExpr(node.right, sourceCode, visited);
	}
	if (
		node.type === "MemberExpression" &&
		propertyName(node) === "shell" &&
		(isElectronExpr(node.object, sourceCode, visited) || isGlobalObjectExpr(node.object, sourceCode))
	) {
		return true;
	}
	if (node.type === "MemberExpression" && isObjectLiteralShellMember(node, sourceCode, visited)) return true;
	if (node.type === "Identifier") {
		const variable = findVariable(sourceCode.getScope(node), node.name);
		if (node.name === "shell" && (!variable || variable.defs.length === 0)) return true;
		if (!variable) return false;
		return isVariableShell(variable, sourceCode, visited);
	}
	return false;
}

function functionName(fnNode) {
	if (fnNode.id?.name) return fnNode.id.name;
	const { parent } = fnNode;
	if (!parent) return null;
	if (parent.type === "VariableDeclarator" && parent.init === fnNode && parent.id.type === "Identifier") {
		return parent.id.name;
	}
	if (
		(parent.type === "Property" || parent.type === "MethodDefinition" || parent.type === "PropertyDefinition") &&
		parent.value === fnNode
	) {
		return keyName(parent);
	}
	return null;
}

function nearestEnclosingNamedFunction(node) {
	for (let cur = node.parent; cur; cur = cur.parent) {
		if (
			cur.type === "FunctionDeclaration" ||
			cur.type === "FunctionExpression" ||
			cur.type === "ArrowFunctionExpression"
		) {
			const name = functionName(cur);
			if (name) return name;
		}
	}
	return null;
}

function isDirectCallee(node) {
	return node.parent?.type === "CallExpression" && node.parent.callee === node;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
	meta: {
		type: "problem",
		docs: {
			description: "Restrict shell.openExternal access and calls to approved functions (docs/electron-security.md).",
		},
		schema: [
			{
				type: "object",
				properties: {
					allow: {
						type: "array",
						items: {
							type: "object",
							properties: {
								file: { type: "string" },
								functions: {
									type: "array",
									items: { type: "string" },
									uniqueItems: true,
								},
							},
							required: ["file", "functions"],
							additionalProperties: false,
						},
					},
					mainOnly: {
						type: "array",
						items: { type: "string" },
						uniqueItems: true,
					},
				},
				additionalProperties: false,
			},
		],
		messages: {
			disallowed:
				"shell.openExternal is allowed only as a direct call inside approved functions (lh/electron-open-external allow list in eslint.config.mjs). Renderer links must go through openExternalLink; see docs/electron-security.md.",
			ipcReachable:
				"{{name}} opens main-generated URLs only; it must not be reachable from an IPC handler (renderer input). Use openExternalLink, or disable with a reason; see docs/electron-security.md.",
		},
	},
	create(context) {
		const currentFile = repoRelativeFile(context);
		const allow = new Set();
		for (const entry of context.options[0]?.allow ?? []) {
			if (normalizePath(entry.file) === currentFile) {
				for (const fn of entry.functions ?? []) allow.add(fn);
			}
		}

		const mainOnly = new Set(context.options[0]?.mainOnly ?? []);

		const { sourceCode } = context;
		const checkedVariables = new Set();

		function isAllowedUsage(node) {
			if (!isDirectCallee(node)) return false;
			const enclosing = nearestEnclosingNamedFunction(node);
			return Boolean(enclosing && allow.has(enclosing));
		}

		function checkVariableReferences(variable) {
			if (!variable || checkedVariables.has(variable)) return;
			checkedVariables.add(variable);
			for (const ref of variable.references) {
				if (!ref.isRead()) continue;
				if (!isAllowedUsage(ref.identifier)) {
					context.report({ node: ref.identifier, messageId: "disallowed" });
				}
			}
		}

		function checkPatternDestructuring(pattern, init, declaredNode) {
			if (pattern.type !== "ObjectPattern" || !init) return;
			const boundIds = [];
			if (isShellExpr(init, sourceCode)) {
				boundIds.push(...patternBoundIdentifiers(pattern, "openExternal"));
			}
			if (isElectronExpr(init, sourceCode)) {
				boundIds.push(...patternNestedPropertyIdentifiers(pattern, "shell", "openExternal"));
			}
			if (boundIds.length === 0) return;

			if (declaredNode) {
				const vars = sourceCode.getDeclaredVariables(declaredNode);
				for (const id of boundIds) {
					const variable = vars.find((v) => v.identifiers.includes(id)) ?? findVariable(sourceCode.getScope(id), id.name);
					checkVariableReferences(variable);
				}
			} else {
				for (const id of boundIds) {
					checkVariableReferences(findVariable(sourceCode.getScope(id), id.name));
				}
			}
		}

		return {
			"Program:exit"() {
				if (mainOnly.size === 0) return;
				for (const scope of sourceCode.scopeManager.scopes) {
					for (const ref of scope.references) {
						const id = ref.identifier;
						if (!mainOnly.has(id.name) || !ref.isRead() || !isInsideIpcHandler(id)) continue;
						context.report({ node: id, messageId: "ipcReachable", data: { name: id.name } });
					}
				}
			},
			MemberExpression(node) {
				if (propertyName(node) !== "openExternal") return;
				if (!isShellExpr(node.object, sourceCode)) return;
				if (!isAllowedUsage(node)) {
					context.report({ node, messageId: "disallowed" });
				}
			},
			VariableDeclarator(node) {
				checkPatternDestructuring(node.id, node.init, node);
			},
			AssignmentExpression(node) {
				checkPatternDestructuring(node.left, node.right, null);
			},
			ImportDeclaration(node) {
				if (node.source.value !== "shell") return;
				for (const spec of node.specifiers) {
					if (importedName(spec) !== "openExternal") continue;
					for (const variable of sourceCode.getDeclaredVariables(spec)) {
						checkVariableReferences(variable);
					}
				}
			},
		};
	},
};
