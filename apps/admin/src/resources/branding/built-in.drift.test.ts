import { describe, expect, it } from "vitest";
// The admin doesn't depend on authhero, so the built-in defaults are mirrored
// in built-in.ts. These checks fail when the server's values move.
import brandAssets from "../../../../../packages/authhero/src/routes/brand-assets.ts?raw";
import defaultTheme from "../../../../../packages/authhero/src/constants/defaultTheme.ts?raw";
import {
  BUILT_IN_ASSETS,
  BUILT_IN_PAGE_BACKGROUND_COLOR,
  BUILT_IN_PRIMARY_COLOR,
} from "./built-in";

describe("built-in defaults mirror authhero", () => {
  it("uses the asset paths the server serves", () => {
    for (const path of Object.values(BUILT_IN_ASSETS)) {
      expect(brandAssets).toContain(`"${path}"`);
    }
  });

  it("uses the default theme's primary and page background", () => {
    expect(defaultTheme).toContain(
      `primary_button: "${BUILT_IN_PRIMARY_COLOR}"`,
    );
    expect(defaultTheme).toContain(
      `DEFAULT_PAGE_BACKGROUND_COLOR = "${BUILT_IN_PAGE_BACKGROUND_COLOR}"`,
    );
  });
});
