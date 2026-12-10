import type { Metadata, Viewport } from "next";
import "leaflet/dist/leaflet.css";
import "./globals.css";
import { ChunkReload } from "@/components/chunk-reload";

export const metadata: Metadata = {
  title: "Tribes",
  description: "Tribes — 위치 기반 영토 전쟁 게임",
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
    <html lang="ko">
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
