/**
 * SU-1 / UX-1 (owner + client, 2026-11-26): the «ل.ل.» display toggle moved from the global header (App.tsx) to the
 * Sell screen, beside the cart total. Display only: same component, same testid, same F8 refusal path.
 *
 * Placement is asserted on the PARSED code (TypeScript AST), not on text: a comment that mentions the component
 * must not satisfy or break these checks.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "../../src/renderer/i18n";
import { DisplayCurrencyToggle, LbpDisplayProvider } from "../../src/renderer/lbpDisplay";

const ROOT = join(__dirname, "..", "..");

/** Every JSX usage of `tag`, each with the className values of its JSX ancestors (innermost first). */
function jsxUsages(file: string, tag: string): Array<{ readonly ancestorsClassNames: string[] }> {
  const text = readFileSync(join(ROOT, file), "utf8");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: Array<{ ancestorsClassNames: string[] }> = [];
  const classNameOf = (attrs: ts.JsxAttributes): string | null => {
    for (const p of attrs.properties) {
      if (ts.isJsxAttribute(p) && p.name.getText(sf) === "className" && p.initializer && ts.isStringLiteral(p.initializer)) {
        return p.initializer.text;
      }
    }
    return null;
  };
  const visit = (node: ts.Node) => {
    const opening = ts.isJsxSelfClosingElement(node) ? node : ts.isJsxElement(node) ? node.openingElement : null;
    if (opening && opening.tagName.getText(sf) === tag) {
      const names: string[] = [];
      for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
        if (ts.isJsxElement(p)) {
          const c = classNameOf(p.openingElement.attributes);
          if (c) names.push(c);
        }
      }
      found.push({ ancestorsClassNames: names });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe("SU-1 — the ل.ل. toggle lives on the Sell screen, not in the header", () => {
  it("the global header (App.tsx) no longer renders the toggle", () => {
    expect(jsxUsages("src/renderer/App.tsx", "DisplayCurrencyToggle")).toHaveLength(0);
  });

  it("the Sell screen renders it exactly once, inside the cart foot beside the total", () => {
    const uses = jsxUsages("src/renderer/screens/SellScreen.tsx", "DisplayCurrencyToggle");
    expect(uses).toHaveLength(1);
    expect(uses[0]!.ancestorsClassNames[0]).toBe("cart-display-currency");
    expect(uses[0]!.ancestorsClassNames).toContain("cart-foot");
  });

  it("no other renderer file renders the toggle (one place to find it)", () => {
    for (const f of ["src/renderer/screens/ToolsScreen.tsx", "src/renderer/screens/TodayScreen.tsx", "src/renderer/screens/HistoryScreen.tsx"]) {
      expect(jsxUsages(f, "DisplayCurrencyToggle"), f).toHaveLength(0);
    }
  });

  it("still guards the flip with the app-modal owner check the header used", () => {
    const text = readFileSync(join(ROOT, "src/renderer/screens/SellScreen.tsx"), "utf8");
    expect(text).toMatch(/<DisplayCurrencyToggle beforeChange=\{\(\) => appModalOwner\(\) === null\} \/>/);
  });
});

describe("SU-1 — the toggle itself is unchanged (display only)", () => {
  const render = (node: ReturnType<typeof createElement>) =>
    renderToStaticMarkup(createElement(I18nProvider, null, createElement(LbpDisplayProvider, null, node)));

  it("renders the same testid, starting on USD with no saved preference", () => {
    const html = render(createElement(DisplayCurrencyToggle, {}));
    expect(html).toContain('data-testid="display-currency-toggle"');
    expect(html).toContain('data-display-currency="USD"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).not.toContain("display-currency-error");
  });

  it("outside the provider (a harness rendering one screen) it renders nothing", () => {
    expect(renderToStaticMarkup(createElement(I18nProvider, null, createElement(DisplayCurrencyToggle, {})))).toBe("");
  });
});
