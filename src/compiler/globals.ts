// `global.score`: shared variables that need no declaration, export or import. Every name written anywhere in the
// project becomes a "for all sprites" variable (or list); its type is inferred from the values it's given.
import ts from "typescript";
import { REPORT } from "./api";

/** type: a TypeScript type ("number", "string[]", ...) */
export interface GlobalInfo { list: boolean; type: string }

const K = ts.SyntaxKind;
const IDENT = /^[A-Za-z_$][\w$]*$/;
const WRITES_LIST = new Set(["push", "insert", "unshift", "remove", "pop", "shift", "splice"]);
const STR_CALLS = new Set(["String", "answer", "username"]);
const BOOL_CALLS = new Set(["touching", "touchingColor", "keyPressed", "mouseDown"]);

/** `global.name` (for an undeclared `global`), or undefined. */
export const globalName = (e: ts.Node): string | undefined =>
  ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "global" && ts.isIdentifier(e.name) ? e.name.text : undefined;

/** Type of an expression judged from its syntax alone; undefined when it can't be told. */
function guess(e: ts.Expression): string | undefined {
  if (ts.isParenthesizedExpression(e)) return guess(e.expression);
  if (ts.isAsExpression(e)) return typeText(e.type) ?? guess(e.expression);
  if (ts.isNumericLiteral(e)) return "number";
  if (ts.isStringLiteralLike(e) || ts.isTemplateExpression(e)) return "string";
  if (e.kind === K.TrueKeyword || e.kind === K.FalseKeyword) return "boolean";
  if (ts.isArrayLiteralExpression(e)) return `${merge(e.elements.map(guess))}[]`;
  if (ts.isPrefixUnaryExpression(e)) return e.operator === K.ExclamationToken ? "boolean" : "number";
  if (ts.isConditionalExpression(e)) return merge([guess(e.whenTrue), guess(e.whenFalse)]);
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if ([K.MinusToken, K.AsteriskToken, K.SlashToken, K.PercentToken].includes(op)) return "number";
    if (op !== K.PlusToken) return "boolean"; // comparisons, && and ||
    const a = guess(e.left), b = guess(e.right);
    return a === "string" || b === "string" ? "string" : a === "number" && b === "number" ? "number" : undefined;
  }
  if (ts.isCallExpression(e)) {
    const f = e.expression.getText();
    if (STR_CALLS.has(f)) return "string";
    if (BOOL_CALLS.has(f)) return "boolean";
    if (f === "Number" || f.startsWith("Math.") || (REPORT[f] && f !== "valueOf")) return "number";
  }
  return undefined;
}

/** A plain type annotation as text: number, string, boolean, any, or an array of one. */
function typeText(t: ts.TypeNode | undefined): string | undefined {
  const s = t?.getText().replace(/\s/g, "");
  return s && /^(number|string|boolean|any)(\[\])?$/.test(s) ? s : undefined;
}

/** One type for several uses: unknowns are ignored, disagreement (or nothing known) is `any`. */
function merge(types: (string | undefined)[]): string {
  const known = [...new Set(types.filter((t) => t !== undefined))];
  return known.length === 1 ? known[0]! : "any";
}

/** Does the file declare or import its own thing called `global`? */
const ownGlobal = (sf: ts.SourceFile) => sf.statements.some((st) =>
  (ts.isVariableStatement(st) && st.declarationList.declarations.some((d) => d.name.getText() === "global")) ||
  (ts.isImportDeclaration(st) && /\bglobal\b/.test(st.importClause?.getText() ?? "")));

/** Every `global.x` of the project. `json` is the project being built on: without a Stage.ts its own variables stay usable. */
export function findGlobals(sources: Record<string, string>, json?: any): Map<string, GlobalInfo> {
  const declared = new Map<string, string>(); // `export const game = { score: 0 }` is also reachable as global.score
  const scalars = new Map<string, (string | undefined)[]>();
  const items = new Map<string, (string | undefined)[]>();
  const note = (m: typeof scalars, name: string, t: string | undefined) => void m.set(name, [...(m.get(name) ?? []), t]);
  const write = (name: string, t: string | undefined) =>
    t?.endsWith("[]") ? note(items, name, t === "any[]" ? undefined : t.slice(0, -2)) : note(scalars, name, t);

  for (const [file, src] of Object.entries(sources)) {
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.ES5, true);
    if (!file.includes("/"))
      for (const st of sf.statements) {
        if (!ts.isVariableStatement(st) || !(file === "Stage.ts" || st.modifiers?.some((m) => m.kind === K.ExportKeyword))) continue;
        const isConst = (st.declarationList.flags & ts.NodeFlags.Const) !== 0;
        for (const d of st.declarationList.declarations) {
          const add = (n: string, t: string | undefined) => { if (!declared.has(n)) declared.set(n, t ?? "any"); };
          if (d.initializer && ts.isObjectLiteralExpression(d.initializer)) {
            for (const p of d.initializer.properties) if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) add(p.name.text, guess(p.initializer));
          } else if (ts.isIdentifier(d.name) && !(d.initializer && ts.isNewExpression(d.initializer))) {
            const t = typeText(d.type) ?? (d.initializer && guess(d.initializer));
            if (!isConst || t?.endsWith("[]")) add(d.name.text, t);
          }
        }
      }

    const visit = (n: ts.Node): void => {
      const name = globalName(n);
      if (name) {
        const p = n.parent;
        if (ts.isBinaryExpression(p) && p.left === n && p.operatorToken.kind >= K.FirstAssignment && p.operatorToken.kind <= K.LastAssignment) {
          const op = p.operatorToken.kind;
          write(name, op === K.EqualsToken || op === K.PlusEqualsToken ? guess(p.right) : "number");
        } else if ((ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) && (p.operator === K.PlusPlusToken || p.operator === K.MinusMinusToken)) write(name, "number");
        else if (ts.isElementAccessExpression(p) && p.expression === n && ts.isBinaryExpression(p.parent) && p.parent.left === p && p.parent.operatorToken.kind === K.EqualsToken) note(items, name, guess(p.parent.right));
        else if (ts.isPropertyAccessExpression(p) && ts.isCallExpression(p.parent) && p.parent.expression === p && WRITES_LIST.has(p.name.text)) {
          const args = p.parent.arguments;
          const added = p.name.text === "push" || p.name.text === "unshift" ? [...args] : p.name.text === "insert" ? [...args].slice(1) : [];
          note(items, name, added.length ? merge(added.map(guess)) : undefined);
        }
      }
      ts.forEachChild(n, visit);
    };
    if (!ownGlobal(sf)) visit(sf);
  }

  const out = new Map<string, GlobalInfo>();
  const set = (name: string, type: string) => { if (!out.has(name)) out.set(name, { type, list: type.endsWith("[]") }); };
  for (const [n, t] of declared) set(n, t);
  for (const [n, t] of items) set(n, `${merge(t)}[]`);
  for (const [n, t] of scalars) set(n, merge(t));
  if (!sources["Stage.ts"]) {
    const stage = json?.targets.find((t: any) => t.isStage);
    for (const [n] of Object.values(stage?.variables ?? {}) as any) if (IDENT.test(n)) set(n, "any");
    for (const [n] of Object.values(stage?.lists ?? {}) as any) if (IDENT.test(n)) set(n, "any[]");
  }
  return out;
}

/** Typings: adds the project's names to the GlobalVars interface of scratch.d.ts. */
export const globalTypes = (globals: Map<string, GlobalInfo>) =>
  `interface GlobalVars {${[...globals].map(([n, g]) => ` ${n}: ${g.type};`).join("")} }`;
