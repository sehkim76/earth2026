import type { ReactElement } from "react";
import Image from "next/image";
import type { LordId } from "@/lib/lord-roster";
import { cn } from "@/lib/utils";

interface CommanderPortraitProps {
  lordCharacter?: LordId;
  name?: string;
  compact?: boolean;
  className?: string;
}

export function CommanderPortrait({ lordCharacter, name, compact, className }: CommanderPortraitProps): ReactElement {
  return (
    <Image
      src={lordCharacter ? `/map-assets/lords/${lordCharacter}-portrait.webp` : "/markers/joseon-officer-portrait.webp"}
      alt={name ? `${name}의 초상` : ""}
      width={56}
      height={56}
      unoptimized
      className={cn(
        "shrink-0 rounded-md border border-[#ad8b54] bg-[radial-gradient(ellipse_at_top,#f7e8c5,#bfa477)]",
        compact ? "size-10" : "size-12 sm:size-14",
        className,
      )}
    />
  );
}
