import { Suspense } from "react";
import Image from "next/image";
import type { Metadata } from "next";
import TerritoryFieldGuide from "@/components/territory-field-guide";
import { DEFAULT_MISSION_KEY } from "@/lib/mission-key";
import { isTerritoryEnabled } from "@/lib/territory-gate";
import NicknameInput from "@/components/NicknameInput";
import { redirect } from "next/navigation";

import { getSafeServerSession } from "@/lib/auth-session";

export const metadata: Metadata = {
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

export default async function Home({ searchParams }: HomeProps) {
    const session = await getSafeServerSession({ returnTo: "/" });

    if (session?.user?.nickname) {
        redirect('/map');
    }

    const params = (await searchParams) ?? {};
    const initialMissionKey =
        getSingleParam(params.ARMissionKey) ??
        getSingleParam(params.armissionkey) ??
        getSingleParam(params.armissionKey) ??
        "";

    let trackingKey = initialMissionKey.trim();
    if (!trackingKey) {
        const callback = getSingleParam(params.callbackUrl);
        if (callback?.startsWith("/") && !callback.startsWith("//")) {
            const nested = new URL(callback, "http://local").searchParams;
            trackingKey = (nested.get("ARMissionKey") ?? nested.get("armissionkey") ?? nested.get("armissionKey") ?? "").trim();
        }
    }
    const trackTerritoryVisit = isTerritoryEnabled(trackingKey || DEFAULT_MISSION_KEY);
    return (
        <div className="territory-home min-h-screen bg-[#f8f6ed] font-sans leading-relaxed text-[#18382e] [word-break:keep-all]">
            <header className="bg-[#153d32] text-[#fff9e9]">
                <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3 sm:px-10">
                    <span className="font-serif text-3xl font-black tracking-tight">Tribes</span>
                    <nav aria-label="영토전 안내" className="flex flex-wrap gap-x-4 text-sm font-bold sm:gap-x-7 sm:text-base">
                        <a className="py-2 hover:underline" href="#settle">첫 정착</a>
                        <a className="py-2 hover:underline" href="#gather">자원 도감</a>
                        <a className="py-2 hover:underline" href="#battle">첫 출정</a>
                    </nav>
                </div>
            </header>
            <main>
                <section className="bg-[#eeefdf]" aria-labelledby="home-title">
                    <div className="mx-auto grid max-w-[1440px] lg:grid-cols-[0.9fr_1.1fr]">
                        <div className="self-center px-5 py-9 sm:px-10 sm:py-12 lg:py-14 lg:pl-[max(2.5rem,calc((100vw-1280px)/2+2.5rem))] xl:pr-12 2xl:pl-24">
                            <h1 id="home-title" className="font-serif text-[clamp(2.6rem,5vw,4.8rem)] leading-[1.13] font-bold tracking-[-.045em]">우리 동네에<br />성을 세우다</h1>
                            <p className="mt-5 max-w-md text-lg">Tribes는 실제 동네 지도를 무대로 펼쳐지는 영토 전략 게임입니다. 한 동네의 부족장으로 시작해 일꾼을 보내고, 병력을 길러 나만의 영지를 일구세요.</p>
                            <div id="play" className="mt-7 scroll-mt-6">
                                <Suspense fallback={<p>게임 입장을 준비하고 있습니다.</p>}>
                                    <NicknameInput trackTerritoryVisit={trackTerritoryVisit} defaultValue="" initialMissionKey={initialMissionKey.trim()} />
                                </Suspense>
                            </div>
                        </div>
                        <Image src="/guide/first-castle.webp" width={1400} height={933} preload sizes="(min-width: 1440px) 792px, (min-width: 1024px) 55vw, 100vw" alt="소나무와 산으로 둘러싸인 영주성 삽화. 길을 따라 돌다리를 건너면 붉은 깃발이 달린 성문에 닿는다." className="h-full min-h-0 w-full object-cover max-lg:aspect-[2.25] max-lg:h-auto" />
                    </div>
                </section>
                <TerritoryFieldGuide />
            </main>
            <footer className="bg-[#153d32] text-[#fff9e9]">
                <div className="mx-auto flex max-w-7xl items-center justify-between px-5 py-7 sm:px-10">
                    <span className="font-serif text-2xl font-bold">Tribes</span>
                    <a href="#play" className="py-2 font-bold underline underline-offset-4">게임 시작으로 돌아가기 ↑</a>
                </div>
            </footer>
        </div>
    );
}
