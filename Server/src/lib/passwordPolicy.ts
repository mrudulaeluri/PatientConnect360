// Server-side copy of the password rules in Client/web/src/utils/validation.ts.
// The client check is a convenience; this one is the enforcement point.
export const MIN_PASSWORD_LENGTH = 10;

export function passwordPolicyErrors(password: unknown): string[] {
  if (typeof password !== "string") return ["Password is required"];
  const errors: string[] = [];
  if (password.length < MIN_PASSWORD_LENGTH) {
    errors.push(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long`);
  }
  if (password.length > 128) errors.push("Password must be at most 128 characters long");
  if (!/[A-Z]/.test(password)) errors.push("Password must contain at least one capital letter");
  if (!/[a-z]/.test(password)) errors.push("Password must contain at least one lowercase letter");
  if (!/[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(password)) {
    errors.push("Password must contain at least one special character");
  }
  return errors;
}
