import type { Locator } from "@playwright/test";

/**
 * The texts in `root` whose contrast is below WCAG AA: 4.5, or 3 for large text. It paints every color on
 * a canvas, as the theme uses `oklab` and `color-mix`. Text over a picture or a gradient is measured
 * against the color below that. The name of Kaiba in its header is a logo, which has no minimum.
 */
export function lowContrast(root: Locator): Promise<string[]> {
  return root.evaluate((element) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("No canvas");
    /** `color` over `below`, as it is on the screen. */
    const paint = (color: string, below: readonly number[]) => {
      context.fillStyle = `rgb(${below.join(" ")})`;
      context.fillRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    const luminance = (rgb: readonly number[]) => {
      const [r = 0, g = 0, b = 0] = rgb
        .map((value) => value / 255)
        .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    /** What is on the screen at `start`: its background, and `ink` on top. Each part fades with its `opacity`. */
    const seen = (start: Element, ink?: string) => {
      const parts: CSSStyleDeclaration[] = [];
      for (let part: Element | null = start; part; part = part.parentElement) parts.push(getComputedStyle(part));
      const draw = (index: number, below: number[]): number[] => {
        const style = parts[index];
        if (!style) return ink === undefined ? below : paint(ink, below);
        const full = draw(index - 1, paint(style.backgroundColor, below));
        const opacity = Number(style.opacity);
        return full.map((value, channel) => value * opacity + (below[channel] ?? 0) * (1 - opacity));
      };
      return draw(parts.length - 1, [255, 255, 255]);
    };
    const low: string[] = [];
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const parent = texts.currentNode.parentElement;
      const text = texts.currentNode.textContent?.trim();
      if (!parent || !text || !parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      if (parent.closest("svg, .sr-only, .kaiba-brand-ai, [aria-disabled=true], :disabled")) continue;
      const style = getComputedStyle(parent);
      const [a, b] = [luminance(seen(parent, style.color)), luminance(seen(parent))];
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const size = Number.parseFloat(style.fontSize);
      const isLarge = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      if (ratio < (isLarge ? 3 : 4.5)) low.push(`${ratio.toFixed(2)}: ${text.slice(0, 60)}`);
    }
    return low;
  });
}
