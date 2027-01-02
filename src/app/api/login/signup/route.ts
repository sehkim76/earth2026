import { getToken } from "next-auth/jwt";
import { NextResponse, type NextRequest } from "next/server";

import { authOptions } from "@/lib/auth";
import { isValidNickname } from "@/lib/auth-claim";
import { EMAIL_PROVIDER, isSamePassword } from "@/lib/email-login";
import { mergeMapUserSettingsIntoData, sanitizeMapUserSettings } from "@/lib/map-settings";
import { DEFAULT_MISSION_KEY } from "@/lib/mission-key";
import { findNicknameOwner } from "@/lib/social-signup";
import { withNamedLock } from "@/lib/territory";

type RequestBody = {
  nickname?: unknown;
  deviceId?: unknown;
  ARMissionKey?: unknown;
  selectedCharacter?: unknown;
  isOver14?: unknown;
};

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** 로그인하고 처음 들어온 사람의 영주를 만들거나, 이 기기의 예전 닉네임 계정을 이어 준다. */
export async function POST(request: NextRequest) {
  try {
    const token = await getToken({ req: request, secret: authOptions.secret });
    const social = token?.social;
    const email = social?.startsWith(`${EMAIL_PROVIDER}:`) ? social.slice(EMAIL_PROVIDER.length + 1) : "";
    const passwordHash = token?.passwordHash;
    if (!social || (email && !passwordHash)) {
      return NextResponse.json({ result: "unauthorized" }, { status: 401 });
    }

    const body = ((await request.json()) ?? {}) as RequestBody;
    const nickname = text(body.nickname);
    const deviceId = text(body.deviceId);
    if (!isValidNickname(nickname)) {
      return NextResponse.json({ result: "invalid" }, { status: 400 });
    }
    // 만 14세 미만의 정보는 모으지 않는다 (개인정보처리방침 9번).
    if (body.isOver14 !== true) {
      return NextResponse.json({ result: "age" }, { status: 400 });
    }

    const result = await withNamedLock([`social:${social}`, `nickname:${nickname}`], async (tx) => {
      // 버튼을 두 번 눌렀거나 다른 창에서 이미 만들었으면 그 계정을 그대로 쓴다.
      const link = await tx.socialAccount.findUnique({ where: { id: social } });
      if (link) {
        if (!email) return "success";
        // 그사이 다른 사람이 같은 이메일로 먼저 가입했으면 그 계정에 이어 주지 않는다.
        const made = await tx.missionUser.findUnique({ where: { userId: link.userId }, select: { password: true } });
        return made && isSamePassword(made.password, passwordHash) ? "success" : "taken";
      }

      const owner = await findNicknameOwner(tx, nickname, deviceId);
      if (owner.result === "duplicate") return "duplicate";

      // 끝난 행사의 키로 들어오면 게임이 없는 지도에 묶이므로 지금 열린 게임으로 보낸다.
      // isTerritoryEnabled는 DB 오류도 닫힘으로 답해 멀쩡한 계정을 옮길 수 있어 직접 묻는다.
      const isOpen = async (key: string): Promise<boolean> =>
        key !== "" && await tx.missionTable.count({ where: { ARMissionKey: key, hasTerritory: true } }) > 0;
      const requested = text(body.ARMissionKey);
      const missionKey = await isOpen(requested) ? requested : DEFAULT_MISSION_KEY;

      let userId: string;
      if (owner.result === "owned") {
        userId = owner.userId;
        const { ARMissionKey } = await tx.missionUser.findUniqueOrThrow({ where: { userId }, select: { ARMissionKey: true } });
        if (!await isOpen(text(ARMissionKey))) {
          await tx.missionUser.update({ where: { userId }, data: { ARMissionKey: missionKey } });
        }
      } else {
        userId = crypto.randomUUID();
        await tx.missionUser.create({
          data: {
            userId,
            password: userId,
            nickname,
            code: "W",
            email: "",
            createdate: new Date(),
            score: 0,
            ARMissionKey: missionKey,
            MainSceneName: "",
            device_id: deviceId,
            Features: "",
            access_time: new Date(),
            location: "",
            edboxModel: "",
            isCMSAdmin: 0,
            is_system_admin: 0,
            SubscriberCode: "",
            // 처음 만들 때만 고른 영주 모델을 저장한다. 이미 있는 계정의 모델은 설정에서 바꾼다.
            data: mergeMapUserSettingsIntoData({
              existingData: null,
              settings: sanitizeMapUserSettings({ selectedCharacter: text(body.selectedCharacter) || null }),
            }),
          },
        });
      }
      if (email) await tx.missionUser.update({ where: { userId }, data: { email, password: passwordHash } });
      await tx.socialAccount.create({ data: { id: social, userId } });
      return "success";
    });

    return NextResponse.json({ result }, { status: result === "success" ? 200 : 409 });
  } catch (error) {
    console.error("[signup] 오류:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
