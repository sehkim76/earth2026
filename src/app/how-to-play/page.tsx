import type { ReactElement, ReactNode } from "react";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";

import {
  BUILDINGS,
  GATHER_MAX_DISTANCE_M,
  HUNT_FOOD,
  MAX_BUILDING_LEVEL,
  MAX_TECH_LEVEL,
  MAX_WORKER_PARTIES,
  TECHS,
  gatherLoad,
  storageCap,
  type BuildingCategory,
} from "@/lib/city";

// 로그인 없이 읽는 게임 안내. 숫자는 되도록 규칙 코드(@/lib/city)에서 가져와 게임과 어긋나지 않게 한다.

export const metadata: Metadata = {
  title: "게임 방법 | Tribes 영토전 가이드",
  description: "Tribes의 성 짓기, 자원 모으기, 건물과 연구, 병종 상성, 공성전, 요새와 항구, 국가와 외교를 처음 하는 영주에게 차근차근 알려 드립니다.",
};

const contents = [
  { id: "start", title: "처음 30분" },
  { id: "resources", title: "자원과 일꾼" },
  { id: "buildings", title: "건물과 연구" },
  { id: "troops", title: "병종과 상성" },
  { id: "battle", title: "사냥과 전투" },
  { id: "siege", title: "공성과 수비" },
  { id: "expand", title: "요새와 항구" },
  { id: "nation", title: "국가와 외교" },
  { id: "faq", title: "자주 묻는 질문" },
] as const;

const firstSteps = [
  { title: "동네를 고르고 성을 세웁니다", text: "로그인하고 영주를 고르면 시작할 동네를 묻습니다. 휴대전화의 실제 위치는 쓰지 않으니 사는 곳이 아니어도 됩니다. 마음에 드는 동네를 고르고 길가에 영주성 자리를 정하세요." },
  { title: "일꾼을 가까운 자원지로 보냅니다", text: "성을 세우자마자 일꾼 한 부대를 쓸 수 있습니다. 일꾼은 진짜 길을 따라 걸어가므로 가까운 자원지일수록 빨리 돌아옵니다." },
  { title: "생산 건물과 본관을 번갈아 올립니다", text: "공사는 한 번에 하나만 할 수 있습니다. 벌목장과 채석장을 먼저 올려 두면 게임을 닫아 둔 동안에도 자원이 쌓입니다." },
  { title: "멧돼지를 잡아 전투를 익힙니다", text: "영주는 보병 100명을 데리고 시작합니다. 멧돼지 무리는 영주 혼자서도 이길 수 있어 첫 상대로 알맞습니다." },
] as const;

const resources = [
  { name: "나무", marker: "wood", from: "숲길", use: "거의 모든 건물, 궁병, 배에 듭니다. 초반에 가장 빨리 떨어집니다." },
  { name: "석재", marker: "stone", from: "채석장", use: "성벽과 치, 요새처럼 지키는 시설에 많이 듭니다." },
  { name: "철광석", marker: "iron", from: "광산", use: "기병과 공성 부대, 무예 연구에 듭니다. 군대를 키울수록 모자라집니다." },
  { name: "금", marker: "gold", from: "은행 금광", use: "본관과 학당, 병사 훈련, 요새에 듭니다. 외교 약속을 먼저 깨면 금을 잃습니다." },
  { name: "식량", marker: "food", from: "사냥·어선", use: "다른 영주를 공격할 때 병사 한 명마다 1이 듭니다. 사냥과 수비에는 들지 않습니다." },
] as const;

const categories: ReadonlyArray<{ key: BuildingCategory; title: string }> = [
  { key: "core", title: "중심 건물" },
  { key: "production", title: "생산 건물" },
  { key: "research", title: "연구 건물" },
  { key: "military", title: "군사 건물" },
];

