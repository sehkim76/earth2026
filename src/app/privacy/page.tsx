import type { ReactElement, ReactNode } from "react";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "개인정보처리방침 | Tribes",
  description: "Tribes가 어떤 개인정보를 왜 모으고 언제 지우는지 알려 드립니다.",
};

const CONTACT_EMAIL = "sehkim76@gmail.com";
const EFFECTIVE_DATE = "2026년 12월 24일";

const collected = [
  { what: "로그인 회원번호", detail: "구글 또는 카카오가 주는 고유 번호. 이름, 이메일, 프로필 사진, 친구 목록은 받지 않습니다.", why: "본인 확인과 로그인" },
  { what: "닉네임과 고른 영주 모델", detail: "가입할 때 직접 정합니다. 다른 이용자에게 보입니다.", why: "게임 안에서 이용자 구분" },
  { what: "기기 구분값", detail: "이 게임이 브라우저에 만든 임의의 번호. 기기 고유번호나 전화번호가 아닙니다.", why: "예전 닉네임 계정의 주인 확인" },
  { what: "게임 기록", detail: "게임 속 영주의 지도 위치, 성, 부대, 자원, 전투, 국가 활동, 가입·접속 시각. 영주의 위치와 성은 다른 이용자에게 보입니다.", why: "게임 진행과 저장" },
  { what: "이용 기록", detail: "IP 주소, 브라우저 종류, 접속 시각, 오류 기록, 처음 이용할 때의 진행 단계와 걸린 시간", why: "장애 대응, 부정 이용 방지, 게임 개선" },
] as const;

const processors = [
  { name: "Amazon Web Services, Inc.", work: "서버 운영과 화면 전송", items: "위 표의 모든 항목", where: "싱가포르 (화면 전송은 가까운 나라의 서버)", keep: "계정 삭제 때까지, 서버 기록은 30일" },
  { name: "Neon, Inc.", work: "데이터베이스 보관", items: "이용 기록을 뺀 모든 항목", where: "싱가포르", keep: "계정 삭제 때까지" },
] as const;

function Section({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section className="mt-8 grid gap-2">
      <h2 className="text-xl font-bold text-[#5a3110]">{title}</h2>
      {children}
    </section>
  );
}

const LIST = "grid list-disc gap-1 pl-5";
const CARD = "rounded-2xl border border-[#d9b878] bg-[#fffdf4] p-4";

