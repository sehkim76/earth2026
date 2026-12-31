import type { MetadataRoute } from "next";

/** 홈 화면에 추가하면 앱처럼 열린다. 아이폰은 이렇게 열어야 공격 알림을 받을 수 있다. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Tribes",
    short_name: "Tribes",
    description: "우리 동네 지도 위에서 성을 짓고 겨루는 영토 게임",
    lang: "ko",
    start_url: "/map",
    display: "standalone",
    background_color: "#2a1a0d",
    theme_color: "#2a1a0d",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
