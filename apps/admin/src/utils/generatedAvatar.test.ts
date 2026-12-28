import { describe, expect, it } from "vitest";
import { getGeneratedAvatarInitials } from "./generatedAvatar";

describe("getGeneratedAvatarInitials", () => {
  it("returns the initials of a generated avatar", () => {
    expect(
      getGeneratedAvatarInitials(
        "https://auth.example.com/avatars/TU.svg?bg=1F77B4",
      ),
    ).toBe("TU");
    expect(
      getGeneratedAvatarInitials(
        "https://auth.example.com/avatars/%C3%85%C3%96.svg?bg=1F77B4",
      ),
    ).toBe("ÅÖ");
  });

  it("ignores real pictures and missing ones", () => {
    expect(
      getGeneratedAvatarInitials("https://example.com/avatars/me.svg"),
    ).toBeUndefined();
    expect(
      getGeneratedAvatarInitials("https://example.com/photo.jpg"),
    ).toBeUndefined();
    expect(getGeneratedAvatarInitials(undefined)).toBeUndefined();
  });
});
