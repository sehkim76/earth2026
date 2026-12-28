import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import KakaoProvider from "next-auth/providers/kakao";

import { errorCode } from "@/lib/api-error";
import { checkEmailLogin, EMAIL_PROVIDER, isSamePassword } from "@/lib/email-login";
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
  // 구글·카카오에서는 이름·이메일을 쓰지 않으므로 회원번호만 받는다.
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
    CredentialsProvider({
      id: EMAIL_PROVIDER,
      credentials: { email: {}, password: {}, mode: {} },
      authorize: async (input) => {
        try {
          return await checkEmailLogin(input ?? {});
        } catch (error) {
          throw new Error(errorCode(error, "email-login"));
        }
      },
    }),
  ],
  callbacks: {
    async jwt({ token, account, user: login }) {
      if (account) {
        token.social = `${account.provider}:${account.providerAccountId}`;
        // 로그인 표는 암호화된 쿠키라 화면에서 읽을 수 없다. 영주를 만들 때 이 값을 저장한다.
        token.passwordHash = login?.passwordHash;
      }

      // 가입 전에는 userId가 비어 있다. 이름을 정해 계정이 이어지면 다음 확인 때 채워진다.
      if (!token.userId && token.social) {
        const link = await prisma.socialAccount.findUnique({ where: { id: token.social } });
        const user = link && await prisma.missionUser.findUnique({
          where: { userId: link.userId },
          select: { userId: true, nickname: true, ARMissionKey: true, password: true },
        });
        if (user && (!token.social.startsWith(`${EMAIL_PROVIDER}:`) || isSamePassword(user.password, token.passwordHash))) {
          delete token.passwordHash;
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
