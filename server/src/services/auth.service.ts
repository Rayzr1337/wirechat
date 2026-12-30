import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import crypto from "node:crypto";
import { userRepository } from "../repositories/user.repository";
import { refreshTokenRepository } from "../repositories/refresh-token.repository";
import { AppError } from "../middleware/error.middleware";
import type { RegisterBody, LoginBody } from "../schemas/user.schema";
import { redisClient } from "../libs/redis";
import {
  ACCESS_TOKEN_TTL_MS,
  REFRESH_TOKEN_TTL_MS,
  generateRefreshToken,
  hashRefreshToken,
  parseRefreshToken,
} from "../libs/authTokens";

const secret = process.env.JWT_SECRET;

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  refreshMaxAgeMs: number;
}

export async function createUser(data: RegisterBody) {
  const { username, email, password } = data;

  if (await userRepository.getUserByUsername(username)) {
    throw new AppError(409, "CONFLICT", "Username already in use!");
  }
  if (await userRepository.getUserByEmail(email)) {
    throw new AppError(409, "CONFLICT", "Email already in use!");
  }

  const passwordHash = await bcrypt.hash(password, 10);
  return userRepository.createUser({ username, email, passwordHash });
}

export async function loginUser(data: LoginBody) {
  const { email, password } = data;

  const user = await userRepository.getUserByEmail(email);
  if (!user) throw new AppError(401, "UNAUTHORIZED", "Invalid credentials!");

  const match = await bcrypt.compare(password, user.passwordHash);
  if (!match) throw new AppError(401, "UNAUTHORIZED", "Invalid credentials!");

  return user;
}

export function issueAccessToken(userId: string) {
  if (!secret) throw new Error("JWT Secret is not defined!");
  return jwt.sign({ userId }, secret, { expiresIn: ACCESS_TOKEN_TTL_MS / 1000 });
}

function invalidRefreshToken(): AppError {
  return new AppError(401, "UNAUTHORIZED", "Invalid or expired refresh token!");
}

export async function createSession(userId: string): Promise<SessionTokens> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_MS);
  const refreshToken = generateRefreshToken(userId);
  const accessToken = issueAccessToken(userId);

  await refreshTokenRepository.create({
    tokenHash: hashRefreshToken(refreshToken),
    userId,
    expiresAt,
  });

  return {
    accessToken,
    refreshToken,
    refreshMaxAgeMs: REFRESH_TOKEN_TTL_MS,
  };
}

export async function rotateRefreshToken(rawToken: string): Promise<SessionTokens> {
  const parsed = parseRefreshToken(rawToken);
  if (!parsed) throw invalidRefreshToken();

  const current = await refreshTokenRepository.findByToken(parsed.tokenHash, parsed.userId);
  if (!current) throw invalidRefreshToken();

  const now = new Date();
  const remainingMs = current.expiresAt.getTime() - now.getTime();
  if (remainingMs <= 0) {
    await refreshTokenRepository.deleteByToken(current.tokenHash, current.userId);
    throw invalidRefreshToken();
  }

  const refreshToken = generateRefreshToken(current.userId);
  const accessToken = issueAccessToken(current.userId);
  const rotated = await refreshTokenRepository.rotate({
    oldTokenHash: current.tokenHash,
    userId: current.userId,
    newTokenHash: hashRefreshToken(refreshToken),
    expiresAt: current.expiresAt,
    now,
  });

  if (!rotated) throw invalidRefreshToken();

  return {
    accessToken,
    refreshToken,
    refreshMaxAgeMs: remainingMs,
  };
}

export async function invalidateRefreshToken(rawToken: string): Promise<void> {
  const parsed = parseRefreshToken(rawToken);
  if (!parsed) return;

  await refreshTokenRepository.deleteByToken(parsed.tokenHash, parsed.userId);
}

export async function issueWsTicket(userId: string) {
  const ticket = crypto.randomUUID();
  await redisClient.set(`ticket:${ticket}`, userId, {
    EX: 10
  });

  return ticket;
}