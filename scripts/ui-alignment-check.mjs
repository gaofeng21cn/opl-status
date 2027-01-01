import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walkFiles(dir, ext, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, ext, out);
    else if (entry.isFile() && entry.name.endsWith(ext)) out.push(full);
  }
  return out;
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function parseCssBlocks(rawCss) {
  const css = stripCssComments(rawCss);
  const blocks = [];
  const stack = [];
  let tokenStart = 0;

  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === "{") {
      const prelude = css.slice(tokenStart, i).trim();
      const startLine = lineNumberAt(css, tokenStart);
      stack.push({ prelude, bodyStart: i + 1, startLine, hasChildBlocks: false });
      if (stack.length >= 2) {
        stack[stack.length - 2].hasChildBlocks = true;
      }
      tokenStart = i + 1;
    } else if (ch === "}") {
      const frame = stack.pop();
      if (frame) {
        const body = css.slice(frame.bodyStart, i);
        const ancestors = stack.map((s) => s.prelude);
        blocks.push({
          prelude: frame.prelude,
          body,
          startLine: frame.startLine,
          hasChildBlocks: frame.hasChildBlocks,
          ancestors,
        });
      }
      tokenStart = i + 1;
    }
  }
  return blocks;
}

const cssFiles = [
  ...walkFiles(path.join(rootDir, "web", "styles"), ".css"),
  ...walkFiles(path.join(rootDir, "factory-3d", "src"), ".css"),
  ...walkFiles(path.join(rootDir, "factory-pixel", "src"), ".css"),
];

const tsFiles = walkFiles(path.join(rootDir, "web"), ".ts");

const violations = [];
const subgridCards = [];

