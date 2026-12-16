import { describe, expect, it } from "vitest";
import { fieldLabel, i18nProvider } from "./i18nProvider";

describe("field labels", () => {
  it("spells ID in capitals", () => {
    expect(fieldLabel("id", "Id")).toBe("ID");
    expect(fieldLabel("client_id", "Client")).toBe("Client ID");
    expect(fieldLabel("sink.aws_access_key_id", "Sink aws access key")).toBe(
      "Sink aws access key ID",
    );
  });

  it("spells IP, URL and URI in capitals", () => {
    expect(fieldLabel("last_ip", "Last ip")).toBe("Last IP");
    expect(fieldLabel("logo_url", "Logo url")).toBe("Logo URL");
    expect(fieldLabel("initiate_login_uri", "Initiate login uri")).toBe(
      "Initiate login URI",
    );
    expect(fieldLabel("callback_urls", "Callback urls")).toBe("Callback URLs");
  });

  it("leaves other words alone", () => {
    expect(fieldLabel("description", "Description")).toBe("Description");
    expect(fieldLabel("ipsum", "Ipsum")).toBe("Ipsum");
    expect(fieldLabel("identifier", "Identifier")).toBe("Identifier");
    expect(fieldLabel("idle_expires_at", "Idle expires at")).toBe(
      "Idle expires at",
    );
  });

  it("applies to labels ra-core derives from a source", () => {
    expect(
      i18nProvider.translate("resources.clients.fields.id", { _: "Id" }),
    ).toBe("ID");
    expect(
      i18nProvider.translate("resources.logs.fields.client_id", {
        _: "Client",
      }),
    ).toBe("Client ID");
    // An explicit label is not a field key and stays as written.
    expect(i18nProvider.translate("Id", { _: "Id" })).toBe("Id");
  });
});
