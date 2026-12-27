import type { ReactElement } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { GUIDES } from "@/app/howto/guides";
import { ArticlePage } from "@/components/article-page";

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;
export const generateStaticParams = (): Array<{ slug: string }> => GUIDES.map(({ slug }) => ({ slug }));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const guide = GUIDES.find((item) => item.slug === slug);
  return guide ? { title: `${guide.title} | Tribes`, description: guide.description } : {};
}

export default async function GuidePage({ params }: Props): Promise<ReactElement> {
  const { slug } = await params;
  const index = GUIDES.findIndex((item) => item.slug === slug);
  const guide = GUIDES[index];
  if (!guide) notFound();
  const next = GUIDES[index + 1];
  return (
    <ArticlePage title={guide.title}>
      <p className="mt-3">{guide.description}</p>
      {guide.body}
      <p className="mt-10 flex flex-wrap justify-between gap-3">
        <Link href="/howto" className="underline">게임 안내 목록</Link>
        {next ? <Link href={`/howto/${next.slug}`} className="font-bold underline">다음 글: {next.title}</Link> : null}
      </p>
    </ArticlePage>
  );
}
