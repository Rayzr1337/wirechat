import { Request, Response } from "express";
import * as authService from "../services/auth.service";
import type { RegisterBody, LoginBody, VerifyEmailQuery } from "../schemas/user.schema";
import { initiateEmailVerification, verifyEmail } from "../services/user.service";
import { AppError } from "../middleware/error.middleware";
import {
  ACCESS_COOKIE_NAME,
  ACCESS_TOKEN_TTL_MS,
  REFRESH_COOKIE_NAME,
} from "../libs/authTokens";

const REFRESH_COOKIE_PATH = "/api/auth";

function cookieOptions(maxAge: number, path: string) {
  return {
    maxAge,
    path,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
  };
}

function setAuthCookies(res: Response, session: authService.SessionTokens) {
  res.cookie(ACCESS_COOKIE_NAME, session.accessToken, cookieOptions(ACCESS_TOKEN_TTL_MS, "/"));
  res.cookie(
    REFRESH_COOKIE_NAME,
    session.refreshToken,
    cookieOptions(session.refreshMaxAgeMs, REFRESH_COOKIE_PATH),
  );
}

function clearAuthCookies(res: Response) {
  res.clearCookie(ACCESS_COOKIE_NAME, cookieOptions(0, "/"));
  res.clearCookie(REFRESH_COOKIE_NAME, cookieOptions(0, REFRESH_COOKIE_PATH));
}

export async function register(req: Request<{}, {}, RegisterBody>, res: Response) {
  const user = await authService.createUser(req.body);

  try {
      await initiateEmailVerification(user.id);
    } catch (err) {
      console.error("Failed to issue verification token for user", user.id, err);
    }

  const session = await authService.createSession(user.id);
  setAuthCookies(res, session);
  res.status(201).json({ id: user.id, username: user.username, email: user.email });
}

export async function login(req: Request<{}, {}, LoginBody>, res: Response) {
  const user = await authService.loginUser(req.body);
  const session = await authService.createSession(user.id);
  setAuthCookies(res, session);
  res.json({ id: user.id, username: user.username, email: user.email });
}

export async function refresh(req: Request, res: Response) {
  const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
  if (typeof rawToken !== "string" || !rawToken) {
    throw new AppError(401, "UNAUTHORIZED", "Invalid or expired refresh token!");
  }

  const session = await authService.rotateRefreshToken(rawToken);
  setAuthCookies(res, session);
  res.json({ message: "Session refreshed." });
}

export async function logout(req: Request, res: Response) {
  const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
  if (typeof rawToken === "string" && rawToken) {
    await authService.invalidateRefreshToken(rawToken);
  }

  clearAuthCookies(res);
  res.json({ message: "Logged out successfully." });
}

export async function getWsTicket(req: Request, res: Response) {
  const ticket = await authService.issueWsTicket(req.user!.userId);
  res.json({ ticket });
}

export async function verifyEmailWithToken(req: Request<{}, {}, {}, VerifyEmailQuery>, res: Response) {
    const { token } = req.query;
    await verifyEmail(token);
    res.json({ message: 'Email verified successfully.' });
}

export async function resendVerification(req: Request, res: Response) {
    const userId = req.user!.userId;
    await initiateEmailVerification(userId);
    res.json({ message: 'Verification email resent.' });
}