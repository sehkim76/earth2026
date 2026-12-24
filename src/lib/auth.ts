import type { NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import KakaoProvider from "next-auth/providers/kakao";

import prisma from "@/lib/prismadb";

const developmentFallbackSecret = "armissionweb-dev-nextauth-secret";

const resolveAuthSecret = (): string => {
  if (process.env.NEXTAUTH_SECRET) {
    return process.env.NEXTAUTH_SECRET;
  }

  if (process.env.AUTH_SECRET) {
    return process.env.AUTH_SECRET;
  }

  return developmentFallbackSecret;
};

export const authOptions: NextAuthOptions = {
  secret: resolveAuthSecret(),
  logger: {
    error(code, metadata) {
      if (code === "JWT_SESSION_ERROR") {
        return;
      }

      console.error("[next-auth][error]", code, metadata);
    },
  },
  session: {
    strategy: "jwt",
    maxAge: 60 * 60 * 24 * 30,
  },
  pages: {
    signIn: "/",
    error: "/",
  },
  // 이름·이메일은 쓰지 않으므로 회원번호만 받는다.
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      authorization: { params: { scope: "openid" } },
      profile: (profile) => ({ id: profile.sub }),
    }),
    KakaoProvider({
      clientId: process.env.KAKAO_CLIENT_ID ?? "",
      clientSecret: process.env.KAKAO_CLIENT_SECRET ?? "",
      profile: (profile) => ({ id: String(profile.id) }),
    }),
  ],
  callbacks: {
    async jwt({ token, account }) {
      if (account) {
        token.social = `${account.provider}:${account.providerAccountId}`;
      }

      // 가입 전에는 userId가 비어 있다. 이름을 정해 계정이 이어지면 다음 확인 때 채워진다.
      if (!token.userId && token.social) {
        const link = await prisma.socialAccount.findUnique({ where: { id: token.social } });
        const user = link && await prisma.missionUser.findUnique({
          where: { userId: link.userId },
          select: { userId: true, nickname: true, ARMissionKey: true },
        });
        if (user) {
          token.userId = user.userId;
          token.nickname = user.nickname;
          token.ARMissionKey = user.ARMissionKey ?? "";
        }
      }

      return token;
    },
    async session({ session, token }) {
      session.user = {
        id: token.userId ?? "",
        name: token.nickname ?? "",
        nickname: token.nickname ?? "",
        ARMissionKey: token.ARMissionKey ?? "",
        social: token.social ?? "",
      };

      return session;
    },
  },
};
