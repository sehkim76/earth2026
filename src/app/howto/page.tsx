import type { ReactElement } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { GUIDES } from "@/app/howto/guides";
import { ArticlePage, CARD } from "@/components/article-page";

export const metadata: Metadata = {
  title: "게임 안내 | Tribes",
  description: "Tribes의 성, 자원, 전투, 항구, 역마차, 나라와 외교를 주제별로 설명합니다.",
};

export default function HowtoPage(): ReactElement {
  return (
    <ArticlePage title="게임 안내">
      <p className="mt-3">Tribes는 실제 지도 위에서 성을 짓고 이웃과 겨루는 영토 게임입니다. 처음이라면 첫 번째 글부터, 막히는 것이 있다면 필요한 주제부터 읽어 보세요.</p>
      <ol className="mt-6 grid gap-3">
        {GUIDES.map(({ slug, title, description }) => (
          <li key={slug} className={CARD}>
            <Link href={`/howto/${slug}`} className="text-lg font-bold text-[#5a3110] underline">{title}</Link>
            <p>{description}</p>
          </li>
        ))}
      </ol>
    </ArticlePage>
  );
}
