import type { ReactElement, ReactNode } from "react";
import Image from "next/image";
import { CARD, LIST, Section } from "@/components/article-page";
import {
  BUILDINGS, buildingsOf, CASTLE_SPACING_M, chiLimit, fortressCost, fortressLimit, fortressMs, gatherLoad, gatherParties, GATHER_MAX_DISTANCE_M,
  HUNT_FOOD, LORD_TROOPS_PER_LEVEL, MAX_BUILDING_LEVEL, MAX_TECH_LEVEL, NODE_EPOCH_MS, productionPerHour, RESOURCE_KINDS, RESOURCE_LABEL, SHIP_KINDS, SHIP_LABEL,
  shipCost, storageCap, TECHS, TROOP_COST, TROOP_KINDS, TROOP_LABEL, type BuildingKey, type Cost, type Town,
  FOUNDING_GOLD,
  FOUNDING_KEEP_LEVEL,
} from "@/lib/city";
import { rideFare, TRAIN_UNIT_CAP } from "@/lib/ferries";
import { BOARD_REACH_M, HARBORS } from "@/lib/harbors";
import { LOSS_SHARE } from "@/lib/mass-battle/armies";
import { battleSeconds, FORMATION_KEYS, FORMATIONS } from "@/lib/mass-battle/sim";
import { ALLIANCE_CAP, FORTRESS_SHIELD_MS, NAP_HOURS, NATION_GAUGE_PER_WIN, SIEGE_REST_MS, SOLO_GAUGE_PER_WIN } from "@/lib/nations";
import { HARVEST_BASE, JOIN_RADIUS_M } from "@/lib/territory";
import { STATIONS } from "@/lib/towns";
import { CASTLE_DEFENDER_CAP, HOME_SHIELD_DAYS, UNIT_GARRISON_CAP_PER_CASTLE } from "@/lib/units";

// 숫자는 게임 규칙 코드에서 바로 가져온다. 규칙을 고치면 안내도 함께 바뀐다.
const cost = (value: Cost): string =>
  RESOURCE_KINDS.filter((kind) => value[kind]).map((kind) => `${RESOURCE_LABEL[kind]} ${value[kind]!.toLocaleString("ko-KR")}`).join(", ");
const buildings = Object.fromEntries(BUILDINGS.map(({ key }) => [key, 1])) as Record<BuildingKey, number>;
const perHour = productionPerHour({ buildings, tech: { husbandry: 0, gathering: 0, drill: 0, armor: 0, marching: 0 } });

function Terms({ items }: { items: ReadonlyArray<{ name: string; text: ReactNode }> }): ReactElement {
  return (
    <dl className="grid gap-3">
      {items.map(({ name, text }) => (
        <div key={name} className={CARD}><dt className="font-bold">{name}</dt><dd>{text}</dd></div>
      ))}
    </dl>
  );
}

const townBuildings = (town: Town): Array<{ name: string; text: string }> =>
  buildingsOf(town).map(({ name, desc }) => ({ name, text: desc }));

function Picture({ src, alt, width, height }: { src: string; alt: string; width: number; height: number }): ReactElement {
  return <Image src={src} alt={alt} loading="eager" width={width} height={height} sizes="(min-width: 768px) 768px, 95vw" className="mt-6 w-full rounded-2xl border-2 border-[#b98a45]" />;
}

export interface Guide {
  slug: string;
  title: string;
  description: string;
  body: ReactElement;
}

