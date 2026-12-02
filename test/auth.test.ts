import { describe, expect, it } from "vitest";
import { verifyGitHubSignature } from "../src/auth";

describe("GitHub webhook signature", () => {
  it("rejects missing signatures and missing secrets", async () => {
    expect(await verifyGitHubSignature("{}", "", "secret")).toBe(false);
    expect(await verifyGitHubSignature("{}", "sha256=abc", "")).toBe(false);
  });
});