for (const absFile of cssFiles) {
  const relFile = path.relative(rootDir, absFile).replaceAll(path.sep, "/");
  const raw = fs.readFileSync(absFile, "utf8");
  const clean = stripCssComments(raw);
  const blocks = parseCssBlocks(raw);

  // 1. Check subgrid leaf rule blocks
  for (const blk of blocks) {
    if (blk.hasChildBlocks) continue;
    if (!/grid-template-rows\s*:\s*subgrid\b/.test(blk.body)) continue;

    const inSupports = blk.ancestors.some((a) => /@supports\s*\([^)]*grid-template-rows\s*:\s*subgrid/i.test(a));
    if (!inSupports) {
      violations.push({
        file: relFile,
        line: blk.startLine,
        rule: "subgrid_requires_supports_guard",
        selector: blk.prelude,
        detail: "Every grid-template-rows: subgrid rule must be wrapped in @supports (grid-template-rows: subgrid).",
      });
    }

    if (!/grid-template-columns\s*:\s*minmax\(\s*0\s*,\s*1fr\s*\)/.test(blk.body)) {
      violations.push({
        file: relFile,
        line: blk.startLine,
        rule: "subgrid_requires_minmax_column_clamp",
        selector: blk.prelude,
        detail: "Subgrid cards must declare grid-template-columns: minmax(0, 1fr) to prevent nowrap child expansion.",
      });
    }

    const spanMatch = /grid-row\s*:\s*span\s+(\d+)\b/.exec(blk.body);
    if (!spanMatch || Number(spanMatch[1]) < 2) {
      violations.push({
        file: relFile,
        line: blk.startLine,
        rule: "subgrid_requires_explicit_row_span",
        selector: blk.prelude,
        detail: "Subgrid cards must declare an explicit grid-row: span N (N >= 2).",
      });
    }

    const alignMatch = /align-items\s*:\s*([a-z-]+)\b/.exec(blk.body);
    if (!alignMatch || alignMatch[1] !== "start") {
      violations.push({
        file: relFile,
        line: blk.startLine,
        rule: "subgrid_requires_align_items_start",
        selector: blk.prelude,
        detail: `Subgrid cards must declare align-items: start (found: ${alignMatch ? alignMatch[1] : "missing"}) so multi-line slots never drift vertically.`,
      });
    }

    if (/\bcontainer(?:-type)?\s*:/.test(blk.body)) {
      violations.push({
        file: relFile,
        line: blk.startLine,
        rule: "subgrid_forbids_layout_containment",
        selector: blk.prelude,
        detail: "Never set container / container-type on a subgrid card (W3C CSS Grid 2 containment disables subgrid track sharing).",
      });
    }

    if (spanMatch) {
      subgridCards.push({
        file: relFile,
        line: blk.startLine,
        selector: blk.prelude.replace(/\s+/g, " ").trim(),
        span: Number(spanMatch[1]),
      });
    }
  }

  // 2. Also ensure base card rules matching subgrid selectors never set container-type on the card itself
  const fileSubgridSelectors = new Set(
    subgridCards.filter((c) => c.file === relFile).map((c) => c.selector),
  );
  for (const blk of blocks) {
    if (blk.hasChildBlocks) continue;
    const normSel = blk.prelude.replace(/\s+/g, " ").trim();
    if (fileSubgridSelectors.has(normSel) && /\bcontainer(?:-type)?\s*:/.test(blk.body)) {
      violations.push({
        file: relFile,
        line: blk.startLine,
        rule: "subgrid_base_rule_forbids_containment",
        selector: normSel,
        detail: "Base rule of a subgrid card must not declare container / container-type; move container query to an inner slot.",
      });
    }
  }

  // 3. Check 320px-safe repeat(auto-fit|auto-fill, minmax(...))
  const autoGridRe = /repeat\(\s*auto-(?:fit|fill)\s*,\s*minmax\(\s*(\d+px)\b/g;
  let m;
  while ((m = autoGridRe.exec(clean)) !== null) {
    violations.push({
      file: relFile,
      line: lineNumberAt(clean, m.index),
      rule: "auto_grid_requires_320px_min_clamp",
      detail: `Unclamped ${m[0]} found; wrap minimum track width in min(${m[1]}, 100%) for 320px mobile safety.`,
    });
  }
}

// 4. Design token & global chrome invariants
const tokensCss = fs.readFileSync(path.join(rootDir, "web", "styles", "tokens.css"), "utf8");
for (const reqToken of [
  "--ui-h-pill:",
  "--ui-h-btn-sm:",
  "--ui-h-nav:",
  "--ui-h-btn:",
  "--ui-h-tab:",
  "--ui-h-input:",
  "--ui-h-deck-bar:",
  "--ac-glass-highlight:",
  "--ac-card-shadow-elevated:",
]) {
  if (!tokensCss.includes(reqToken)) {
    violations.push({
      file: "web/styles/tokens.css",
      line: 1,
      rule: "missing_canonical_ui_token",
      detail: `Missing required canonical UI token ${reqToken} in tokens.css.`,
    });
  }
}

const chromeCss = stripCssComments(fs.readFileSync(path.join(rootDir, "web", "styles", "chrome.css"), "utf8"));
if (/body\.is-wide-view\s+\.topbar\b/.test(chromeCss) || !/\.topbar\s*\{[^}]*max-width\s*:\s*1460px/.test(chromeCss)) {
  violations.push({
    file: "web/styles/chrome.css",
    line: 1,
    rule: "topbar_unified_max_width",
    detail: ".topbar must use a unified max-width: 1460px across all routes to prevent 1440px wrapping and route-switch horizontal jump.",
  });
}
if (!/\.nav-link\s*\{[^}]*min-height\s*:\s*var\(--ui-h-nav/.test(chromeCss)) {
  violations.push({
    file: "web/styles/chrome.css",
    line: 1,
    rule: "topbar_nav_link_uniform_height",
    detail: ".nav-link must enforce min-height: var(--ui-h-nav, 32px) so anchor, dropdown button, and icon triggers have 0.00px height delta.",
  });
}

// 5. Ban inline grid-template-columns inside web/**/*.ts templates (defeats responsive @media queries)
for (const absTs of tsFiles) {
  const relTs = path.relative(rootDir, absTs).replaceAll(path.sep, "/");
  const src = fs.readFileSync(absTs, "utf8");
  const inlineGridRe = /style="[^"]*grid-template-columns\s*:/g;
  let m;
  while ((m = inlineGridRe.exec(src)) !== null) {
    violations.push({
      file: relTs,
      line: lineNumberAt(src, m.index),
      rule: "forbid_inline_grid_template_columns",
      detail: `Inline ${m[0]}... overrides responsive @media breakpoints; move grid columns to a stylesheet class.`,
    });
  }
}

if (violations.length > 0) {
  console.error("UI alignment static contract FAILED:", JSON.stringify(violations, null, 2));
  process.exit(1);
}

console.log(
  JSON.stringify({
    ok: true,
    checkedCssFiles: cssFiles.length,
    checkedTsFiles: tsFiles.length,
    subgridCardCount: subgridCards.length,
    subgridCards,
    violations: 0,
  }),
);
