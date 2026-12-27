/** 우리나라 공휴일. 음력은 브라우저와 Node에 든 단기(dangi) 달력으로 센다. 선거일과 임시공휴일은 미리 알 수 없어 들어 있지 않다. */

const DAY_MS = 86_400_000;
const lunar = new Intl.DateTimeFormat("en-u-ca-dangi", { month: "numeric", day: "numeric", timeZone: "UTC" });

/** 주말과 겹쳐도 대체공휴일이 없는 날 */
const PLAIN = new Set(["1-1", "6-6"]);
/** 토요일이나 일요일과 겹치면 대체공휴일이 생기는 날 */
const SHIFTED = new Set(["3-1", "5-1", "5-5", "7-17", "8-15", "10-3", "10-9", "12-25"]);

/** 1970년 1월 1일부터 센 날짜의 요일 (월 0 … 일 6) */
const weekday = (day: number): number => (day + 3) % 7;

const lunarOf = (day: number): string => {
  const parts = lunar.formatToParts(day * DAY_MS);
  return ["month", "day"].map((type) => parts.find((part) => part.type === type)?.value).join("-");
};

/** 그날이 공휴일인 까닭들과, 다음 평일로 미뤄 쉬는 날 수 */
function rest(day: number): { off: boolean; owed: number } {
  const date = new Date(day * DAY_MS), solar = `${date.getUTCMonth() + 1}-${date.getUTCDate()}`;
  const feast = ["1-1", "8-15"].some((name) => [-1, 0, 1].some((shift) => lunarOf(day + shift) === name));
  const shifted = Number(SHIFTED.has(solar)) + Number(lunarOf(day) === "4-8");
  const count = Number(feast) + shifted + Number(PLAIN.has(solar));
  // 설날과 추석 연휴는 일요일과 겹칠 때만 미룬다
  const clash = (feast && weekday(day) === 6) || (shifted > 0 && weekday(day) >= 5) || (count > 1 && shifted > 0);
  return { off: count > 0, owed: clash ? 1 : 0 };
}

const known = new Map<number, boolean>();
/** day: 한국 날짜를 1970년 1월 1일부터 센 수 */
export function isHoliday(day: number): boolean {
  const seen = known.get(day);
  if (seen !== undefined) return seen;
  let owed = 0, off = false;
  // 대체공휴일은 연휴가 끝난 뒤 첫 평일이라 열흘 전부터 훑으면 된다
  for (let at = day - 10; at <= day; at += 1) {
    const today = rest(at);
    off = today.off;
    owed += today.owed;
    if (!off && owed && weekday(at) < 5) {
      owed -= 1;
      off = true;
    }
  }
  known.set(day, off);
  return off;
}