const troops = [
  { name: "보병", from: "병영", strong: "궁병", weak: "공성병·대포병", text: "싸게 많이 모을 수 있는 앞줄 병력입니다. 공성전에서는 성문을 부숩니다." },
  { name: "궁병", from: "궁술장", strong: "기병", weak: "보병", text: "멀리서 활을 쏩니다. 앞을 막아 줄 보병과 함께 보내세요." },
  { name: "기병", from: "마구간", strong: "공성병·대포병", weak: "궁병", text: "빠르게 돌격해 첫 공격이 셉니다. 뒤에 있는 투석기를 노리기 좋습니다." },
  { name: "공성병", from: "공성 공방", strong: "보병", weak: "기병", text: "투석기로 성벽을 무너뜨립니다. 가까이 붙은 적에게는 약합니다." },
  { name: "대포병", from: "항구의 대포 공방", strong: "보병", weak: "기병", text: "투석기보다 사거리는 짧지만 포탄이 곧고 빠르게 날아갑니다. 항구를 차지해야 훈련할 수 있습니다." },
] as const;

const beasts = [
  { name: "멧돼지 무리", level: 1, advice: "영주 혼자서도 이길 수 있습니다." },
  { name: "곰 무리", level: 2, advice: "영주와 병력을 채운 부대 하나 이상이 함께 가세요." },
  { name: "호랑이 무리", level: 3, advice: "곰도 함께 나옵니다. 영주 3레벨에 부대 셋 이상을 권합니다." },
] as const;

const faq = [
  { q: "휴대전화 위치를 켜야 하나요?", a: "아니요. Tribes는 실제 위치(GPS)를 쓰지 않습니다. 지도에 보이는 위치는 모두 게임 속 영주와 부대, 성의 위치입니다." },
  { q: "게임을 꺼 두면 어떻게 되나요?", a: "생산과 공사, 연구, 훈련, 일꾼의 채집은 시간이 흐르는 대로 이어집니다. 창고가 가득 차면 더 쌓이지 않으니 오래 쉬기 전에는 창고를 먼저 올려 두세요." },
  { q: "영주성을 빼앗기면 처음부터 다시 하나요?", a: "아니요. 성은 무너지지만 건물과 자원, 병력은 남습니다. 새 자리를 골라 다시 세우면 됩니다." },
  { q: "혼자서도 할 수 있나요?", a: "네. 나라에 들어가지 않은 영주는 혼자인 나라처럼 움직이고, 성을 공격할 때 점령 게이지가 더 빨리 찹니다." },
  { q: "계정은 어떻게 지우나요?", a: "게임의 설정 → 계정 정보 → 탈퇴하기에서 바로 지울 수 있습니다. 게임 기록도 함께 지워집니다." },
] as const;

const CARD = "rounded-2xl border border-[#d9b878] bg-[#fffdf4] p-4";
const LIST = "grid list-disc gap-1 pl-5";

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }): ReactElement {
  return (
    <section id={id} className="mt-10 grid scroll-mt-4 gap-3">
      <h2 className="text-2xl font-bold text-[#5a3110]">{title}</h2>
      {children}
    </section>
  );
}

