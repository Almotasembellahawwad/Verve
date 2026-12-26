import { clampChroma, formatHex, oklch } from "culori";

// Search in OKLCH, then verify WCAG contrast on the delivered sRGB values.
export type ColorPair = {
  name: string;        // e.g. "headline on background"
  textHex: string;     // e.g. "#F0ECD6"
  bgHex: string;       // e.g. "#141210"
  usage: string;       // e.g. "h1, h2 on primary background"
};

export type ContrastResult = {
  pair: string;
  ratio: number;
  passesAA: boolean;   // 4.5:1 for normal text
  passesAAA: boolean;  // 7:1
  fixedTextHex: string | null;  // null if no fix needed
  originalTextHex: string;
};

export type ContrastFixReport = {
  checked: ContrastResult[];
  fixesApplied: number;
  allPass: boolean;
};

// ── Hex helpers ───────────────────────────────────────────────────────────────

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const full = clean.length === 3
    ? clean.split("").map((c) => c + c).join("")
    : clean;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// WCAG 2.1 relative luminance
function relativeLuminance(r: number, g: number, b: number): number {
  const lin = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(hex1: string, hex2: string): number {
  const l1 = relativeLuminance(...hexToRgb(hex1));
  const l2 = relativeLuminance(...hexToRgb(hex2));
  const [lighter, darker] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (lighter + 0.05) / (darker + 0.05);
}

export function enforceContrast(pairs: ColorPair[]): ContrastFixReport {
  const checked: ContrastResult[] = [];
  let fixesApplied = 0;

  for (const pair of pairs) {
    // Capture BEFORE any mutation
    const originalTextHex = pair.textHex;
    const ratioBefore     = contrastRatio(pair.textHex, pair.bgHex);
    const passesAABefore  = ratioBefore >= 4.5;
    const fixedTextHex    = findClosestColorPassingAll(pair.textHex, [pair.bgHex]);

    let finalPassesAA = passesAABefore;

    if (fixedTextHex) {
      fixesApplied++;
      pair.textHex  = fixedTextHex;
      // Recalculate ratio with the fixed color for accurate allPass evaluation
      const fixedRatio = contrastRatio(fixedTextHex, pair.bgHex);
      finalPassesAA    = fixedRatio >= 4.5;
    }

    checked.push({
      pair:            pair.name,
      ratio:           Math.round(contrastRatio(pair.textHex, pair.bgHex) * 100) / 100,
      passesAA:        finalPassesAA,
      passesAAA:       contrastRatio(pair.textHex, pair.bgHex) >= 7,
      fixedTextHex,
      originalTextHex, // ← now correctly the PRE-fix value
    });
  }

  return {
    checked,
    fixesApplied,
    allPass: checked.length > 0 && checked.every((c) => c.passesAA),
  };
}

function findClosestColorPassingAll(textHex: string, backgrounds: string[], targetRatio = 4.5): string | null {
  if (backgrounds.every((bg) => contrastRatio(textHex, bg) >= targetRatio)) return null;

  const source = oklch(textHex);
  if (!source) return null;
  let closest: { hex: string; distance: number } | null = null;

  // Search both directions once, then apply one stable replacement to every
  // usage of the text token. This avoids contradictory per-background fixes.
  for (let step = 0; step <= 200; step++) {
    const lightness = step / 200;
    const candidate = formatHex(clampChroma({ ...source, l: lightness }, "oklch"));
    if (!backgrounds.every((bg) => contrastRatio(candidate, bg) >= targetRatio)) continue;
    const distance = Math.abs(lightness - source.l);
    if (!closest || distance < closest.distance) closest = { hex: candidate, distance };
  }

  return closest?.hex ?? null;
}

/**
 * Extract color pairs from a DesignPlan and fix them.
 * Returns the updated palette and a contrast report.
 */
export function fixPaletteContrast(
  palette: { name: string; hex: string; role: string }[]
): { fixedPalette: typeof palette; report: ContrastFixReport } {
  if (palette.length === 0) {
    return {
      fixedPalette: palette,
      report: { checked: [], fixesApplied: 0, allPass: false },
    };
  }

  // Find background colors (by role naming convention)
  const bgColors = palette.filter((c) =>
    /background|bg|base|surface|dark|light/i.test(c.role)
  );
  const textColors = palette.filter((c) =>
    /text|heading|body|copy|title|foreground|content/i.test(c.role)
  );

  // If no clear bg/text split, use darkest as bg and lightest as text
  const sortedByLum = [...palette].sort((a, b) => {
    const la = relativeLuminance(...hexToRgb(a.hex));
    const lb = relativeLuminance(...hexToRgb(b.hex));
    return la - lb;
  });

  const actualBg = bgColors.length > 0 ? bgColors : [sortedByLum[0]!];
  const actualText = textColors.length > 0 ? textColors : [sortedByLum[sortedByLum.length - 1]!];

  const replacements = new Map<typeof palette[number], string>();
  for (const text of actualText) {
    const backgrounds = actualBg.filter((bg) => bg !== text).map((bg) => bg.hex);
    if (backgrounds.length === 0) continue;
    const fixed = findClosestColorPassingAll(text.hex, backgrounds);
    if (fixed) replacements.set(text, fixed);
  }

  const fixedPalette = palette.map((color) => {
    const replacement = replacements.get(color);
    return replacement ? { ...color, hex: replacement } : color;
  });

  const checked: ContrastResult[] = [];
  for (const bg of actualBg) {
    for (const text of actualText) {
      if (bg === text) continue;
      const finalTextHex = replacements.get(text) ?? text.hex;
      const finalBgHex = replacements.get(bg) ?? bg.hex;
      const ratio = contrastRatio(finalTextHex, finalBgHex);
      checked.push({
        pair: `${text.name} on ${bg.name}`,
        ratio: Math.round(ratio * 100) / 100,
        passesAA: ratio >= 4.5,
        passesAAA: ratio >= 7,
        fixedTextHex: finalTextHex !== text.hex ? finalTextHex : null,
        originalTextHex: text.hex,
      });
    }
  }

  const report: ContrastFixReport = {
    checked,
    fixesApplied: replacements.size,
    allPass: checked.length > 0 && checked.every((check) => check.passesAA),
  };

  return { fixedPalette, report };
}
