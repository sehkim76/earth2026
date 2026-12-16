import { redirect } from "next/navigation";
import { MassPractice } from "@/components/battle/mass/MassPractice";
import { getSafeServerSession } from "@/lib/auth-session";

export default async function FirstDrillPage() {
  const path = "/battle/first-drill";
  const session = await getSafeServerSession({ returnTo: path });
  if (!session?.user?.id) redirect("/?callbackUrl=" + encodeURIComponent(path));
  return <MassPractice drill />;
}
