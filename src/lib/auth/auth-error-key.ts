/**
 * Supabase Auth returns its error messages in English only. Map the
 * stable `code` to a key under `AuthErrors` in the message catalogues.
 */
const KEY_BY_CODE: Record<string, string> = {
  invalid_credentials: "invalidCredentials",
  email_not_confirmed: "emailNotConfirmed",
  email_exists: "alreadyRegistered",
  user_already_exists: "alreadyRegistered",
  email_address_invalid: "invalidEmail",
  email_address_not_authorized: "emailNotAuthorized",
  weak_password: "weakPassword",
  same_password: "samePassword",
  signup_disabled: "signupDisabled",
  email_provider_disabled: "signupDisabled",
  user_banned: "userBanned",
  over_request_rate_limit: "tooManyAttempts",
  over_email_send_rate_limit: "tooManyEmails",
  session_expired: "sessionExpired",
  session_not_found: "sessionExpired",
};

export function authErrorKey(error: { code?: string; name?: string }): string {
  if (error.name === "AuthRetryableFetchError") return "network";
  return (error.code && KEY_BY_CODE[error.code]) || "unknown";
}