export default function PrivacyPage(): ReactElement {
  const email = <a href={`mailto:${CONTACT_EMAIL}`} className="font-bold underline">{CONTACT_EMAIL}</a>;
  return (
    // territory-home: 게임 화면은 스크롤을 막아 두므로 이 글 페이지에서는 푼다
    <div className="territory-home min-h-screen bg-[#fff3d6] px-4 py-10 font-sans text-base leading-7 text-[#43290f] [word-break:keep-all]">
      <main className="mx-auto max-w-3xl">
        <Link href="/" className="underline">Tribes 첫 화면</Link>
        <h1 className="mt-4 text-3xl font-bold text-[#5a3110]">개인정보처리방침</h1>
        <p className="mt-3">
          OceanWalk(이하 “운영자”)는 위치 기반 영토 게임 Tribes(https://tribes.oceanwalk.kr)를 운영하며, 이용자의 개인정보를 「개인정보 보호법」에 따라 다룹니다.
        </p>

        <Section title="1. 모으는 정보와 쓰는 목적">
          <p>게임 제공에 필요한 다음 정보만 모읍니다.</p>
          <dl className="grid gap-3">
            {collected.map((item) => (
              <div key={item.what} className={CARD}>
                <dt className="font-bold">{item.what}</dt>
                <dd>{item.detail}</dd>
                <dd className="text-[#7a5a34]">목적: {item.why}</dd>
              </div>
            ))}
          </dl>
        </Section>

        <Section title="2. 구글 사용자 데이터 (Google user data)">
          <ul className={LIST}>
            <li><b>받는 정보:</b> 구글로 로그인하면 구글 계정의 고유 번호 하나만 받아 저장합니다. 이름, 이메일, 프로필 사진, 연락처, Gmail, 드라이브 등은 요청하지도 받지도 않습니다.</li>
            <li><b>쓰는 곳:</b> 로그인한 사람의 게임 계정을 찾는 데에만 씁니다. 광고, 이용자 분석, 인공지능 학습에는 쓰지 않습니다.</li>
            <li><b>보관과 보호:</b> 접근이 제한된 데이터베이스에 보관하고, 암호화된 통신(HTTPS)으로만 주고받습니다.</li>
            <li><b>공유:</b> 팔거나 제3자에게 제공하지 않습니다. 6번에 적은 서버·데이터베이스 회사만 게임 운영을 위해 대신 처리합니다.</li>
            <li><b>삭제:</b> 계정을 지울 때까지 보관하며, 게임의 설정 → 계정 정보 → 탈퇴하기에서 게임 기록과 함께 바로 지울 수 있습니다.</li>
          </ul>
          <p lang="en" className={CARD}>
            When you sign in with Google, Tribes accesses and stores only your Google account ID (the OpenID Connect “sub” value). We do not request or receive your name, email address, profile photo, contacts or any other Google data. We use this ID only to sign you in to your own game account, never for advertising, profiling or AI training. We do not sell it or share it with third parties; only our hosting provider (Amazon Web Services) and database provider (Neon) process it on our behalf. It is sent over HTTPS and kept in an access-restricted database until your account is deleted. To delete your account and this data, use Settings → Account → Delete account in the game (설정 → 계정 정보 → 탈퇴하기) or email {email}.
          </p>
        </Section>

        <Section title="3. 위치 정보">
          <p>Tribes는 휴대전화나 컴퓨터의 실제 위치(GPS)를 모으지 않습니다. 지도에 보이고 저장되는 위치는 이용자가 고른 시작 지점과 게임 속 영주·부대·성의 위치입니다. 실제 사는 곳을 알리고 싶지 않다면 시작 지점을 다른 동네로 고르세요.</p>
        </Section>

        <Section title="4. 보관 기간과 삭제">
          <ul className={LIST}>
            <li>계정과 게임 기록은 이용자가 탈퇴할 때까지 보관합니다. 게임의 설정 → 계정 정보 → 탈퇴하기를 누르면 바로, 이메일로 요청하면 본인 확인 뒤 지체 없이 되살릴 수 없게 지웁니다.</li>
            <li>IP 주소 등 서버 이용 기록은 30일 뒤 자동으로 지워집니다.</li>
            <li>법령이 더 오래 보관하도록 정한 정보는 그 기간 동안 따로 보관합니다.</li>
          </ul>
        </Section>

        <Section title="5. 다른 곳에 제공하는지">
          <p>운영자는 개인정보를 팔거나 제3자에게 제공하지 않습니다. 이용자가 미리 동의했거나 법령에 따라 요구받은 경우는 예외입니다.</p>
        </Section>

        <Section title="6. 처리 위탁과 국외 이전">
          <p>게임 운영을 위해 아래 회사의 해외 서버를 이용합니다. 정보는 게임을 이용할 때 암호화된 통신으로 전송됩니다.</p>
          <dl className="grid gap-3">
            {processors.map((item) => (
              <div key={item.name} className={CARD}>
                <dt className="font-bold">{item.name}</dt>
                <dd>맡긴 일: {item.work}</dd>
                <dd>이전 항목: {item.items}</dd>
                <dd>서버 위치: {item.where}</dd>
                <dd>보관 기간: {item.keep}</dd>
              </div>
            ))}
          </dl>
          <p>국외 이전을 원하지 않으면 가입하지 않거나 탈퇴할 수 있습니다. 이 경우 게임을 이용할 수 없습니다.</p>
        </Section>

        <Section title="7. 외부 서비스와 쿠키">
          <ul className={LIST}>
            <li><b>구글·카카오 로그인:</b> 로그인은 각 회사의 화면에서 이루어지며, 비밀번호는 Tribes에 전달되지 않습니다.</li>
            <li><b>로그인 쿠키와 브라우저 저장소:</b> 로그인 유지(최대 30일), 닉네임, 게임 설정을 이용자의 브라우저에 저장합니다. 브라우저 설정에서 지우거나 막을 수 있지만, 막으면 로그인할 수 없습니다.</li>
            <li><b>위성 지도(Esri):</b> 지도 그림을 Esri 서버에서 바로 불러오므로 IP 주소와 보고 있는 지도 구역이 Esri에 전달됩니다.</li>
            <li><b>지형 높이 자료(Mapzen Terrain Tiles):</b> 전투 화면의 산과 바다를 그리려고 Amazon Web Services의 공개 자료를 바로 불러오므로 IP 주소와 전투가 벌어진 지도 구역이 전달됩니다.</li>
            <li>
              <b>구글 광고(Google AdSense):</b> 구글이 쿠키로 이 사이트와 다른 사이트의 방문 기록을 이용해 광고를 보여 줄 수 있습니다. 맞춤 광고는{" "}
              <a href="https://adssettings.google.com" target="_blank" rel="noreferrer" className="underline">구글 광고 설정</a>에서 끌 수 있고, 자세한 내용은{" "}
              <a href="https://policies.google.com/technologies/partner-sites?hl=ko" target="_blank" rel="noreferrer" className="underline">구글의 안내</a>에 있습니다.
            </li>
          </ul>
        </Section>

        <Section title="8. 이용자의 권리">
          <p>이용자는 언제든지 자신의 개인정보를 보거나, 고치거나, 지우거나, 처리를 멈추도록 요구할 수 있습니다. 삭제는 게임의 설정에서 직접 할 수 있고, 나머지는 {email}로 닉네임과 로그인 종류(구글 또는 카카오)를 적어 보내 주세요. 본인인지 확인하기 위해 추가로 여쭐 수 있습니다.</p>
          <p>카카오 계정에서 Tribes 연결을 끊으면 게임 계정과 기록도 함께 지워질 수 있습니다. 구글 계정에서 연결을 끊는 것만으로는 기록이 지워지지 않으므로, 지우려면 게임에서 탈퇴하거나 위 이메일로 요청해 주세요.</p>
        </Section>

        <Section title="9. 만 14세 미만 아동">
          <p>Tribes는 만 14세 이상만 이용할 수 있습니다. 만 14세 미만 아동의 정보가 모인 것을 알게 되면 바로 지웁니다.</p>
        </Section>

        <Section title="10. 안전하게 지키는 방법">
          <p>통신 암호화(HTTPS), 데이터베이스 접근 제한, 필요한 정보만 모으기로 개인정보를 보호합니다.</p>
        </Section>

        <Section title="11. 개인정보 보호 담당과 문의">
          <p>담당: OceanWalk Tribes 운영 담당<br />이메일: {email}</p>
          <p>다른 도움이 필요하면 개인정보침해신고센터(privacy.kisa.or.kr, 국번 없이 118)나 개인정보분쟁조정위원회(www.kopico.go.kr, 1833-6972)에 문의할 수 있습니다.</p>
        </Section>

        <Section title="12. 방침이 바뀔 때">
          <p>내용이 바뀌면 시행하기 전에 이 페이지에 알립니다.</p>
          <p>시행일: {EFFECTIVE_DATE}</p>
        </Section>
      </main>
    </div>
  );
}
