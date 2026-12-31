import type { Metadata, Viewport } from "next";
import { Jua } from "next/font/google";
import "leaflet/dist/leaflet.css";
import "./globals.css";
import "./game-ui.css";
import { ChunkReload } from "@/components/chunk-reload";

// 한글 글꼴은 조각이 많아 미리 받지 않고 쓰는 글자만 받는다.
const gameFont = Jua({ weight: "400", preload: false, display: "swap", variable: "--font-game" });

export const metadata: Metadata = {
  metadataBase: new URL("https://tribes.oceanwalk.kr"),
  title: "Tribes",
  description: "Tribes — 위치 기반 영토 전쟁 게임",
  openGraph: { siteName: "Tribes", locale: "ko_KR", type: "website" },
  twitter: { card: "summary_large_image" },
};

// viewport-fit=cover가 없으면 iOS에서 safe-area inset이 0이 되어 하단 UI가 잘린다.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko" className={gameFont.variable}>
      <head>
        <script
          async
          src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-4806127336114453"
          crossOrigin="anonymous"
        />
      </head>
      <body className="antialiased">
        <ChunkReload />
        {children}
      </body>
    </html>
  );
}
