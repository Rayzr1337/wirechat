import crypto from "node:crypto";

export const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000;
export const REFRESH_TOKEN_TTL_MS = 3 * 24 * 60 * 60 * 1000;

export const ACCESS_COOKIE_NAME = "token";
export const REFRESH_COOKIE_NAME = "rToken";

export interface ParsedRefreshToken {
  userId: string;
  tokenHash: string;
}

export function generateRefreshToken(userId: string): string {
  const secret = crypto.randomBytes(32).toString("base64url");
  return `${userId}.${secret}`;
}

export function hashRefreshToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function parseRefreshToken(token: string): ParsedRefreshToken | null {
  const separator = token.indexOf(".");
  if (separator <= 0 || separator !== token.lastIndexOf(".")) return null;

  const userId = token.slice(0, separator);
  const secret = token.slice(separator + 1);
  if (!userId || !secret) return null;

  return { userId, tokenHash: hashRefreshToken(token) };
}
