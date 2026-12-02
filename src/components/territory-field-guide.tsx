import Image from "next/image";
import type { ReactElement } from "react";

const resources = [
  { name: "금", marker: "gold", description: "은행 위치에 놓인 금광에서 얻습니다. 금광이 비면 15분 뒤 다시 채굴할 수 있습니다." },
  { name: "석재", marker: "stone", description: "건물 터를 다지고 성벽을 올리는 데 쓰입니다. 성 안에서는 채석장을 키워 생산량을 늘리세요." },
  { name: "나무", marker: "wood", description: "길이 숲을 지나는 곳에서 벌목지를 찾으세요. 길에 닿은 숲이 없는 동네에서는 성 안의 벌목장이 목재 공급원이 됩니다." },
  { name: "철광석", marker: "iron", description: "광산으로 일꾼을 보내거나 성 안의 제철소에서 생산하세요. 병력을 훈련하기 전에 필요한 철광석을 확인해 두세요." },
];

export default function TerritoryFieldGuide(): ReactElement {
  return (
    <>
      <section id="settle" aria-labelledby="settle-title" className="mx-auto grid max-w-7xl scroll-mt-6 gap-8 px-5 py-16 sm:px-10 lg:grid-cols-[1.05fr_1fr] lg:items-center lg:gap-20 lg:py-24">
        <div>
          <h2 id="settle-title" className="font-serif text-4xl font-bold tracking-tight sm:text-5xl">첫 성터를 고르는 법</h2>
          <p className="mt-5">영토전에서는 시작할 동네를 직접 고릅니다. 같은 이름의 동이 여러 곳이면 시작 버튼에 표시된 시·도와 시·군·구까지 확인하세요.</p>
          <p className="mt-4">동네에 들어서면 지도를 움직여 영주성을 세울 자리를 정하세요. 일꾼은 길을 따라 자원을 나르므로, 자원지까지 길이 어떻게 이어지는지 먼저 살펴두면 첫 채집지를 고르기 쉽습니다.</p>
          <h3 className="mt-7 text-xl font-bold">성문 안에서 먼저 볼 건물</h3>
          <p className="mt-2">내 성을 누르고 ‘성 안으로 들어가기’를 선택하세요. 건물의 다음 레벨이 막혀 있다면 본관 레벨을 확인하세요. 일꾼이 채집에 오래 걸린다면 학당의 ‘채집술’을 연구해 채집 속도를 높일 수 있습니다.</p>
        </div>
        <figure>
          <Image src="/guide/castle-courtyard.webp" width={850} height={630} sizes="(min-width: 1024px) 510px, 90vw" alt="목책 안에서 돌길이 본관의 기와지붕과 일꾼들의 초가 사이로 이어지는 게임 화면" className="h-auto w-full" />
          <figcaption className="mt-3 text-sm text-[#4e6054]">성 안의 돌길과 본관. 건물을 누르면 해당 건물의 작업을 확인할 수 있습니다.</figcaption>
        </figure>
      </section>

      <section id="gather" aria-labelledby="gather-title" className="scroll-mt-0 bg-[#dce6d7]">
        <div className="mx-auto max-w-7xl px-5 py-16 sm:px-10 lg:py-20">
          <h2 id="gather-title" className="font-serif text-4xl font-bold tracking-tight sm:text-5xl">길가의 자원 도감</h2>
          <p className="mt-5 max-w-2xl">지도에서 자원지를 누르면 파견할 일꾼을 고를 수 있습니다. 성에 있는 일꾼과 현장에서 대기 중인 일꾼 중 가까운 부대를 골라 보세요. 이미 모은 자원은 일꾼이 성으로 돌아오면 창고에 들어옵니다.</p>
          <dl className="mt-9 grid gap-x-9 gap-y-7 sm:grid-cols-2 xl:grid-cols-4">
            {resources.map(resource => (
              <div key={resource.marker}>
                <dt className="flex items-center gap-3 text-xl font-bold">
                  <Image src={`/markers/resource-${resource.marker}.webp`} width={76} height={76} alt="" className="h-[76px] w-[76px] object-contain" />
                  {resource.name}
                </dt>
                <dd className="mt-2">{resource.description}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section id="battle" aria-labelledby="battle-title" className="mx-auto grid max-w-7xl scroll-mt-6 gap-8 px-5 py-16 sm:px-10 lg:grid-cols-[1.05fr_1fr] lg:items-center lg:gap-20 lg:py-24">
        <figure className="order-2 lg:order-1">
          <Image src="/guide/first-battle.webp" width={850} height={620} sizes="(min-width: 1024px) 540px, 90vw" alt="공성병이 숲에서 아기 멧돼지와 마주 선 모의 전투 화면. 아래에 행동 게이지와 기술이 표시된다." className="h-auto w-full" />
          <figcaption className="mt-3 text-sm text-[#4e6054]">아기 멧돼지와의 모의 전투. 공격 명령은 전투 화면 아래에서 고릅니다.</figcaption>
        </figure>
        <div className="order-1 lg:order-2">
          <h2 id="battle-title" className="font-serif text-4xl font-bold tracking-tight sm:text-5xl">첫 출정 준비</h2>
          <p className="mt-5">영주에게는 처음에 보병 100명이 있습니다. 지도에서 영주를 선택하면 현재 데리고 있는 병종과 인원이 보입니다. 병력을 더 데려가려면 성 안에서 훈련한 병사를 영주에게 배치하세요.</p>
          <h3 className="mt-7 text-xl font-bold">아기 멧돼지부터 살펴보세요</h3>
          <p className="mt-2">아기 멧돼지는 1레벨, 아기곰은 2레벨, 아기호랑이는 3레벨입니다. 동물을 눌러 거리와 예상 승률을 확인한 뒤 토벌을 선택하세요. 전투에서는 행동 게이지가 차면 명령을 고를 수 있습니다. 체력이 줄어들면 다음 공격에 앞서 방어도 고려하세요.</p>
        </div>
      </section>
    </>
  );
}
