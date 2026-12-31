// 테스트에서 "@/..."를 src 폴더로 읽는다. 확장자 없는 상대 경로와 JSON도 Next.js처럼 읽는다.
import { registerHooks } from "node:module";

registerHooks({
  resolve: (specifier, context, next) => {
    if (specifier.endsWith(".json")) {
      const found = next(specifier.startsWith("@/") ? new URL(`../src/${specifier.slice(2)}`, import.meta.url).href : specifier, { ...context, importAttributes: { type: "json" } });
      return { ...found, importAttributes: { type: "json" } };
    }
    // 로그인 설정은 Next.js 밖에서 읽히지 않고, 테스트는 로그인하지 않는다
    if (specifier === "@/lib/auth") return { url: "data:text/javascript,export const authOptions = {}", shortCircuit: true };
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.includes("/src/")) return next(`${specifier}.ts`, context);
    return next(specifier === "next/server" ? "next/server.js" : specifier, context);
  },
});