export const GUIDES: readonly Guide[] = [
  {
    slug: "start",
    title: "처음 시작하는 영주에게",
    description: "성을 세울 동네를 고르고, 첫 건물을 짓고, 첫 사냥에 나서기까지의 순서를 알려 드립니다.",
    body: <>
      <Picture src="/guide/first-castle.webp" width={1400} height={933} alt="산과 소나무로 둘러싸인 영주성" />
      <Section title="실제 지도 위의 땅따먹기">
        <p>Tribes의 전장은 실제 지도입니다. 우리 동네 골목과 큰길이 그대로 행군로가 되고, 주민센터와 산과 바다가 게임 속 땅이 됩니다. 다만 휴대전화의 실제 위치는 쓰지 않습니다. 집에 앉아서도 어느 동네에서나 시작할 수 있고, 지도에서 움직이는 것은 게임 속 영주와 부대입니다.</p>
      </Section>
      <Section title="1. 시작할 동네와 성터 고르기">
        <p>로그인한 뒤 닉네임과 영주의 모습을 고르고 시작할 동네를 정합니다. 성터는 길가에 잡고, 다른 성에서 {CASTLE_SPACING_M}m 넘게 떨어져야 합니다. 터를 고르면 영주가 그 자리까지 걸어가 영주성을 세웁니다. 첫 영주성은 자원이 들지 않습니다.</p>
        <p>좋은 터는 길이 여러 갈래로 뻗은 곳입니다. 일꾼과 부대는 도로로만 다니므로, 막다른 골목 안쪽보다 큰길 가까이가 자원지로 오가기 쉽습니다. 항구나 역참이 가까우면 나중에 멀리 나갈 때도 편합니다.</p>
      </Section>
      <Section title="2. 일꾼부터 내보내기">
        <p>성을 세웠으면 지도를 확대해 가까운 자원지를 찾으세요. 자원지를 누르고 일꾼을 보내면, 걸어가서 캐고 다시 걸어 돌아옵니다. 자원은 일꾼이 성에 돌아와야 창고에 들어옵니다. 게임을 꺼 두어도 일꾼은 계속 일하므로, 접속을 끝내기 전에 한 번 보내 두는 습관이 좋습니다.</p>
      </Section>
      <Section title="3. 본관과 생산 건물 올리기">
        <p>다른 건물은 본관 레벨까지만 올릴 수 있습니다. 그래서 본관부터 한 단계 올리고(첫 승급은 자원이 들지 않습니다), 이어서 벌목장·채석장·제철소를 따라 올리는 순서가 무난합니다. 공사는 한 번에 하나만 할 수 있으니 짧은 공사는 접속해 있을 때, 긴 공사는 자리를 비울 때 맡기세요.</p>
      </Section>
      <Section title="4. 첫 사냥">
        <p>처음부터 보병 100명이 영주를 따릅니다. 이 병력으로 레벨 1 멧돼지에 도전해 보세요. 사냥에 이기면 금과 식량, 경험치를 얻습니다. 곰과 호랑이는 금과 식량, 경험치를 훨씬 많이 주지만 그만큼 강하니, 병력을 늘린 뒤에 찾아가는 편이 안전합니다.</p>
      </Section>
      <Section title="첫날에 기억할 것">
        <ul className={LIST}>
          <li>창고가 가득 차면 넘치는 자원은 사라집니다. 창고도 함께 올리세요.</li>
          <li>사냥에는 식량이 들지 않지만, 다른 영주를 공격할 때는 병사 한 명마다 식량 1이 듭니다.</li>
          <li>영주성은 다른 영주의 공격을 받을 수 있습니다. 성을 비우고 멀리 떠나기 전에 성벽을 살펴보세요.</li>
        </ul>
      </Section>
    </>,
  },
  {
    slug: "castle",
    title: "영주성과 건물",
    description: "본관부터 성벽까지 건물마다 하는 일, 연구의 효과, 성 밖에 요새를 짓는 조건을 정리했습니다.",
    body: <>
      <Picture src="/guide/castle-courtyard.webp" width={850} height={630} alt="돌길이 본관으로 이어지는 성 안마당" />
      <Section title="성 안에서 하는 일">
        <p>영주성은 한 사람에 하나뿐인 본거지입니다. 성 안에서 건물을 올리고, 기술을 연구하고, 병사를 훈련하고, 부대마다 병력을 나눠 줍니다. 건물은 최대 {MAX_BUILDING_LEVEL}레벨까지 올릴 수 있고, 레벨이 오르면 초가에서 기와집으로 모습도 바뀝니다. 레벨이 높을수록 비용과 시간이 빠르게 늘어납니다.</p>
      </Section>
      <Section title="건물마다 하는 일"><Terms items={BUILDINGS.map(({ name, desc }) => ({ name, text: desc }))} /></Section>
      <Section title="학당의 연구">
        <p>학당을 지으면 기술을 최대 {MAX_TECH_LEVEL}레벨까지 연구할 수 있습니다. 기술 레벨은 학당 레벨을 넘지 못합니다.</p>
        <ul className={LIST}>{TECHS.map(({ key, name, desc, perLevel }) => <li key={key}><b>{name}:</b> 레벨마다 {desc} +{perLevel}%</li>)}</ul>
        <p>초반에는 자원이 쌓이는 속도를 높이는 생산 개량과 채집술이 도움이 되고, 다른 영주와 싸우기 시작하면 무예 단련과 갑주 제작의 효과가 커집니다.</p>
      </Section>
      <Section title="성벽과 치">
        <p>성벽은 3레벨까지 나무 목책이고, 4레벨부터 토성, 7레벨부터 석성, {MAX_BUILDING_LEVEL}레벨에는 대성곽이 됩니다. 토성부터는 성벽 밖으로 튀어나온 방어 시설인 치를 세울 수 있습니다. 토성에는 {chiLimit(4)}개, 석성부터는 {chiLimit(7)}개까지입니다. 치는 공성전 때 성벽에 붙은 적에게 화살을 쏩니다.</p>
        <p>공격을 받아 성벽이 상하면 석재와 나무를 들여 수리할 수 있습니다. 수리하면 그동안 쌓인 피해가 사라집니다.</p>
      </Section>
      <Section title="성 밖에 요새 짓기">
        <p>본관이 3레벨 오를 때마다 요새를 하나씩, 최대 {fortressLimit(MAX_BUILDING_LEVEL)}곳까지 지을 수 있습니다. 첫 요새에는 {cost(fortressCost(0))}이 들고 공사는 {fortressMs(0) / 60_000}분 걸립니다. 이미 가진 요새가 하나 늘 때마다 비용과 시간이 두 배가 됩니다.</p>
        <p>요새는 영주성에서 {GATHER_MAX_DISTANCE_M / 1000}km 안의 길가에, 쉬고 있는 일꾼을 보내 짓습니다. 요새에는 다른 영주를 신하로 받을 수 있어, 함께 싸울 동료를 모으는 거점이 됩니다.</p>
      </Section>
    </>,
  },
  {
    slug: "resources",
    title: "다섯 가지 자원 모으기",
    description: "금·석재·나무·철광석·식량을 어디서 얻고 어디에 쓰는지, 창고를 넘치지 않게 쓰는 방법을 설명합니다.",
    body: <>
      <Section title="자원마다 쓰는 곳">
        <Terms items={[
          { name: "금", text: "건설과 훈련, 연구에 두루 쓰고 역마차와 여객선의 운임으로도 냅니다. 주조소에서 나오고, 지도의 금광과 전투의 보상으로도 얻습니다." },
          { name: "석재", text: "성벽과 치, 요새처럼 단단한 것을 지을 때 많이 듭니다. 투석기를 다루는 공성병을 훈련할 때도 씁니다." },
          { name: "나무", text: "거의 모든 건물에 들고, 궁병 훈련과 배를 만드는 데 특히 많이 씁니다." },
          { name: "철광석", text: "무기의 재료입니다. 기병과 대포병, 군선에 많이 들어 전쟁을 준비할수록 귀해집니다." },
          { name: "식량", text: "다른 영주를 공격할 때 군량으로 씁니다. 건물에서는 나오지 않고 사냥, 어선, 하루 한 번의 수확으로만 얻습니다." },
        ]} />
      </Section>
      <Section title="건물에서 나오는 양">
        <p>생산 건물은 접속하지 않은 동안에도 자원을 만듭니다. 1레벨의 시간당 생산량은 벌목장 나무 {perHour.wood}, 채석장 석재 {perHour.stone}, 제철소 철광석 {perHour.iron}, 주조소 금 {perHour.gold}이고, 레벨에 비례해 늘어납니다.</p>
      </Section>
      <Section title="일꾼 보내기">
        <p>지도의 자원지는 {NODE_EPOCH_MS / 3600_000}시간마다 새로 생깁니다. 영주성에서 {GATHER_MAX_DISTANCE_M / 1000}km 안의 자원지를 누르고 일꾼을 보내세요. 일꾼은 도로를 따라 걸어가므로, 지도에서 가까워 보여도 길이 돌아가면 오래 걸립니다.</p>
        <p>일꾼 막사가 3레벨이면 일꾼 부대가 {gatherParties(3)}개, 6레벨이면 {gatherParties(6)}개로 늘어납니다. 한 번에 나르는 양은 막사 1레벨에 {gatherLoad(1).toLocaleString("ko-KR")}, 6레벨에 {gatherLoad(6).toLocaleString("ko-KR")}입니다. 급하면 도중에 불러들일 수 있고, 그때까지 캔 만큼만 가져옵니다.</p>
      </Section>
      <Section title="식량을 얻는 세 가지 길">
        <ul className={LIST}>
          <li><b>사냥:</b> 이기면 멧돼지 {HUNT_FOOD[1]}, 곰 {HUNT_FOOD[2]}, 호랑이 {HUNT_FOOD[3]}의 식량을 얻습니다.</li>
          <li><b>어선:</b> 항구를 점령해 어선을 만들면 앞바다에서 물고기를 잡아 옵니다.</li>
          <li><b>수확:</b> 가진 성마다 하루 한 번 거둡니다. 기본은 {HARVEST_BASE}이고, 날마다 이어서 거두면 더 많이 받습니다.</li>
        </ul>
      </Section>
      <Section title="창고를 넘치지 않게">
        <p>창고에는 자원마다 따로 한도가 있습니다. 창고 1레벨에는 {storageCap(1).toLocaleString("ko-KR")}, 5레벨에는 {storageCap(5).toLocaleString("ko-KR")}까지 쌓입니다. 한도를 넘는 자원은 버려지므로, 오래 자리를 비우기 전에는 건설이나 훈련을 걸어 자원을 써 두는 편이 이득입니다.</p>
        <p>한 자원만 남고 다른 자원이 모자라면 무역선으로 바꿀 수 있습니다. 자세한 내용은 항구 안내에 있습니다.</p>
      </Section>
    </>,
  },
  {
    slug: "battle",
    title: "병종 상성과 진형",
    description: "보병·궁병·기병·공성병의 물고 물리는 관계와 네 가지 진형, 전투 중에 내리는 명령을 설명합니다.",
    body: <>
      <Section title="물고 물리는 병종">
        <p>유리한 상대를 만나면 피해가 30% 늘어납니다. 보병은 궁병에게, 궁병은 기병에게, 기병은 투석기와 대포에게, 투석기와 대포는 보병에게 강합니다. 한 병종만 모으면 천적을 만났을 때 크게 밀리므로, 두세 병종을 섞는 편이 안정적입니다.</p>
        <Terms items={[
          { name: "보병", text: "앞에서 버티는 기본 병력입니다. 공성전에서는 성문을 부수고 사다리로 성벽에 오릅니다." },
          { name: "궁병", text: "멀리서 화살을 쏩니다. 몸이 약해서 보병 뒤에 세워야 오래 활약합니다." },
          { name: "기병", text: "가장 빠르고 첫 돌격의 피해가 큽니다. 옆으로 돌아 적의 투석기와 대포를 노리기 좋습니다." },
          { name: "공성병", text: "투석기로 아주 멀리서 넓게 때리고 성벽을 무너뜨립니다. 느리고 가까운 싸움에 약하니 호위가 필요합니다." },
          { name: "대포병", text: "항구의 대포 공방에서 훈련합니다. 투석기보다 사거리는 짧지만 곧고 빠르게 날아가 세게 때립니다." },
        ]} />
      </Section>
      <Section title="병사 한 명을 훈련하는 비용">
        <ul className={LIST}>{TROOP_KINDS.map((kind) => <li key={kind}><b>{TROOP_LABEL[kind]}:</b> {cost(TROOP_COST[kind])}</li>)}</ul>
        <p>훈련한 병사는 성 안에서 영주와 부대에 나눠 줍니다. 영주는 레벨마다 {LORD_TROOPS_PER_LEVEL}명씩 더 이끌 수 있습니다.</p>
      </Section>
      <Section title="네 가지 진형">
        <Terms items={FORMATION_KEYS.map((key) => ({ name: FORMATIONS[key].name, text: `${FORMATIONS[key].summary}.` }))} />
        <p>적의 화력이 세면 방진, 궁병이 많으면 학익진이나 장사진, 기병으로 빨리 끝내고 싶으면 어린진이 어울립니다.</p>
      </Section>
      <Section title="전투 중에 내리는 명령">
        <p>명령하지 않은 부대는 알아서 싸웁니다. 부대를 골라 이동, 돌격, 대기, 후퇴를 명령하거나 노릴 적 부대를 정할 수 있습니다. 들판 전투의 제한 시간은 {battleSeconds({ seed: 0, armies: [{ squads: [], formation: "bang" }, { squads: [], formation: "bang" }], walls: null }) / 60}분입니다.</p>
      </Section>
      <Section title="이기고 진 뒤">
        <p>쓰러진 병사의 {Math.round((1 - LOSS_SHARE) * 100)}%는 부상병으로 돌아오고 나머지는 잃습니다. 지면 선두 지휘관이 30분 동안 부상을 입고, 진 부대는 영주성으로 돌아갑니다. 돌아가는 동안에는 다른 명령을 받지 않으니, 이길 수 있는 싸움인지 먼저 살펴보세요.</p>
      </Section>
    </>,
  },
  {
    slug: "siege",
    title: "공성전과 성 지키기",
    description: "성을 빼앗는 공성 게이지의 원리와 성벽을 넘는 방법, 내 성을 지키는 준비를 알려 드립니다.",
    body: <>
      <Section title="한 번에 무너지지 않는 성">
        <p>주인이 있는 성은 한 번 이겼다고 바로 빼앗을 수 없습니다. 공성전을 치를 때마다 공성 게이지가 쌓이고, 100%가 되면 성을 차지합니다. 나라가 없는 영주는 이길 때마다 {SOLO_GAUGE_PER_WIN}%, 나라에 속한 영주는 {NATION_GAUGE_PER_WIN}%가 쌓입니다. 나라의 게이지는 백성들이 함께 쌓으므로 여럿이 힘을 모으면 더 빠릅니다. 져도 이겼을 때의 절반쯤은 쌓입니다. 게이지가 쌓일수록 성벽과 의용군도 약해집니다.</p>
        <p>같은 세력은 공성을 한 번 치른 성을 {SIEGE_REST_MS / 60_000}분 동안 다시 공격할 수 없습니다. 여럿이 동시에 시작하면 먼저 끝난 공성의 게이지만 쌓입니다. 새로 지은 요새는 완공된 뒤 {FORTRESS_SHIELD_MS / 60_000}분 동안 공격받지 않습니다. 다른 영주를 공격한 적이 없는 영주의 새 영주성은 {HOME_SHIELD_DAYS}일 동안 보호받습니다. 먼저 다른 영주를 공격하면 바로 풀립니다.</p>
        <p>주인 없는 항구와 역참은 다릅니다. 지키는 병력을 한 번만 이기면 바로 점령하고 금을 얻습니다. 거점마다 지키는 병종과 보상이 다르니 성 창에서 먼저 살펴보세요.</p>
      </Section>
      <Section title="성벽을 넘는 세 가지 방법">
        <ul className={LIST}>
          <li><b>투석기와 대포:</b> 멀리서 성벽을 무너뜨려 길을 냅니다. 준비가 오래 걸리지만 병사를 아낄 수 있습니다.</li>
          <li><b>성문:</b> 보병이 성문을 부수고 들어갑니다. 성문 앞에 병력이 몰리므로 화살 피해가 큽니다.</li>
          <li><b>사다리:</b> 보병이 성벽에 사다리를 걸고 차례로 오릅니다. 성벽 위의 궁병을 먼저 줄이면 수월합니다.</li>
        </ul>
      </Section>
      <Section title="떠나기 전에 군량부터">
        <p>다른 영주의 성을 치려면 병사 한 명마다 식량 1이 필요합니다. 식량은 싸움을 시작할 때 내고, 져도 돌려받지 못합니다. 병사 300명이면 식량 300을 미리 모아 두어야 합니다.</p>
      </Section>
      <Section title="내 성을 지키는 준비">
        <ul className={LIST}>
          <li>성마다 최대 {UNIT_GARRISON_CAP_PER_CASTLE}개 부대가 머물고, 그중 {CASTLE_DEFENDER_CAP}개까지 수비에 나섭니다.</li>
          <li>성벽 레벨이 오르면 성벽과 성문이 더 오래 버팁니다.</li>
          <li>토성부터 치를 세우면 성벽에 붙은 적을 화살로 막을 수 있습니다.</li>
          <li>공격받은 성벽은 수리해 두세요. 수리에는 석재와 나무가 듭니다.</li>
        </ul>
      </Section>
      <Section title="영주성이 함락되면">
        <p>영주성은 빼앗기지 않고 무너집니다. 이때 금의 일부를 공격한 쪽에 잃지만, 지은 건물과 병력은 남아 있어 새 자리에 다시 성을 세울 수 있습니다. 한 번의 패배로 모든 것이 끝나지는 않습니다.</p>
      </Section>
      <Section title="성은 길도 막는다">
        <p>같은 나라나 동맹이 아닌 영주의 성은 그 앞을 지나는 길을 막습니다. 큰길이 만나는 곳의 성 하나가 넓은 땅을 지키는 관문이 되기도 합니다. 항구와 역참은 길을 막지 않습니다.</p>
      </Section>
    </>,
  },
  {
    slug: "harbor",
    title: "항구와 배",
    description: "항구를 점령해 어선·무역선·군선을 만드는 방법과, 실제 조류와 날씨가 뱃길에 주는 영향을 소개합니다.",
    body: <>
      <Section title={`전국 ${HARBORS.length}개 항구`}>
        <p>지도에는 실제 자리에 놓인 항구가 {HARBORS.length}곳 있습니다. 항구는 새로 지을 수 없고 점령해야 합니다. 주인이 없으면 한 번의 승리로 차지합니다. 항구 안에는 영주성과 다른 건물이 들어섭니다.</p>
        <Terms items={townBuildings("harbor")} />
      </Section>
      <Section title="세 가지 배">
        <Terms items={[
          { name: "어선", text: "앞바다로 나가 식량을 잡아 옵니다. 건어장을 올리면 한 번에 싣고 오는 양이 늘어납니다." },
          { name: "무역선", text: "창고의 석재·나무·철광석·식량을 싣고 다른 항구로 가서 원하는 자원으로 바꿔 옵니다. 뱃길이 멀수록 좋은 값을 받고, 교역소를 올리면 더 많이 받습니다." },
          { name: "군선", text: `한 척에 부대 하나를 태우고 바다로 나갑니다. 항구나, ${BOARD_REACH_M}m 안에 도로가 있는 바닷가에서 부대를 내릴 수 있습니다.` },
        ]} />
        <p>첫 배를 만드는 비용은 다음과 같고, 같은 배를 더 만들수록 비싸집니다.</p>
        <ul className={LIST}>{SHIP_KINDS.map((kind) => <li key={kind}><b>{SHIP_LABEL[kind]}:</b> {cost(shipCost(kind, 0))}</li>)}</ul>
        <p>어선과 무역선은 한 번 명령하면 그만 보내라고 할 때까지 같은 항해를 되풀이합니다. 접속하지 않은 동안의 벌이도 돌아오면 들어와 있습니다.</p>
      </Section>
      <Section title="실제 바다의 조류와 날씨">
        <p>배의 속력은 실제 기상 자료에 따라 달라집니다. 바람을 등지고 조류를 타면 빨라지고, 거스르거나 파도가 높으면 느려집니다. 항해 시간은 떠날 때 정해지므로, 급하지 않다면 바다가 잔잔할 때 떠나는 편이 좋습니다.</p>
      </Section>
      <Section title="해상전">
        <p>군선끼리 만나면 바다에서 싸웁니다. 바다를 누르면 그쪽으로 움직이고, 적 배를 누르면 공격합니다. 대포는 배의 옆구리에서만 나가므로 옆을 보이는 순간이 가장 강합니다. 적의 앞이나 뒤를 훑듯이 쏘면 피해가 커지고, 배끼리 닿으면 보병이 건너가 갑판에서 싸웁니다. 갑판을 비우면 그 배를 빼앗을 수 있습니다.</p>
        <p>비가 오면 사거리가 줄고 장전이 느려지며, 파도가 높으면 포탄이 잘 빗나갑니다.</p>
      </Section>
    </>,
  },
  {
    slug: "travel",
    title: "역마차와 여객선으로 멀리 가기",
    description: "실제 KTX 시간표로 달리는 역마차와 실제 뱃길을 다니는 여객선을 타고 부대를 멀리 보내는 방법입니다.",
    body: <>
      <Section title="실제 시간표로 달리는 역마차">
        <p>전국 KTX역 {STATIONS.length}곳이 게임에서는 역참입니다. 역참 사이에는 역마차가 다니고, 실제 KTX 시간표의 요일과 시각을 따릅니다. 실제로는 쉬는 밤에도 밤 편이 다닙니다. 서울에서 부산까지 걸어가면 아주 오래 걸리지만, 역마차를 타면 KTX만큼 빨리 닿습니다.</p>
        <p>여객선도 실제 노선을 바탕으로 항구 사이를 다닙니다. 섬에 있는 성이나 자원지로 갈 때 필요합니다.</p>
      </Section>
      <Section title="타는 방법">
        <p>따로 표를 살 필요가 없습니다. 영주나 부대에게 목적지를 정해 주면, 걷는 것보다 빠를 때 알아서 가까운 역참이나 항구로 가서 탑니다. 역마차와 여객선을 갈아타기도 합니다. 목적지를 고르면 떠나기 전에 도착 시각과 운임을 어림해 보여 줍니다.</p>
        <ul className={LIST}>
          <li>역마차 한 편에는 부대 {TRAIN_UNIT_CAP}개까지 함께 탑니다. 자리가 차면 다른 편을 찾습니다.</li>
          <li>타고 있는 동안에는 공격받지 않지만 명령도 바꿀 수 없습니다.</li>
          <li>역참에 주인이 있어도 역마차는 누구나 탈 수 있습니다.</li>
        </ul>
      </Section>
      <Section title="운임">
        <p>운임은 한 편마다 금 5에 10km마다 1을 더합니다. 100km를 가면 금 {rideFare(100_000)}, 400km를 가면 금 {rideFare(400_000)}입니다. 영주와 부대마다 따로 내고, 갈아타면 편마다 냅니다. 타기 전에 멈추거나 목적지를 바꾸면 타지 않은 편의 운임은 돌려받습니다. 금이 모자라면 걸어가고, 바다를 건너야 하는 곳으로는 떠나지 못합니다.</p>
      </Section>
      <Section title="역참을 점령하면">
        <p>역참도 항구처럼 점령할 수 있습니다. 주인 없는 역참은 한 번 이기면 차지하고, 시간마다 금과 나무가 나오는 거점이 됩니다.</p>
        <Terms items={townBuildings("station")} />
      </Section>
    </>,
  },
  {
    slug: "nation",
    title: "나라 세우기와 외교",
    description: "나라를 세우는 조건, 주군과 신하의 계급, 동맹·불가침 같은 외교의 규칙을 설명합니다.",
    body: <>
      <Section title="나라 세우기">
        <p>성을 가진 영주는 그 성이 있는 동에서 나라를 선포할 수 있습니다. 그 동에 내 신하가 아닌 다른 영주의 성이 하나라도 있으면 선포할 수 없습니다. 그 영주를 신하로 삼거나 성을 빼앗아야 합니다. 본관이 {FOUNDING_KEEP_LEVEL}레벨이어야 하고 금 {FOUNDING_GOLD.toLocaleString("ko-KR")}이 듭니다.</p>
        <p>조건을 갖추면 나라가 바로 섭니다. 선포한 영주는 국왕이 되고, 그의 신하들은 모두 그 나라의 제후가 됩니다. 한 동에는 나라가 하나만 설 수 있고, 이미 쓰는 국호는 쓸 수 없습니다. 다른 사람의 신하였다면 신하들을 데리고 독립하게 됩니다.</p>
      </Section>
      <Section title="주군과 신하">
        <p>다른 영주의 요새 {JOIN_RADIUS_M}m 안으로 가면 그 영주의 신하가 될 수 있습니다. 국왕은 나라 없는 영주나 다른 나라의 국왕을 성에서 바로 초대할 수도 있습니다. 주군에게 나라가 있으면 신하도 그 나라 사람이 됩니다.</p>
        <p>국왕이 다른 사람의 신하가 되면 그의 나라는 사라집니다. 하지만 그를 섬기던 신하들은 그대로 그의 신하로 남아, 함께 새 주군을 따릅니다. 이렇게 신하 아래에 또 신하가 있는 계급이 만들어집니다.</p>
        <p>지도 오른쪽의 계급도에서 맨 위 주군부터 신하의 신하까지 볼 수 있습니다. 같은 계급도에 있는 사람끼리는 서로 공격하지 못합니다. 내 신하의 신하가 될 수는 없습니다.</p>
      </Section>
      <Section title="나라가 있으면 좋은 점">
        <ul className={LIST}>
          <li>같은 나라의 영주끼리는 공격하지 않고, 서로의 성 앞길을 지나갈 수 있습니다.</li>
          <li>공성 게이지를 함께 쌓아 큰 성도 나눠서 공략할 수 있습니다.</li>
          <li>지도에 나라의 땅이 같은 색으로 보이고, 랭킹에서 나라끼리 겨룹니다.</li>
        </ul>
      </Section>
      <Section title="외교">
        <p>외교 제안은 국왕만 보내고 받을 수 있습니다.</p>
        <Terms items={[
          { name: "동맹", text: `서로 공격할 수 없고 길을 열어 줍니다. 지도에서 동맹국의 성을 눌러 원군을 보내 함께 지킬 수도 있습니다. 원군은 성마다 1부대, 한 동맹에 3부대까지입니다. 원군은 데려간 병력으로 싸우고, 쓰러진 병사의 일부는 잃습니다. 싸운 결과는 보낸 사람에게 소식으로 알려 줍니다. 한 나라가 맺을 수 있는 동맹은 ${ALLIANCE_CAP}개까지입니다.` },
          { name: "불가침", text: `${NAP_HOURS}시간 동안 서로 공격하지 않기로 약속합니다. 다른 곳의 싸움에 집중하고 싶을 때 씁니다.` },
        ]} />
        <p>약속을 깨면 깬 쪽이 금을 잃습니다. 원군으로 가 있던 부대는 돌아옵니다.</p>
      </Section>
      <Section title="작은 나라가 살아남는 법">
        <p>처음부터 넓은 땅을 노리기보다 길목 하나를 단단히 지키는 편이 오래갑니다. 가까운 나라 하나와 동맹을 맺어 등 뒤를 비우고, 한 방향으로만 넓혀 가세요. 요새에 신하를 받으면 혼자서는 지키기 어려운 자리도 함께 지킬 수 있습니다.</p>
      </Section>
    </>,
  },
];
