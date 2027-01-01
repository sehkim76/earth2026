import type { ReactElement } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { ArticlePage, CONTACT_EMAIL, LIST, Section } from "@/components/article-page";

export const metadata: Metadata = {
  title: "소개와 문의 | Tribes",
  description: "Tribes가 어떤 게임이고 누가 만드는지, 문의와 오류 신고는 어디로 하는지 알려 드립니다.",
};

const DATA_FILES = [
  ["항구 좌표", "harbors"], ["여객선 노선", "ferries"], ["여객선 시간표", "ferry-schedule"], ["KTX역 좌표", "stations"],
  ["KTX 철로·시간표", "rails"], ["은행 좌표", "bank-mines"], ["수림 도로변 자료", "wooded-roadsides"],
] as const;

export default function AboutPage(): ReactElement {
  return (
    <ArticlePage title="소개와 문의">
      <Section title="Tribes는 어떤 게임인가요">
        <p>Tribes는 우리가 사는 동네의 실제 지도 위에서 성을 짓고, 자원을 모으고, 이웃 영주와 겨루거나 손잡는 영토 게임입니다. 조선 시대의 성과 병사를 바탕으로 한 그림을 쓰고, 별도 설치 없이 웹 브라우저에서 바로 즐길 수 있습니다.</p>
        <p>도로와 해안선, 항구와 기차역은 실제 자리에 있습니다. 역마차는 실제 KTX 시간표로 달리고, 배는 실제 조류와 날씨의 영향을 받습니다. 익숙한 동네가 전략의 무대가 되는 재미를 드리고 싶어 만들었습니다.</p>
        <p>휴대전화의 실제 위치(GPS)는 쓰지 않습니다. 밖에 나가지 않아도 어느 동네에서나 시작할 수 있습니다.</p>
      </Section>
      <Section title="누가 만드나요">
        <p>OceanWalk가 만들고 운영합니다. 지금도 개발하고 있어 새 기능과 규칙이 계속 더해집니다.</p>
      </Section>
      <div id="sources"><Section title="쓰고 있는 공개 자료">
        <ul className={LIST}>
          <li>지도와 도로: <a href="https://www.openstreetmap.org/copyright" className="underline">OpenStreetMap 기여자</a> (ODbL)</li>
          <li>위성 사진: Esri, Vantor, Earthstar Geographics, GIS User Community</li>
          <li>지도 이름표: Esri, HERE, Garmin, OpenStreetMap 기여자, GIS User Community</li>
          <li>바다의 조류와 날씨: Open-Meteo (CC BY 4.0)</li>
          <li>KTX 철로와 시간표: 한국철도공사</li>
          <li>게임에 맞게 다듬은 자료 내려받기: {DATA_FILES.map(([name, file], i) => (
            <span key={file}>{i ? ", " : ""}<a href={`/map-assets/${file}.json`} download className="underline">{name}</a></span>
          ))}</li>
        </ul>
      </Section></div>
      <Section title="문의와 오류 신고">
        <p>궁금한 점, 오류, 불편한 이용자 신고, 제안은 <a href={`mailto:${CONTACT_EMAIL}`} className="font-bold underline">{CONTACT_EMAIL}</a>로 보내 주세요. 오류는 닉네임, 일어난 시각, 하던 일과 화면 사진을 함께 보내 주시면 빨리 찾을 수 있습니다. 비밀번호는 절대 보내지 마세요.</p>
        <p>게임 방법은 <Link href="/howto" className="underline">게임 안내</Link>에 정리되어 있습니다.</p>
      </Section>
    </ArticlePage>
  );
}
