import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ImpersonationBadge } from "./impersonation";

const details = {
  impersonation: {
    impersonator: { user_id: "auth0|admin", email: "admin@example.com" },
    user: { user_id: "auth0|user" },
  },
};

describe("ImpersonationBadge", () => {
  it("names the impersonator on an entry about the other user", () => {
    render(<ImpersonationBadge record={{ user_id: "auth0|user", details }} />);
    expect(screen.getByText("Impersonated by admin@example.com")).toBeTruthy();
  });

  it("names the other user on an entry about the impersonator", () => {
    render(<ImpersonationBadge record={{ user_id: "auth0|admin", details }} />);
    expect(screen.getByText("Impersonating auth0|user")).toBeTruthy();
  });

  it.each([undefined, null, {}, "cut off", { impersonation: {} }])(
    "shows nothing for details %j",
    (other) => {
      const { container } = render(
        <ImpersonationBadge record={{ user_id: "x", details: other }} />,
      );
      expect(container.innerHTML).toBe("");
    },
  );
});