export default function HowToPlayPage(): ReactElement {
  return (
    // territory-home: 게임 화면은 스크롤을 막아 두므로 이 글 페이지에서는 푼다
    <div className="territory-home min-h-screen bg-[#fff3d6] px-4 py-10 font-sans text-base leading-7 text-[#43290f] [word-break:keep-all]">
      <main className="mx-auto max-w-3xl">
        <Link href="/" className="underline">Tribes 첫 화면</Link>
        <h1 className="mt-4 text-3xl font-bold text-[#5a3110]">Tribes 게임 방법</h1>
        <p className="mt-3">
          Tribes는 우리나라의 실제 지도 위에서 하는 영토 게임입니다. 동네에 성을 세우고, 길을 따라 일꾼과 부대를 보내고, 이웃 영주와 싸우거나 손을 잡아 나라를 세웁니다.
          이 글은 처음 시작한 영주가 막히기 쉬운 순서대로 규칙을 정리한 안내입니다.
        </p>
        <Image src="/guide/first-castle.webp" width={1400} height={933} sizes="(min-width: 768px) 768px, 100vw" alt="소나무와 산으로 둘러싸인 영주성. 돌다리를 건너면 붉은 깃발이 달린 성문에 닿는다." className="mt-5 h-auto w-full rounded-2xl border-2 border-[#b98a45]" />

        <nav aria-label="차례" className={`${CARD} mt-6`}>
          <ol className="grid list-decimal gap-1 pl-5 sm:grid-cols-2">
            {contents.map((item) => (
              <li key={item.id}><a href={`#${item.id}`} className="underline">{item.title}</a></li>
            ))}
          </ol>
        </nav>

        <Section id="start" title="처음 30분">
          <ol className="grid gap-3">
            {firstSteps.map((step, index) => (
              <li key={step.title} className={CARD}>
                <h3 className="font-bold">{index + 1}. {step.title}</h3>
                <p>{step.text}</p>
              </li>
            ))}
          </ol>
        </Section>

        <Section id="resources" title="자원과 일꾼">
          <p>자원은 다섯 가지입니다. 나무와 석재, 철광석, 금은 생산 건물이 시간마다 만들고 일꾼이 지도의 자원지에서 캐 옵니다. 식량은 사냥과 어선의 조업, 하루 한 번의 수확으로 얻습니다.</p>
          <dl className="grid gap-3 sm:grid-cols-2">
            {resources.map((item) => (
              <div key={item.marker} className={`${CARD} grid grid-cols-[4rem_1fr] gap-x-3`}>
                <Image src={`/markers/resource-${item.marker}.webp`} width={64} height={64} alt="" className="row-span-2 size-16 object-contain" />
                <dt className="font-bold">{item.name} <span className="font-normal text-[#7a5a34]">· {item.from}</span></dt>
                <dd>{item.use}</dd>
              </div>
            ))}
          </dl>
          <ul className={LIST}>
            <li>일꾼은 영주성에서 {GATHER_MAX_DISTANCE_M / 1000}km 안의 자원지까지 갑니다. 도로로만 다니기 때문에 지도에서 가까워 보여도 강이나 산을 돌아가면 오래 걸립니다.</li>
            <li>한 번에 나르는 양은 일꾼 막사 1레벨에 {gatherLoad(1).toLocaleString("ko-KR")}, 5레벨에 {gatherLoad(5).toLocaleString("ko-KR")}입니다. 부대는 막사를 올리면 최대 {MAX_WORKER_PARTIES}부대까지 늘어납니다.</li>
            <li>도중에 불러들이면 그때까지 캔 만큼만 가지고 돌아옵니다.</li>
            <li>창고 1레벨에는 자원을 {storageCap(1).toLocaleString("ko-KR")}까지, 5레벨에는 {storageCap(5).toLocaleString("ko-KR")}까지 쌓을 수 있습니다.</li>
          </ul>
        </Section>

        <Section id="buildings" title="건물과 연구">
          <Image src="/guide/castle-courtyard.webp" width={850} height={630} sizes="(min-width: 768px) 768px, 100vw" alt="목책 안에서 돌길이 본관의 기와지붕으로 이어지는 성 안" className="h-auto w-full rounded-2xl border-2 border-[#b98a45]" />
          <p>
            건물은 {MAX_BUILDING_LEVEL}레벨까지 올릴 수 있고, 다른 건물은 본관보다 높이 올릴 수 없습니다. 본관만 서둘러 올리면 자원이 모자라고, 생산 건물만 올리면 본관에 막힙니다.
            본관을 한 단계 올린 다음 생산 건물과 창고를 따라 올리는 순서가 무난합니다.
          </p>
          {categories.map((category) => (
            <div key={category.key} className={CARD}>
              <h3 className="font-bold">{category.title}</h3>
              <dl className="mt-1 grid gap-2">
                {BUILDINGS.filter((building) => building.category === category.key).map((building) => (
                  <div key={building.key}>
                    <dt className="font-bold text-[#7a4a18]">{building.name}</dt>
                    <dd>{building.desc}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
          <h3 className="mt-2 text-xl font-bold text-[#5a3110]">학당에서 연구하는 기술</h3>
          <p>기술은 {MAX_TECH_LEVEL}레벨까지 있고 학당 레벨을 넘을 수 없습니다. 자원이 모자라면 생산 개량과 채집술을, 싸움이 잦으면 무예 단련과 갑주 제작을 먼저 연구하세요.</p>
          <ul className={LIST}>
            {TECHS.map((tech) => (
              <li key={tech.key}><b>{tech.name}:</b> {tech.desc} 레벨마다 +{tech.perLevel}%</li>
            ))}
          </ul>
        </Section>

        <Section id="troops" title="병종과 상성">
          <p>유리한 상대를 만나면 피해를 30% 더 줍니다. 한 병종만 모으기보다 보병을 앞세우고 궁병이나 기병을 섞어야 약점이 드러나지 않습니다.</p>
          <dl className="grid gap-3">
            {troops.map((troop) => (
              <div key={troop.name} className={CARD}>
                <dt className="font-bold">{troop.name} <span className="font-normal text-[#7a5a34]">· {troop.from}에서 훈련</span></dt>
                <dd>{troop.text}</dd>
                <dd className="text-[#7a5a34]">강한 상대: {troop.strong} / 약한 상대: {troop.weak}</dd>
              </div>
            ))}
          </dl>
          <p>훈련한 병사는 예비 병력이 됩니다. 성 안의 병력 화면에서 영주와 부대에 나눠 배치해야 전투에 나갑니다. 영주는 레벨마다 병사 100명을 더 거느립니다.</p>
        </Section>

        <Section id="battle" title="사냥과 전투">
          <Image src="/guide/first-battle.webp" width={850} height={630} sizes="(min-width: 768px) 768px, 100vw" alt="숲에서 아기 멧돼지와 마주 선 모의 전투" className="h-auto w-full rounded-2xl border-2 border-[#b98a45]" />
          <p>지도에서 짐승 무리나 다른 부대를 누르면 부대가 길을 따라 다가가 싸웁니다. 싸우기 전에 진형을 고르고, 싸우는 동안에도 부대를 골라 움직일 수 있습니다. 명령하지 않은 부대는 알아서 싸웁니다.</p>
          <ul className="grid gap-3 sm:grid-cols-3">
            {beasts.map((beast) => (
              <li key={beast.level} className={CARD}>
                <h3 className="font-bold">Lv.{beast.level} {beast.name}</h3>
                <p>{beast.advice}</p>
                <p className="text-[#7a5a34]">이기면 식량 {HUNT_FOOD[beast.level]}</p>
              </li>
            ))}
          </ul>
          <p>다른 영주의 부대나 성을 공격하려면 데려가는 병사 수만큼 식량이 듭니다. 모자라면 출전할 수 없고, 져도 돌려받지 못하니 사냥으로 먼저 모아 두세요.</p>
          <p>전투에서 진 부대는 성으로 돌아갑니다. 멀리 보낼수록 돌아오는 시간도 길어지니, 이길 수 있을지 모르는 상대는 성 가까이에서 먼저 겨뤄 보세요.</p>
        </Section>

        <Section id="siege" title="공성과 수비">
          <ul className={LIST}>
            <li>투석기는 성벽을, 보병은 성문을 부숩니다. 성을 칠 때는 공성병과 보병을 함께 데려가세요.</li>
            <li>공성전에서 이길 때마다 점령 게이지가 찹니다. 100%가 되면 요새와 항구는 내 것이 되고, 영주성은 무너집니다.</li>
            <li>성벽은 목책에서 토성, 석성으로 바뀝니다. 토성부터는 성벽 밖으로 튀어나온 방어 시설인 치를 세워 다가오는 적에게 화살을 쏠 수 있습니다.</li>
            <li>성에는 부대를 주둔시킬 수 있고, 그중 세 부대까지 수비에 나섭니다. 오래 자리를 비울 때는 부대를 성에 남겨 두세요.</li>
          </ul>
        </Section>

        <Section id="expand" title="요새와 항구">
          <div className={`${CARD} grid gap-3 sm:grid-cols-[8rem_1fr]`}>
            <Image src="/markers/castle-t1.webp" width={128} height={128} alt="" className="size-32 object-contain" />
            <div>
              <h3 className="font-bold">요새</h3>
              <p>영주성 밖에 두는 두 번째 거점입니다. 본관 3레벨마다 한 곳씩 지을 수 있고, 일꾼이 영주성에서 {GATHER_MAX_DISTANCE_M / 1000}km 안의 길가로 걸어가 짓습니다. 이미 가진 요새가 많을수록 비용과 시간이 두 배씩 늘어납니다. 시즌이 끝나면 요새는 주인 없는 성이 됩니다.</p>
            </div>
          </div>
          <div className={`${CARD} grid gap-3 sm:grid-cols-[8rem_1fr]`}>
            <Image src="/markers/harbor.webp" width={128} height={128} alt="" className="size-32 object-contain" />
            <div>
              <h3 className="font-bold">항구</h3>
              <p>바닷가의 정해진 자리에 있어 짓지 못하고 점령만 할 수 있습니다. 주인 없는 항구는 한 번만 이기면 차지합니다. 항구에서는 대포병을 훈련하고 배를 만듭니다. 어선은 바다에서 식량을 잡아 오고, 무역선은 다른 항구에서 자원을 원하는 자원으로 바꿔 오고, 군선은 부대를 태워 바다로 나갑니다.</p>
              <p className="mt-2">바다에서는 군선끼리 싸웁니다. 바다를 누르면 이동하고 적의 배를 누르면 공격합니다. 배는 바람을 등지고 조류를 타면 빨라지고, 파도가 높으면 느려집니다.</p>
            </div>
          </div>
        </Section>

        <Section id="nation" title="국가와 외교">
          <p>성이 있는 영주는 동네에서 나라를 선포할 수 있습니다. 이웃에게 알림이 가고, 모두가 동의하면 나라가 섭니다. 한 명이라도 반대하면 부결되고, 24시간이 지나면 동의한 사람만 함께합니다.</p>
          <ul className={LIST}>
            <li><b>동맹:</b> 서로 공격하지 못하고 상대의 성을 지나갈 수 있습니다. 세 나라까지 맺을 수 있습니다.</li>
            <li><b>불가침:</b> 48시간 동안 서로 공격하지 못합니다.</li>
            <li><b>길목:</b> 우리 나라와 동맹이 아닌 성은 길을 막습니다. 동맹을 맺으면 부대가 다닐 수 있는 길이 넓어집니다.</li>
            <li><b>약속을 깰 때:</b> 먼저 깨는 쪽은 가진 금의 20%를 잃습니다.</li>
          </ul>
        </Section>

        <Section id="faq" title="자주 묻는 질문">
          <dl className="grid gap-3">
            {faq.map((item) => (
              <div key={item.q} className={CARD}>
                <dt className="font-bold">{item.q}</dt>
                <dd>{item.a}</dd>
              </div>
            ))}
          </dl>
        </Section>

        <p className="mt-10 text-center"><Link href="/" className="gx-btn" data-tone="green" data-size="lg">내 성 세우러 가기</Link></p>
        <p className="mt-6 text-center"><Link href="/privacy" className="underline">개인정보처리방침</Link></p>
      </main>
    </div>
  );
}
