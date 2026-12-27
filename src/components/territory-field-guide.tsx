import type { ReactElement } from "react";
import Image from "next/image";

const steps = [
  { id: "settle", title: "성 세우기", image: "/guide/castle-courtyard.webp", alt: "목책 안에서 돌길이 본관의 기와지붕으로 이어지는 성 안",
    text: "시작할 동네를 고르고 지도에서 자리를 정하세요. 성 안에서는 본관 레벨이 다른 건물의 한계를 정합니다." },
  { id: "gather", title: "자원 모으기", image: null, alt: "",
    text: "지도의 자원지를 눌러 일꾼을 보내세요. 일꾼은 길을 따라 걷고, 돌아와야 창고가 찹니다." },
  { id: "battle", title: "사냥과 전투", image: "/guide/first-hunt.webp", alt: "보병 부대가 달려오는 멧돼지 무리와 맞붙는 첫 사냥",
    text: "처음에는 보병 100명이 함께합니다. 멧돼지(Lv.1)부터 잡아 식량을 모으세요. 다른 영주를 공격하려면 식량이 필요합니다." },
] as const;

const resources = [
  { name: "금", marker: "gold", from: "은행 금광" },
  { name: "석재", marker: "stone", from: "채석장" },
  { name: "나무", marker: "wood", from: "숲길" },
  { name: "철광석", marker: "iron", from: "광산" },
  { name: "식량", marker: "food", from: "사냥·어선" },
] as const;

/** 첫 화면 아래의 짧은 안내. 그림이 먼저, 설명은 두 문장까지. */
export default function TerritoryFieldGuide(): ReactElement {
  return (
    <section aria-label="게임 방법" className="mx-auto grid max-w-6xl gap-5 px-4 py-8 lg:grid-cols-3">
      {steps.map((step, index) => (
        <article key={step.id} id={step.id} className="gx-panel overflow-hidden p-4">
          <h2 className="gx-title"><span className="gx-level">{index + 1}</span>{step.title}</h2>
          {step.image ? (
            <Image src={step.image} width={850} height={630} sizes="(min-width: 1024px) 340px, 90vw" alt={step.alt} className="aspect-[4/3] w-full rounded-2xl border-2 border-[#b98a45] object-cover" />
          ) : (
            <dl className="grid aspect-[4/3] grid-cols-3 gap-2">
              {resources.map((resource) => (
                <div key={resource.marker} className="gx-card grid place-content-center justify-items-center">
                  <Image src={`/markers/resource-${resource.marker}.webp`} width={76} height={76} alt="" className="size-16 object-contain" />
                  <dt className="text-lg leading-tight">{resource.name}</dt>
                  <dd className="text-sm text-[#7a5a34]">{resource.from}</dd>
                </div>
              ))}
            </dl>
          )}
          <p className="mt-3 text-base">{step.text}</p>
        </article>
      ))}
    </section>
  );
}
