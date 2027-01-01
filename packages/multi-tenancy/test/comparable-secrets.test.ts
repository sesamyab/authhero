import { describe, expect, it } from "vitest";
import {
  encryptFieldWithRing,
  loadEncryptionKey,
  type KeyRing,
} from "authhero";
import { withComparableSecrets } from "../src/rollout/ciphertext";

const loadKey = (byte: number) =>
  loadEncryptionKey(Buffer.alloc(32, byte).toString("base64"));

describe("withComparableSecrets", () => {
  it("compares opened secrets by value and key id, and by nothing else", async () => {
    const key = await loadKey(1);
    const ring: KeyRing = { default: key, keys: { k1: key, k2: key } };
    const comparable = async (value: unknown) =>
      JSON.stringify(await withComparableSecrets({ token: value }, ring));

    const sealed = await encryptFieldWithRing("s", ring, "k1");
    const again = await encryptFieldWithRing("s", ring, "k1");
    expect(again).not.toBe(sealed);
    expect(await comparable(again)).toBe(await comparable(sealed));

    const others: unknown[] = [
      await encryptFieldWithRing("s", ring, "k2"),
      await encryptFieldWithRing("other", ring, "k1"),
      "s",
      { keyId: "k1", secret: "s" },
      ["k1", "s"],
      'opened:["k1","s"]',
    ];
    for (const other of others) {
      expect(await comparable(other)).not.toBe(await comparable(sealed));
    }
  });
});
