import { Suspense } from "react";
import Image from "next/image";
import type { Metadata } from "next";
import { SiteLinks } from "@/components/article-page";
import TerritoryFieldGuide from "@/components/territory-field-guide";
import { DEFAULT_MISSION_KEY } from "@/lib/mission-key";
import { isTerritoryEnabled } from "@/lib/territory-gate";
import NicknameInput from "@/components/NicknameInput";
import { findInviteCastle } from "@/lib/start-town";
import { redirect } from "next/navigation";

import { getSafeServerSession } from "@/lib/auth-session";

const HOME_METADATA: Metadata = {
  title: "Tribes | 우리 동네 영토전과 초보 영주 가이드",
  description: "Tribes 영토전의 첫 성터를 고르고, 일꾼으로 자원을 모으고, 영주와 함께 첫 토벌에 나서는 방법을 게임 그림과 함께 살펴보세요.",
};

type HomeProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

const getSingleParam = (value: string | string[] | undefined): string | undefined => {
  if (typeof value === "string") {
    return value;
  }

  if (Array.isArray(value) && value.length > 0) {
    return value[0];
  }

  return undefined;
};

/** 초대 주소(?near=성 번호)를 메신저에 붙이면 초대한 성의 이름이 보인다 */
export async function generateMetadata({ searchParams }: HomeProps): Promise<Metadata> {
  const near = getSingleParam((await searchParams)?.near);
  const castle = near ? await findInviteCastle(DEFAULT_MISSION_KEY, near).catch(() => null) : null;
  if (!castle) return HOME_METADATA;
  const title = `“${castle.name}” 옆에 성을 세워 보세요 | Tribes`;
  const description = "진짜 지도 위에서 하는 영토 게임. 설치 없이 바로 시작해요.";
  return { ...HOME_METADATA, openGraph: { title, description }, twitter: { card: "summary_large_image", title, description } };
}

export default async function Home({ searchParams }: HomeProps) {
    const session = await getSafeServerSession({ returnTo: "/" });
    const params = (await searchParams) ?? {};
    const near = getSingleParam(params.near);
    const callback = getSingleParam(params.callbackUrl);
    const safeCallback = callback?.startsWith("/") && !/^\/[/\\]/.test(callback) ? callback : undefined;

    if (session?.user?.id) {
        redirect(safeCallback ?? (near ? `/map?near=${encodeURIComponent(near)}` : "/map"));
    }

    const initialMissionKey =
        getSingleParam(params.ARMissionKey) ??
        getSingleParam(params.armissionkey) ??
        getSingleParam(params.armissionKey) ??
        "";

    let trackingKey = initialMissionKey.trim();
    if (!trackingKey) {
        if (safeCallback) {
            const nested = new URL(safeCallback, "http://local").searchParams;
            trackingKey = (nested.get("ARMissionKey") ?? nested.get("armissionkey") ?? nested.get("armissionKey") ?? "").trim();
        }
    }
    const trackTerritoryVisit = isTerritoryEnabled(trackingKey || DEFAULT_MISSION_KEY);
    return (
        <div className="territory-home min-h-screen bg-[#2a1a0d] text-[#fff1d0] [word-break:keep-all]">
            <main>
                <section id="play" aria-labelledby="home-title" className="relative isolate flex min-h-dvh flex-col items-center justify-between overflow-hidden px-4 pt-[max(2.5rem,env(safe-area-inset-top))] pb-6">
                    <Image src="/guide/first-castle.webp" width={1400} height={933} preload sizes="(min-aspect-ratio: 3/2) 100vw, 150vh" alt="소나무와 산으로 둘러싸인 영주성. 돌다리를 건너면 붉은 깃발이 달린 성문에 닿는다." className="absolute inset-0 -z-10 h-full w-full object-cover object-[62%_50%]" />
                    <div aria-hidden="true" className="absolute inset-0 -z-10 bg-[linear-gradient(#1b0f05b3,#1b0f0500_32%,#1b0f0500_50%,#1b0f05d9)]" />
                    <div className="text-center">
                        <h1 id="home-title" className="gx-logo">Tribes</h1>
                        <p className="mt-1 text-xl text-white [text-shadow:0_2px_4px_#000]">우리 동네에 성을 세우자!</p>
                    </div>
                    <div className="w-full max-w-md">
                        <Suspense fallback={<p className="text-center text-lg">준비 중…</p>}>
                            <NicknameInput signedIn={Boolean(session?.user?.social)} trackTerritoryVisit={trackTerritoryVisit} initialMissionKey={initialMissionKey.trim()} />
                        </Suspense>
                        <SiteLinks className="mt-3 justify-center text-base text-white [text-shadow:0_2px_4px_#000]" />
                    </div>
                </section>
                <TerritoryFieldGuide />
            </main>
        </div>
    );
}
