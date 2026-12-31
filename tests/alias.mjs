// 테스트에서 "@/..."를 src 폴더로 읽는다. 확장자 없는 상대 경로와 JSON도 Next.js처럼 읽는다.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  resolve: (specifier, context, next) => {
    if (specifier.endsWith(".json")) {
      const found = next(specifier.startsWith("@/") ? new URL(`../src/${specifier.slice(2)}`, import.meta.url).href : specifier, { ...context, importAttributes: { type: "json" } });
      return { ...found, importAttributes: { type: "json" } };
    }
    // 로그인은 Next.js 밖에서 되지 않는다. API를 부르는 테스트는 TEST_USER로 로그인한 것으로 친다
    if (specifier === "next-auth") return { url: "data:text/javascript,export const getServerSession = async () => ({ user: { id: process.env.TEST_USER } })", shortCircuit: true };
    if (specifier === "@/lib/auth") return { url: "data:text/javascript,export const authOptions = {}", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const file = new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url);
      return next(existsSync(file) ? file.href : file.href.replace(/\.ts$/, "/index.ts"), context);
    }
    if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.startsWith(new URL("../src/", import.meta.url).href)) return next(`${specifier}.ts`, context);
    return next(specifier === "next/server" ? "next/server.js" : specifier, context);
  },
});
