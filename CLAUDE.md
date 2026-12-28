# Tribes (earth2026) - Claude 개발 가이드

## 프로젝트 개요

Tribes(https://tribes.oceanwalk.kr)는 실제 지도 위에서 하는 영토 게임입니다. 구글·카카오·이메일로 로그인해 영주를 만들고, 성을 짓고, 자원을 모으고, 부대를 보내 싸우고, 나라를 세웁니다. 게임은 `MissionTable.hasTerritory`가 켜진 미션(`ARMissionKey`)에서만 열립니다. 기본 키는 `FIRST_TRIBES`입니다(`src/lib/mission-key.ts`).

휴대전화의 실제 위치(GPS)는 쓰지 않습니다. 지도의 위치는 모두 게임 속 위치입니다.

## 기술 스택

- **Next.js 16** (App Router, React Compiler), **React 19**, **TypeScript** strict, **Tailwind CSS v4**
- **PostgreSQL**(Neon, 싱가포르) + **Prisma 6**. 생성 코드는 `src/generated/prisma`
- **next-auth 4** (JWT 30일, 구글·카카오·이메일). 구글·카카오는 회원번호만 저장, 이메일은 `src/lib/email-login.ts`
- 지도 **Leaflet**, 전투·성 내부 **three.js**
- 배포 **SST 3** + OpenNext (AWS Lambda Node 22)

정확한 버전은 `package.json`을 봅니다.

## 구조

```
src/app/                 페이지: / (로그인·가입), /map (게임), /battle, /privacy, *-demo
src/app/api/             API 라우트
  units, castles, city   부대, 성, 성 내정
  nations, diplomacy     국가 선포, 외교
  auto-battle, encounters, battle   전투
  account, login, auth   탈퇴, 가입, 로그인
src/components/
  CurrentLocationMap.tsx 지도 화면 전체
  territory/             부대·성·국가 창 (TerritoryUI.tsx가 중심)
  city/, battle/         성 내부, 전투 화면
  ui/game-ui.tsx         게임 공용 버튼·창 부품. 새 화면은 이것부터 쓴다
src/lib/                 서버·클라이언트 규칙. territory.ts(성·잠금), units.ts, city.ts, nations.ts
scripts/                 지도 자료 굽기, 운영 도구
prisma/schema.prisma     DB 구조. 운영에 적용한 SQL은 prisma/migrations
docs/                    게임 규칙 설명
site/                    oceanwalk.kr 소개 페이지 (정적 파일, Next.js와 따로)
```

`ARMissionUserScore`, `LockTable` 같은 표는 예전 행사 앱의 것입니다.

## 명령어

```bash
npm run dev      # http://localhost:8798
npm run build
npm run lint
npx tsc --noEmit
npm test
npx prisma generate
```

배포는 요청받았을 때만 합니다.

```bash
NEXT_PUBLIC_SST_AWS_PROFILE=sehkim76 npx sst deploy --stage production
```

## 꼭 지킬 것

- **Git**: 항상 `main`에서 작업합니다. 별도 브랜치를 만들지 않습니다. 커밋·push·배포는 요청받았을 때만 합니다.
- **비밀값**: `.env` 파일은 커밋하지 않습니다.
- **운영 DB**: 개발 서버가 운영 DB에 연결되어 있을 수 있습니다. 확인할 때 자료를 바꾸지 않습니다. `prisma db push`와 표 구조 변경은 허락을 받고 합니다.
- **Prisma 생성 코드**: `src/generated/prisma/`는 직접 고치지 않고 `npx prisma generate`로만 바꿉니다.
- **테스트**: `tests/`에 Node 기본 테스트가 있고 `npm test`로 돌립니다. 요청이 없으면 테스트를 추가하지 않습니다.

## 서버 규칙

- 게임 API는 `requireSessionUserId()`와 `resolveTerritoryContext()`로 시작합니다.
- 화면이 보낸 위치·시간·수량은 믿지 않고 서버에서 다시 계산합니다.
- 저장은 `withNamedLock` 안에서 합니다. 잠금 순서는 국가 선포 → `unit:` → `castle:` → `city:` → `castle-create:` 입니다. 순서를 바꾸면 서로 기다리다 멈춥니다.
- 이용자 자료를 담는 표를 새로 만들면 `src/lib/account-deletion.ts`에도 넣어 탈퇴할 때 지워지게 합니다. 모으는 정보가 바뀌면 `src/app/privacy/page.tsx`도 고칩니다.
- 실패만 `console.error`로 남깁니다.

## 코딩 규칙

- 함수의 매개변수와 반환값에 타입을 적습니다. `any` 대신 `unknown`을 씁니다.
- 큰따옴표와 `@/` 경로를 씁니다. 가져오기 순서는 React → 외부 → 내부입니다.
- 새 파일은 kebab-case, 컴포넌트는 PascalCase, 상수는 SCREAMING_SNAKE_CASE로 짓습니다.
- 클래스 이름은 `cn()`으로 합칩니다.
- three.js 자원은 화면을 닫을 때 정리합니다.
