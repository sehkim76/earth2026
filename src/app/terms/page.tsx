import type { ReactElement } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { ArticlePage, CONTACT_EMAIL, LIST, Section } from "@/components/article-page";

export const metadata: Metadata = {
  title: "이용약관 | Tribes",
  description: "Tribes를 이용할 때의 약속과 이용자·운영자의 권리와 책임을 알려 드립니다.",
};

const EFFECTIVE_DATE = "2026년 12월 29일";

export default function TermsPage(): ReactElement {
  return (
    <ArticlePage title="이용약관">
      <p className="mt-3">이 약관은 OceanWalk(이하 “운영자”)가 제공하는 게임 Tribes(https://tribes.oceanwalk.kr)를 이용할 때 이용자와 운영자가 지킬 내용을 정합니다. 가입하면 이 약관에 동의한 것으로 봅니다.</p>
      <Section title="1. 가입과 계정">
        <ul className={LIST}>
          <li>만 14세 이상이면 구글·카카오 계정이나 이메일로 가입할 수 있습니다.</li>
          <li>이메일은 본인의 것만 쓸 수 있습니다. 비밀번호는 이용자가 직접 관리합니다.</li>
          <li>계정은 본인만 쓸 수 있고, 다른 사람에게 팔거나 빌려줄 수 없습니다.</li>
          <li>닉네임에 욕설, 차별하는 말, 다른 사람이나 회사로 오해할 수 있는 이름을 쓸 수 없습니다.</li>
        </ul>
      </Section>
      <Section title="2. 게임 서비스">
        <ul className={LIST}>
          <li>Tribes는 무료이며, 화면에 광고가 보일 수 있습니다.</li>
          <li>개발 중인 게임이라 기능, 규칙, 수치가 바뀔 수 있습니다. 이용자에게 크게 불리한 변경은 미리 알리도록 노력합니다.</li>
          <li>점검, 고장, 통신 문제가 있을 때 서비스를 잠시 멈출 수 있습니다.</li>
          <li>서비스를 끝낼 때는 적어도 30일 전에 사이트에 알립니다.</li>
        </ul>
      </Section>
      <Section title="3. 하면 안 되는 일">
        <ul className={LIST}>
          <li>자동 조작 프로그램을 쓰거나 서버에 거짓 정보를 보내는 일</li>
          <li>오류를 일부러 이용해 이득을 얻거나 퍼뜨리는 일</li>
          <li>다른 이용자를 괴롭히거나 개인정보를 모으거나 공개하는 일</li>
          <li>서비스를 방해하거나 허락 없이 서버에 들어가려는 일</li>
          <li>계정이나 게임 속 자원을 돈을 받고 거래하는 일</li>
        </ul>
        <p>어기면 정도에 따라 주의, 게임 기록 되돌리기, 이용 제한, 계정 삭제를 할 수 있습니다. 급하지 않으면 먼저 이유를 알리며, 이용자는 이메일로 다시 살펴 달라고 요청할 수 있습니다.</p>
      </Section>
      <Section title="4. 게임 속 자원과 기록">
        <p>금, 성, 부대 같은 게임 속 자원은 게임 안에서만 쓸 수 있고 현금으로 바꿀 수 없습니다. 게임의 특성상 다른 이용자의 공격으로 줄거나 사라질 수 있습니다.</p>
      </Section>
      <Section title="5. 저작권">
        <p>게임의 그림, 글, 프로그램의 권리는 운영자나 원래 권리자에게 있습니다. 게임 화면을 찍거나 방송하는 것은 자유롭게 할 수 있습니다. 지도와 시간표 등 공개 자료의 출처는 <Link href="/about" className="underline">소개와 문의</Link>에 있습니다.</p>
      </Section>
      <Section title="6. 탈퇴">
        <p>게임의 설정 → 계정 정보 → 탈퇴하기에서 언제든지 탈퇴할 수 있습니다. 탈퇴하면 게임 기록이 바로 지워지고 되살릴 수 없습니다. 개인정보를 다루는 방법은 <Link href="/privacy" className="underline">개인정보처리방침</Link>에 있습니다.</p>
      </Section>
      <Section title="7. 책임">
        <p>운영자는 서비스를 안정적으로 제공하도록 노력합니다. 천재지변, 통신 회사의 장애, 이용자의 잘못처럼 운영자의 책임이 없는 일로 생긴 손해는 책임지지 않습니다. 운영자의 고의나 중대한 잘못으로 생긴 손해에는 이 제한을 적용하지 않습니다.</p>
        <p>게임 속 길과 뱃길, 시간표는 놀이를 위한 것입니다. 실제 길 찾기, 항해, 여행에는 쓰지 마세요.</p>
      </Section>
      <Section title="8. 약관 변경과 분쟁">
        <p>약관을 바꿀 때는 시행 7일 전, 이용자에게 불리한 변경은 30일 전에 이 페이지에 알립니다. 약관에는 대한민국 법을 적용하고, 분쟁은 관련 법이 정한 법원에서 해결합니다.</p>
        <p>문의: <a href={`mailto:${CONTACT_EMAIL}`} className="font-bold underline">{CONTACT_EMAIL}</a><br />시행일: {EFFECTIVE_DATE}</p>
      </Section>
    </ArticlePage>
  );
}
