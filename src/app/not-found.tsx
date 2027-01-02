import type { Metadata } from "next";
import type { ReactElement } from "react";

import { ArticlePage } from "@/components/article-page";

export const metadata: Metadata = { title: "없는 페이지 | Tribes" };

export default function NotFound(): ReactElement {
  return (
    <ArticlePage title="없는 페이지입니다">
      <p className="mt-4">주소가 바뀌었거나 잘못 적혔습니다. 위의 「Tribes 첫 화면」을 누르면 게임으로 돌아갑니다.</p>
    </ArticlePage>
  );
}
