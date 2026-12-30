import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as authService from '@/services/auth.service';
import { userRepository } from '@/repositories/user.repository';
import { refreshTokenRepository } from '@/repositories/refresh-token.repository';
import { hashRefreshToken, parseRefreshToken } from '@/libs/authTokens';
import { mockPrisma } from '@/../tests/mocks/prisma-client';
import { createTestUser } from '@/../tests/utils/factories';
import { AppError } from '@/middleware/error.middleware';

vi.mock('@/repositories/user.repository');
vi.mock('@/repositories/refresh-token.repository');
vi.mock('@/libs/redis', () => ({
  redisClient: {
    set: vi.fn().mockResolvedValue('OK'),
    getDel: vi.fn().mockResolvedValue(null),
  },
}));

describe('auth.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (fn) => fn(mockPrisma));
  });

  describe('createUser', () => {
    it('creates user successfully', async () => {
      const mockUser = createTestUser({ username: 'newuser', email: 'new@test.com' });
      vi.mocked(userRepository.createUser).mockResolvedValue(mockUser);
      vi.mocked(userRepository.getUserByUsername).mockResolvedValue(null);
      vi.mocked(userRepository.getUserByEmail).mockResolvedValue(null);

      const user = await authService.createUser({
        username: 'newuser',
        email: 'new@test.com',
        password: 'password123',
      });

      expect(user).toEqual(mockUser);
      expect(userRepository.createUser).toHaveBeenCalledWith(
        expect.objectContaining({ username: 'newuser', email: 'new@test.com' })
      );
    });

    it('throws CONFLICT for duplicate username', async () => {
      vi.mocked(userRepository.getUserByUsername).mockResolvedValue(createTestUser());

      await expect(authService.createUser({
        username: 'existing',
        email: 'new@test.com',
        password: 'password123',
      })).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
    });

    it('throws CONFLICT for duplicate email', async () => {
      vi.mocked(userRepository.getUserByUsername).mockResolvedValue(null);
      vi.mocked(userRepository.getUserByEmail).mockResolvedValue(createTestUser());

      await expect(authService.createUser({
        username: 'newuser',
        email: 'existing@test.com',
        password: 'password123',
      })).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
    });
  });

  describe('loginUser', () => {
    it('returns user on valid credentials', async () => {
      const passwordHash = await require('bcrypt').hash('password123', 10);
      const user = createTestUser({ email: 'test@test.com', passwordHash });
      vi.mocked(userRepository.getUserByEmail).mockResolvedValue(user);

      const result = await authService.loginUser({ email: 'test@test.com', password: 'password123' });

      expect(result).toEqual(user);
    });

    it('throws UNAUTHORIZED for non-existent user', async () => {
      vi.mocked(userRepository.getUserByEmail).mockResolvedValue(null);

      await expect(authService.loginUser({ email: 'none@test.com', password: 'password123' }))
        .rejects.toMatchObject({ code: 'UNAUTHORIZED', statusCode: 401 });
    });

    it('throws UNAUTHORIZED for wrong password', async () => {
      const user = createTestUser({ email: 'test@test.com', passwordHash: await require('bcrypt').hash('correct', 10) });
      vi.mocked(userRepository.getUserByEmail).mockResolvedValue(user);

      await expect(authService.loginUser({ email: 'test@test.com', password: 'wrong' }))
        .rejects.toMatchObject({ code: 'UNAUTHORIZED', statusCode: 401 });
    });
  });

  describe('issueAccessToken', () => {
    it('returns valid JWT expiring in 15 minutes', () => {
      const token = authService.issueAccessToken('user-123');
      expect(token).toBeDefined();
      const decoded = require('jsonwebtoken').decode(token);
      expect(decoded).toMatchObject({ userId: 'user-123' });
      expect(decoded.exp - decoded.iat).toBe(15 * 60);
    });

    it('throws if JWT_SECRET not set', async () => {
      vi.resetModules();
      delete process.env.JWT_SECRET;
      const freshAuth = await import('@/services/auth.service');
      
      expect(() => freshAuth.issueAccessToken('user-123')).toThrow('JWT Secret is not defined');
      
      process.env.JWT_SECRET = 'test-secret-key-for-testing-only';
    });
  });

  describe('createSession', () => {
    it('stores only the refresh token hash with a 3 day expiry', async () => {
      const before = Date.now();
      const session = await authService.createSession('user-123');
      const after = Date.now();

      expect(session.refreshToken.startsWith('user-123.')).toBe(true);
      expect(session.refreshMaxAgeMs).toBe(3 * 24 * 60 * 60 * 1000);

      const stored = vi.mocked(refreshTokenRepository.create).mock.calls[0][0];
      expect(stored.tokenHash).toBe(hashRefreshToken(session.refreshToken));
      expect(stored.tokenHash).not.toBe(session.refreshToken);
      expect(stored.userId).toBe('user-123');
      expect(stored.expiresAt.getTime()).toBeGreaterThanOrEqual(before + session.refreshMaxAgeMs);
      expect(stored.expiresAt.getTime()).toBeLessThanOrEqual(after + session.refreshMaxAgeMs);
    });
  });

  describe('rotateRefreshToken', () => {
    it('replaces the token while preserving its absolute expiry', async () => {
      const now = Date.now();
      const rawToken = 'user-123.old-secret';
      const current = {
        tokenHash: hashRefreshToken(rawToken),
        userId: 'user-123',
        expiresAt: new Date(now + 60 * 60 * 1000),
        createdAt: new Date(now - 60 * 60 * 1000),
      };
      vi.mocked(refreshTokenRepository.findByToken).mockResolvedValue(current);
      vi.mocked(refreshTokenRepository.rotate).mockResolvedValue(true);

      const session = await authService.rotateRefreshToken(rawToken);

      expect(session.refreshToken).not.toBe(rawToken);
      expect(session.refreshToken.startsWith('user-123.')).toBe(true);
      expect(session.refreshMaxAgeMs).toBeLessThanOrEqual(60 * 60 * 1000);
      expect(refreshTokenRepository.rotate).toHaveBeenCalledWith({
        oldTokenHash: current.tokenHash,
        userId: current.userId,
        newTokenHash: hashRefreshToken(session.refreshToken),
        expiresAt: current.expiresAt,
        now: expect.any(Date),
      });
    });

    it('deletes and rejects an expired token', async () => {
      const rawToken = 'user-123.expired-secret';
      const current = {
        tokenHash: hashRefreshToken(rawToken),
        userId: 'user-123',
        expiresAt: new Date(Date.now() - 1000),
        createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
      };
      vi.mocked(refreshTokenRepository.findByToken).mockResolvedValue(current);

      await expect(authService.rotateRefreshToken(rawToken))
        .rejects.toMatchObject({ code: 'UNAUTHORIZED', statusCode: 401 });
      expect(refreshTokenRepository.deleteByToken)
        .toHaveBeenCalledWith(current.tokenHash, current.userId);
      expect(refreshTokenRepository.rotate).not.toHaveBeenCalled();
    });

    it('rejects a token consumed by a concurrent refresh', async () => {
      const rawToken = 'user-123.raced-secret';
      const current = {
        tokenHash: hashRefreshToken(rawToken),
        userId: 'user-123',
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        createdAt: new Date(),
      };
      vi.mocked(refreshTokenRepository.findByToken).mockResolvedValue(current);
      vi.mocked(refreshTokenRepository.rotate).mockResolvedValue(false);

      await expect(authService.rotateRefreshToken(rawToken))
        .rejects.toMatchObject({ code: 'UNAUTHORIZED', statusCode: 401 });
    });

    it('rejects malformed tokens', async () => {
      await expect(authService.rotateRefreshToken('not-a-token'))
        .rejects.toMatchObject({ code: 'UNAUTHORIZED', statusCode: 401 });
      expect(refreshTokenRepository.findByToken).not.toHaveBeenCalled();
    });
  });

  describe('invalidateRefreshToken', () => {
    it('deletes the matching database entry', async () => {
      const rawToken = 'user-123.active-secret';
      await authService.invalidateRefreshToken(rawToken);

      expect(refreshTokenRepository.deleteByToken).toHaveBeenCalledWith(
        parseRefreshToken(rawToken)?.tokenHash,
        'user-123',
      );
    });

    it('ignores malformed tokens', async () => {
      await authService.invalidateRefreshToken('not-a-token');
      expect(refreshTokenRepository.deleteByToken).not.toHaveBeenCalled();
    });
  });

  describe('issueWsTicket', () => {
    it('creates ticket in Redis with 10s TTL', async () => {
      const { redisClient } = await import('@/libs/redis');
      const ticket = await authService.issueWsTicket('user-123');
      
      expect(ticket).toMatch(/^[a-f0-9-]+$/);
      expect(redisClient.set).toHaveBeenCalledWith(
        expect.stringMatching(/^ticket:/),
        'user-123',
        expect.objectContaining({ EX: 10 })
      );
    });
  });
});