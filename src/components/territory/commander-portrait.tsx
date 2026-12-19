import type { ReactElement } from "react";
import Image from "next/image";
import type { LordId } from "@/lib/lord-roster";
import { OfficerPortrait } from "@/components/territory/officer-portrait";
import { cn } from "@/lib/utils";

interface CommanderPortraitProps {
  lordCharacter?: LordId;
  name?: string;
  compact?: boolean;
  className?: string;
  /** 장군(부대) id. 주면 장군마다 다른 얼굴을 그린다 */
  seed?: string;
}

export function CommanderPortrait({ lordCharacter, name, compact, className, seed }: CommanderPortraitProps): ReactElement {
  const frame = cn(
    "shrink-0 overflow-hidden rounded-2xl border-2 border-[#b98a45] bg-[radial-gradient(ellipse_at_top,#fff4cf,#d9ae68)]",
    compact ? "size-12" : "size-16",
    className,
  );
  if (!lordCharacter && seed) {
    return <OfficerPortrait seed={seed} title={name ? `${name}의 초상` : undefined} className={frame} />;
  }
  return (
    <Image
      src={lordCharacter ? `/map-assets/lords/${lordCharacter}-portrait.webp` : "/markers/joseon-officer-portrait.webp"}
      alt={name ? `${name}의 초상` : ""}
      width={56}
      height={56}
      unoptimized
      className={frame}
    />
  );
}
