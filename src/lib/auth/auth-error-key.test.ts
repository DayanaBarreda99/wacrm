import { describe, expect, it } from "vitest";
import messages from "../../../messages/es.json";
import { authErrorKey } from "./auth-error-key";

describe("authErrorKey", () => {
  it.each([
    [{ code: "invalid_credentials" }, "invalidCredentials"],
    [{ code: "over_email_send_rate_limit" }, "tooManyEmails"],
    [{ name: "AuthRetryableFetchError" }, "network"],
    [{ code: "something_new" }, "unknown"],
    [{}, "unknown"],
  ])("maps %o to a translated message", (error, key) => {
    expect(authErrorKey(error)).toBe(key);
    expect(messages.AuthErrors).toHaveProperty(key);
  });
});
