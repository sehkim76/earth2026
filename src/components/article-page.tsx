import type { ReactElement, ReactNode } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";

export const CONTACT_EMAIL = "sehkim76@gmail.com";
export const LIST = "grid list-disc gap-1 pl-5";
export const CARD = "rounded-2xl border border-[#d9b878] bg-[#fffdf4] p-4";

export function Section({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section className="mt-8 grid gap-2">
      <h2 className="text-xl font-bold text-[#5a3110]">{title}</h2>
      {children}
    </section>
  );
}

/** 게임 밖의 글 페이지로 가는 링크 */
export function SiteLinks({ className }: { className?: string }): ReactElement {
  return (
    <nav aria-label="사이트 안내" className={cn("flex flex-wrap gap-x-4 gap-y-1", className)}>
      <Link href="/howto" className="underline">게임 안내</Link>
      <Link href="/about" className="underline">소개와 문의</Link>
      <Link href="/terms" className="underline">이용약관</Link>
      <Link href="/privacy" className="underline">개인정보처리방침</Link>
    </nav>
  );
}

/** 글 페이지의 공통 틀 */
export function ArticlePage({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    // territory-home: 게임 화면은 스크롤을 막아 두므로 글 페이지에서는 푼다
    <div className="territory-home min-h-screen bg-[#fff3d6] px-4 py-10 font-sans text-base leading-7 text-[#43290f] [word-break:keep-all]">
      <main className="mx-auto max-w-3xl">
        <Link href="/" className="underline">Tribes 첫 화면</Link>
        <h1 className="mt-4 text-3xl font-bold text-[#5a3110]">{title}</h1>
        {children}
      </main>
      <footer className="mx-auto mt-12 max-w-3xl border-t border-[#d9b878] pt-4"><SiteLinks /></footer>
    </div>
  );
}
