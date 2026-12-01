import { describe, expect, it } from "vitest";
import { logoDataUri } from "../../src/strategies/apple";

describe("apple logoDataUri", () => {
  const svg = decodeURIComponent(
    logoDataUri.replace("data:image/svg+xml,", ""),
  );

  it("has no background shape, so the dark-mode invert leaves only the apple", () => {
    expect(svg).not.toContain('fill="white"');
    expect(svg.match(/<path /g)).toHaveLength(1);
  });

  it("keeps the black apple glyph on a transparent 45x45 canvas", () => {
    expect(svg).toContain('viewBox="0 0 45 45"');
    expect(svg).toContain('fill="none"');
    expect(svg).toContain('fill="black"');
  });
});
