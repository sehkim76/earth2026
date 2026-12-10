// 확장자 없는 상대 import(생성된 Prisma 클라이언트)를 .ts 파일로 풀어 주는 Node 로더.
// 사용: node --import ./scripts/ts-ext-loader.mjs <script>
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(`
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
export async function resolve(specifier, context, next) {
  if ((specifier.startsWith("./") || specifier.startsWith("../")) && !/\\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.startsWith("file:")) {
    for (const ext of [".ts", "/index.ts"]) {
      const url = new URL(specifier + ext, context.parentURL);
      if (existsSync(fileURLToPath(url))) return next(url.href, context);
    }
  }
  return next(specifier, context);
}`),
  import.meta.url,
);
