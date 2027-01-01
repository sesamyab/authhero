import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  validatePasswordPolicy,
  getPasswordPolicy,
  type PasswordUserData,
} from "../../src/helpers/password-policy";
import { Bindings } from "../../src/types";

describe("password-policy helper", () => {
  let mockData: Bindings["data"];

  beforeEach(() => {
    mockData = {
      passwords: {
        list: vi.fn(),
      },
      connections: {
        get: vi.fn(),
      },
    } as any;
  });

  describe("validatePasswordPolicy", () => {
    it("should throw on short password", async () => {
      const policy = { password_complexity_options: { min_length: 8 } };
      await expect(
        validatePasswordPolicy(policy, {
          newPassword: "short",
          tenantId: "tenant1",
          userId: "user1",
          data: mockData,
        }),
      ).rejects.toThrow("Password must be at least 8 characters");
    });

    it("should throw on weak password for good policy", async () => {
      const policy = { passwordPolicy: "good" };
      await expect(
        validatePasswordPolicy(policy, {
          newPassword: "weak",
          tenantId: "tenant1",
          userId: "user1",
          data: mockData,
        }),
      ).rejects.toThrow("Password must contain at least one uppercase letter");
    });

    it("should throw on reused password", async () => {
      const policy = { password_history: { enable: true, size: 5 } };
      mockData.passwords.list = vi.fn().mockResolvedValue([
        {
          password: await import("bcryptjs").then((b) => b.hash("oldpass", 10)),
        },
      ]);
      await expect(
        validatePasswordPolicy(policy, {
          newPassword: "oldpass",
          tenantId: "tenant1",
          userId: "user1",
          data: mockData,
        }),
      ).rejects.toThrow("Password was used recently and cannot be reused");
    });

    it("should throw on personal info", async () => {
      const policy = { password_no_personal_info: { enable: true } };
      await expect(
        validatePasswordPolicy(policy, {
          newPassword: "test@example.com",
          tenantId: "tenant1",
          userId: "user1",
          userData: { email: "test@example.com" },
          data: mockData,
        }),
      ).rejects.toThrow("Password cannot contain personal information");
    });

    describe("password_no_personal_info", () => {
      const check = (
        newPassword: string,
        userData: PasswordUserData,
        enable = true,
      ) =>
        validatePasswordPolicy(
          { password_no_personal_info: { enable } },
          {
            newPassword,
            tenantId: "tenant1",
            userId: "user1",
            userData,
            data: mockData,
          },
        );

      it.each<[string, PasswordUserData]>([
        ["Jane.Example1", { name: "Jane Example" }],
        ["MyJANE2024!", { name: "Jane Example" }],
        ["Jane.Example1", { email: "jane@example.com" }],
        ["Xx.jane.doe!1", { email: "jane.doe@example.com" }],
        ["1Janey-rocks!", { nickname: "Janey" }],
        ["jdoe42!Aaaaa", { username: "jdoe42" }],
        ["Jane2024!", { given_name: "Jane" }],
        ["Example2024!", { family_name: "Example" }],
        ["Jane2024!", { user_metadata: { name: "Jane Example" } }],
        ["Jane2024!", { user_metadata: { first: "Jane" } }],
        ["Example2024!", { user_metadata: { last: "Example" } }],
        ["Example2024!", { user_metadata: { last_name: "Example" } }],
        ["Jose2024!", { name: "José" }],
        ["José2024!", { name: "Jose\u0301" }],
        ["Bjorn2024!", { name: "Bjørn Strauß" }],
        ["Strauss2024!", { name: "Bjørn Strauß" }],
        ["Bjørn2024!", { name: "Bjorn" }],
        ["OBrien2024!", { family_name: "O'Brien" }],
        // Three letters: refused as a word of its own.
        ["Ann2024!", { name: "Ann" }],
        ["my-ann-1A", { name: "Ann Li" }],
        ["x!a.b!1A", { username: "a.b" }],
        // Short words, but the whole value is long enough.
        ["Bo Li 2024!", { name: "Bo Li" }],
        ["+46701234567Aa", { username: "+46701234567" }],
        // A whole value counts, also when it is only digits.
        ["Secure10042!", { username: "10042" }],
      ])("refuses %s for %j", async (password, userData) => {
        await expect(check(password, userData)).rejects.toMatchObject({
          code: "password_contains_personal_info",
        });
      });

      it.each<[string, PasswordUserData]>([
        // Too short to say anything about the user.
        ["Library-Boat1!", { name: "Bo Li" }],
        ["Li2024!aaa", { given_name: "Li" }],
        ["Banana2024!", { name: "A", nickname: "a" }],
        ["Banana2024!", { name: "J. A" }],
        // Two characters that take two UTF-16 units each.
        ["\u{20000}\u{20001}Secure1!", { name: "\u{20000}\u{20001}" }],
        // Three letters inside another word.
        ["Super24!", { name: "Per" }],
        ["Wonderful24!", { name: "Jan van der Example" }],
        // Only the part of an email before the @, also in name and username.
        ["Example.com1", { email: "jane@example.com" }],
        ["Welcome.com1", { name: "jane@example.com" }],
        ["Example.com1", { username: "jane@example.com" }],
        // A number on its own.
        ["Sunshine!123", { email: "jane.123@example.com" }],
        // The password is part of the name, not the other way around.
        ["ample1", { name: "Example1" }],
        // Empty and unexpected values.
        ["Banana2024!", { name: "", email: null, user_metadata: null }],
        ["Banana2024!", { name: " ", user_metadata: { name: 2024 } }],
        ["Banana2024!", { user_metadata: { city: "Banana" } }],
      ])("accepts %s for %j", async (password, userData) => {
        await expect(check(password, userData)).resolves.toBeUndefined();
      });

      it("is off unless enabled", async () => {
        await expect(
          check("Jane.Example1", { name: "Jane Example" }, false),
        ).resolves.toBeUndefined();
      });
    });

    it("should throw on dictionary word", async () => {
      const policy = {
        password_dictionary: { enable: true, dictionary: ["password"] },
      };
      await expect(
        validatePasswordPolicy(policy, {
          newPassword: "mypassword",
          tenantId: "tenant1",
          userId: "user1",
          data: mockData,
        }),
      ).rejects.toThrow("Password contains a forbidden word");
    });

    it("should pass valid password", async () => {
      const policy = { password_complexity_options: { min_length: 8 } };
      await expect(
        validatePasswordPolicy(policy, {
          newPassword: "validpassword",
          tenantId: "tenant1",
          userId: "user1",
          data: mockData,
        }),
      ).resolves.toBeUndefined();
    });
  });

  describe("getPasswordPolicy", () => {
    it("should return connection options", async () => {
      mockData.connections.list = vi.fn().mockResolvedValue({
        connections: [
          { name: "connection1", options: { passwordPolicy: "good" } },
        ],
      });
      const policy = await getPasswordPolicy(
        mockData,
        "tenant1",
        "connection1",
      );
      expect(policy).toEqual({ passwordPolicy: "good" });
    });

    it("should return empty object if no connection", async () => {
      mockData.connections.list = vi
        .fn()
        .mockResolvedValue({ connections: [] });
      const policy = await getPasswordPolicy(
        mockData,
        "tenant1",
        "connection1",
      );
      expect(policy).toEqual({});
    });
  });
});
