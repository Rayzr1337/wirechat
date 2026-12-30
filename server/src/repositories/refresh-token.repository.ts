import type { PrismaClient, RefreshToken } from "../generated/prisma/client";
import { prisma } from "../libs/prisma";

interface CreateRefreshTokenInput {
  tokenHash: string;
  userId: string;
  expiresAt: Date;
}

interface RotateRefreshTokenInput {
  oldTokenHash: string;
  userId: string;
  newTokenHash: string;
  expiresAt: Date;
  now: Date;
}

export class RefreshTokenRepository {
  async create(data: CreateRefreshTokenInput): Promise<RefreshToken> {
    return prisma.refreshToken.create({ data });
  }

  async findByToken(tokenHash: string, userId: string): Promise<RefreshToken | null> {
    return prisma.refreshToken.findUnique({
      where: { tokenHash_userId: { tokenHash, userId } },
    });
  }

  async deleteByToken(tokenHash: string, userId: string): Promise<number> {
    const result = await prisma.refreshToken.deleteMany({
      where: { tokenHash, userId },
    });
    return result.count;
  }

  async rotate({
    oldTokenHash,
    userId,
    newTokenHash,
    expiresAt,
    now,
  }: RotateRefreshTokenInput): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const txClient = tx as unknown as PrismaClient;
      const consumed = await txClient.refreshToken.deleteMany({
        where: {
          tokenHash: oldTokenHash,
          userId,
          expiresAt: { gt: now },
        },
      });

      if (consumed.count !== 1) return false;

      await txClient.refreshToken.create({
        data: { tokenHash: newTokenHash, userId, expiresAt },
      });
      return true;
    });
  }
}

export const refreshTokenRepository = new RefreshTokenRepository();
