// Central runtime configuration. Imported first by src/index.ts so the process
// refuses to start with an unsafe configuration instead of failing later.
import "./loadEnv";

export const MIN_JWT_SECRET_LENGTH = 32;

export class ConfigError extends Error {}

function readJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new ConfigError(
      "JWT_SECRET is not set. Generate one with: node -e \"console.log(require('crypto').randomBytes(48).toString('hex'))\""
    );
  }
  if (secret.length < MIN_JWT_SECRET_LENGTH) {
    throw new ConfigError(
      `JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters (got ${secret.length}).`
    );
  }
  return secret;
}

export const isProduction = process.env.NODE_ENV === "production";

let cachedSecret: string | null = null;

/** Validated JWT signing secret. Throws ConfigError when missing or too short. */
export function getJwtSecret(): string {
  if (cachedSecret === null) cachedSecret = readJwtSecret();
  return cachedSecret;
}

/** Called once at startup; throws so the process exits before listening. */
export function assertConfig(): void {
  getJwtSecret();
}
