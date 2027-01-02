import { AwsClient } from "aws4fetch";

import { withNamedLock } from "@/lib/territory";

const ALERT_STEP = 10;
const DAY_MS = 24 * 3600_000;
const KST_OFFSET_MS = 9 * 3600_000;

/** 이 서버가 오늘 이미 센 사람. 지도를 켜 둔 동안 DB에 다시 묻지 않게 한다. */
const counted = new Set<string>();
let countedDay = 0;

/**
 * 오늘(한국 시각) 처음 지도를 연 사람이면 세고, 하루 접속자가 10명 늘 때마다 운영자에게 메일을 보낸다.
 * 알림 주소(ALERT_TOPIC_ARN)는 운영에만 있다. 세다가 실패해도 게임은 그대로 이어 간다.
 */
export async function countVisit(userId: string, missionKey: string, now: number = Date.now()): Promise<void> {
  const topic = process.env.ALERT_TOPIC_ARN;
  if (!topic) return;
  const day = Math.floor((now + KST_OFFSET_MS) / DAY_MS);
  if (day !== countedDay) {
    counted.clear();
    countedDay = day;
  }
  if (counted.has(userId)) return;
  try {
    const dayStart = new Date(day * DAY_MS - KST_OFFSET_MS);
    // 한 사람씩 차례로 세어 10번째 사람을 건너뛰거나 두 번 알리지 않는다
    const visitors = await withNamedLock(`daily-visitors:${missionKey}`, async (tx) => {
      const first = await tx.missionUser.updateMany({
        where: { userId, OR: [{ access_time: null }, { access_time: { lt: dayStart } }] },
        data: { access_time: new Date(now) },
      });
      return first.count ? tx.missionUser.count({ where: { ARMissionKey: missionKey, access_time: { gte: dayStart } } }) : 0;
    });
    counted.add(userId);
    if (visitors > 0 && visitors % ALERT_STEP === 0) await sendAlert(topic, `[Tribes] ${visitors} visitors today`, [
      `오늘 Tribes에 접속한 사람이 ${visitors}명이 되었습니다.`,
      "Neon 무료 한도는 하루 약 45명까지로 추정합니다. 30명을 자주 넘으면 Neon Launch 요금제로 바꿔 주세요.",
      "사용량 확인: https://console.neon.tech",
    ].join("\n\n"));
  } catch (error) {
    console.error("[daily-visitors] failed", error);
  }
}

async function sendAlert(topic: string, subject: string, message: string): Promise<void> {
  const region = topic.split(":")[3];
  const aws = new AwsClient({
    accessKeyId: process.env.AWS_ACCESS_KEY_ID!, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!, sessionToken: process.env.AWS_SESSION_TOKEN,
    service: "sns", region, retries: 1,
  });
  const response = await aws.fetch(`https://sns.${region}.amazonaws.com/`, {
    method: "POST",
    // 성 목록이 이 발송을 기다리므로 오래 붙잡지 않는다
    signal: AbortSignal.timeout(3000),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    // SNS 제목은 영문만 받는다
    body: new URLSearchParams({ Action: "Publish", Version: "2010-03-31", TopicArn: topic, Subject: subject, Message: message }).toString(),
  });
  if (!response.ok) throw new Error(`SNS ${response.status} ${(await response.text()).slice(0, 300)}`);
}
