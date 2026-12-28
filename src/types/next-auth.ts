import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface User {
    /** 이메일 로그인에만 있다. */
    passwordHash?: string;
  }

  interface Session {
    user: DefaultSession["user"] & {
      /** 로그인만 하고 아직 영주를 만들지 않았으면 빈 문자열이다. */
      id: string;
      nickname: string;
      ARMissionKey: string;
      social: string;
    };
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    userId?: string;
    nickname?: string;
    ARMissionKey?: string;
    social?: string;
    /** 이메일로 가입하는 중에만 있다. */
    passwordHash?: string;
  }
}

export {};
