// 국가 선포 투표 마감 예약 (EventBridge Scheduler 1회 실행). 서버 전용.
// 주기 Cron은 DB(Neon)를 계속 깨워 컴퓨트가 잠들지 못했다. 마감 시각에만 정산 함수를 부른다.
import { ConflictException, CreateScheduleCommand, SchedulerClient } from "@aws-sdk/client-scheduler";

// 웹 서버는 정산 함수 ARN을 환경 변수로 받고, 정산 함수 자신은 실행 컨텍스트의 ARN을 쓴다.
const FUNCTION_ARN = process.env.NATION_SETTLE_FUNCTION_ARN;
const ROLE_ARN = process.env.NATION_SCHEDULER_ROLE_ARN;
const REGION = process.env.NATION_SCHEDULER_REGION;
/** 마감 직후 정산이 확실히 마감을 지나도록 두는 여유 */
const MARGIN_MS = 60_000;

let client: SchedulerClient | null = null;

/** at() 표현식: UTC 기준 초 단위 (yyyy-mm-ddThh:mm:ss) */
function atExpression(at: number): string {
  return `at(${new Date(at).toISOString().slice(0, 19)})`;
}

/**
 * 선포 마감 시각에 정산 함수를 한 번 부르도록 예약한다. 같은 선포는 한 번만 예약된다.
 * 운영 외 환경(설정 없음)에서는 아무것도 하지 않고, 이때는 /api/nations 조회 때 정산된다.
 */
export async function scheduleDeclarationDeadline(
  declarationId: string,
  deadline: number,
  targetArn: string | undefined = FUNCTION_ARN,
): Promise<void> {
  if (!targetArn || !ROLE_ARN || !REGION) return;
  client ??= new SchedulerClient({ region: REGION });
  const at = Math.max(deadline, Date.now()) + MARGIN_MS;
  try {
    await client.send(new CreateScheduleCommand({
      Name: `nation-vote-${declarationId}`.slice(0, 64),
      ScheduleExpression: atExpression(at),
      ScheduleExpressionTimezone: "UTC",
      FlexibleTimeWindow: { Mode: "OFF" },
      ActionAfterCompletion: "DELETE",
      // 실패 재시도는 짧게: 기본값(24시간·185회)이면 재시도마다 DB를 깨운다. 놓쳐도 조회 때 정산된다.
      Target: {
        Arn: targetArn, RoleArn: ROLE_ARN, Input: JSON.stringify({ declarationId }),
        RetryPolicy: { MaximumRetryAttempts: 2, MaximumEventAgeInSeconds: 3600 },
      },
    }));
  } catch (error) {
    if (error instanceof ConflictException) return;
    throw error;
  }
}
