import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { authRouter } from '@/routes/auth.routes';
import { errorHandler } from '@/middleware/error.middleware';
import { hashRefreshToken } from '@/libs/authTokens';
import { mockPrisma } from '@/../tests/mocks/prisma-client';

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/auth', authRouter);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    errorHandler(err, res);
  });
  return app;
}

function getSetCookies(res: request.Response): string[] {
  return (res.headers['set-cookie'] ?? []) as unknown as string[];
}

function findCookie(cookies: string[], name: string): string | undefined {
  return cookies.find((cookie) => cookie.startsWith(`${name}=`));
}

function maxAgeSeconds(cookie: string): number {
  const match = cookie.match(/Max-Age=(\d+)/);
  if (!match) throw new Error(`Missing Max-Age in cookie: ${cookie}`);
  return Number(match[1]);
}

const app = createTestApp();

describe('auth refresh token controller', () => {
  const rawToken = 'user-1.refresh-secret';
  const tokenHash = hashRefreshToken(rawToken);

  beforeEach(() => {
    mockPrisma.$transaction.mockImplementation(async (fn) => fn(mockPrisma));
  });

  describe('POST /api/auth/login', () => {
    it('sets a 15 minute access cookie and a 3 day refresh cookie', async () => {
      const passwordHash = await bcrypt.hash('password123', 4);
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        username: 'user',
        email: 'user@test.com',
        passwordHash,
        emailVerified: true,
        emailVerificationToken: null,
        emailVerificationExpiresAt: null,
        pendingEmail: null,
        avatarUrl: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      mockPrisma.refreshToken.create.mockResolvedValue({});

      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: 'user@test.com', password: 'password123' })
        .expect(200);

      const cookies = getSetCookies(res);
      expect(findCookie(cookies, 'token')).toContain('Max-Age=900');
      const refreshCookie = findCookie(cookies, 'rToken')!;
      expect(refreshCookie).toContain('HttpOnly');
      expect(refreshCookie).toContain('SameSite=Lax');
      expect(refreshCookie).toContain('Path=/api/auth');
      expect(maxAgeSeconds(refreshCookie)).toBe(3 * 24 * 60 * 60);
      expect(res.body).not.toHaveProperty('rToken');
    });
  });

  describe('POST /api/auth/refresh', () => {
    it('rotates the token without extending its expiry and sets both cookies', async () => {
      const now = Date.now();
      const expiresAt = new Date(now + 2 * 24 * 60 * 60 * 1000);
      mockPrisma.refreshToken.findUnique.mockResolvedValue({
        tokenHash,
        userId: 'user-1',
        expiresAt,
        createdAt: new Date(now - 24 * 60 * 60 * 1000),
      });
      mockPrisma.refreshToken.deleteMany.mockResolvedValue({ count: 1 });
      mockPrisma.refreshToken.create.mockResolvedValue({});

      const res = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', `rToken=${rawToken}`)
        .expect(200);

      const cookies = getSetCookies(res);
      const accessCookie = findCookie(cookies, 'token')!;
      const refreshCookie = findCookie(cookies, 'rToken')!;

      expect(accessCookie).toContain('Max-Age=900');
      expect(accessCookie).toContain('HttpOnly');
      expect(accessCookie).toContain('SameSite=Lax');
      expect(refreshCookie).not.toContain(rawToken);
      expect(refreshCookie).toContain('HttpOnly');
      expect(refreshCookie).toContain('Path=/api/auth');
      expect(maxAgeSeconds(refreshCookie)).toBeLessThanOrEqual(2 * 24 * 60 * 60);
      expect(maxAgeSeconds(refreshCookie)).toBeGreaterThan(2 * 24 * 60 * 60 - 10);

      expect(mockPrisma.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: {
          tokenHash,
          userId: 'user-1',
          expiresAt: { gt: expect.any(Date) },
        },
      });
      expect(mockPrisma.refreshToken.create).toHaveBeenCalledWith({
        data: {
          tokenHash: expect.stringMatching(/^[a-f0-9]{64}$/),
          userId: 'user-1',
          expiresAt,
        },
      });
      expect(res.body).not.toHaveProperty('token');
      expect(res.body).not.toHaveProperty('rToken');
    });

    it('rejects an expired token and removes it', async () => {
      mockPrisma.refreshToken.findUnique.mockResolvedValue({
        tokenHash,
        userId: 'user-1',
        expiresAt: new Date(Date.now() - 1000),
        createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
      });
      mockPrisma.refreshToken.deleteMany.mockResolvedValue({ count: 1 });

      const res = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', `rToken=${rawToken}`)
        .expect(401);

      expect(res.body).toMatchObject({ error: 'UNAUTHORIZED' });
      expect(getSetCookies(res)).toHaveLength(0);
      expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it('rejects a missing refresh cookie', async () => {
      const res = await request(app).post('/api/auth/refresh').expect(401);

      expect(res.body).toMatchObject({ error: 'UNAUTHORIZED' });
      expect(mockPrisma.refreshToken.findUnique).not.toHaveBeenCalled();
    });

    it('rejects an unknown refresh token', async () => {
      mockPrisma.refreshToken.findUnique.mockResolvedValue(null);

      const res = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', `rToken=${rawToken}`)
        .expect(401);

      expect(res.body).toMatchObject({ error: 'UNAUTHORIZED' });
      expect(getSetCookies(res)).toHaveLength(0);
    });
  });

  describe('POST /api/auth/logout', () => {
    it('removes the refresh token and clears both cookies', async () => {
      mockPrisma.refreshToken.deleteMany.mockResolvedValue({ count: 1 });

      const res = await request(app)
        .post('/api/auth/logout')
        .set('Cookie', `rToken=${rawToken}`)
        .expect(200);

      expect(mockPrisma.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: { tokenHash, userId: 'user-1' },
      });

      const cookies = getSetCookies(res);
      expect(findCookie(cookies, 'token')).toBeDefined();
      expect(findCookie(cookies, 'rToken')).toBeDefined();
    });
  });
});
