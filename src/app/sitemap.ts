import type { MetadataRoute } from "next";
import { GUIDES } from "@/app/howto/guides";

export default function sitemap(): MetadataRoute.Sitemap {
  return ["", "/howto", ...GUIDES.map(({ slug }) => `/howto/${slug}`), "/about", "/terms", "/privacy"]
    .map((path) => ({ url: `https://tribes.oceanwalk.kr${path}` }));
}
