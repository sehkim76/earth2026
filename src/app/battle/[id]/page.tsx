import { redirect } from "next/navigation";
import { MassBattleScreen } from "@/components/battle/mass/MassBattleScreen";
import { getSafeServerSession } from "@/lib/auth-session";

export default async function EncounterPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const path = `/battle/${encodeURIComponent(id)}`;
  const session = await getSafeServerSession({ returnTo: path });
  if (!session?.user?.id) redirect(`/?callbackUrl=${encodeURIComponent(path)}`);
  return <MassBattleScreen battleId={id} />;
}
