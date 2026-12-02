import { redirect } from "next/navigation";
import { BattleDemo } from "@/components/battle/BattleDemo";
import { getSafeServerSession } from "@/lib/auth-session";

export default async function FirstDrillPage() {
  const path = "/battle/first-drill";
  const session = await getSafeServerSession({ returnTo: path });
  if (!session?.user?.id) redirect("/?callbackUrl=" + encodeURIComponent(path));
  return <BattleDemo drill kind="lord" level={1} tier={1} seed={1} />;
}
