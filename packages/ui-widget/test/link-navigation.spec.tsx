import { newSpecPage } from "@stencil/core/testing";
import { AuthheroWidget } from "../src/components/authhero-widget/authhero-widget";

async function screenIdFor(href: string) {
  const page = await newSpecPage({
    components: [AuthheroWidget],
    html: "<authhero-widget></authhero-widget>",
  });
  return (page.rootInstance as any).extractScreenIdFromHref(href);
}

describe("screen ids from login links", () => {
  it.each(["/u", "/u2"])("reads them under %s", async (base) => {
    expect(await screenIdFor(`${base}/signup?state=abc`)).toBe("signup");
    expect(await screenIdFor(`${base}/login/identifier?state=abc`)).toBe(
      "identifier",
    );
  });

  it("leaves other links alone", async () => {
    expect(await screenIdFor("/u3/signup")).toBeNull();
    expect(await screenIdFor("/authorize?connection=google")).toBeNull();
    expect(await screenIdFor("/u/widget/authhero-widget.esm.js")).toBeNull();
  });
});
