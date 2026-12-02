"use client";

import { useEffect, useId, useRef, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { Flag, Handshake, Shield, Trophy } from "lucide-react";
import Image from "next/image";
import "@/app/game-result.css";

interface GameResultPanelProps {
  outcome: "castle" | "pending" | "victory" | "defeat" | "draw";
  title: string;
  subject: string;
  image?: string;
  children?: ReactNode;
  actions: ReactNode;
  onDismiss: () => void;
}

export function GameResultPanel({ outcome, title, subject, image, children, actions, onDismiss }: GameResultPanelProps): ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const celebratory = outcome === "castle" || outcome === "victory";
  const Icon = outcome === "victory" ? Trophy : outcome === "defeat" ? Shield : outcome === "draw" ? Handshake : Flag;

  useEffect(() => {
    const panel = dialog.current;
    panel?.showModal();
    return () => panel?.close();
  }, []);

  return (
    <dialog ref={dialog} aria-labelledby={titleId} className="game-result" data-outcome={outcome}
      onCancel={event => { event.preventDefault(); onDismiss(); }}>
      <div className="game-result-interior">
        <div className="game-result-emblem" aria-hidden="true">
          {celebratory && Array.from({ length: 12 }, (_, i) => (
            <i key={i} style={{ "--angle": `${i * 30 + 15}deg`, "--reach": i % 2 ? "66px" : "83px" } as CSSProperties} />
          ))}
          <span>{image ? <Image src={image} width={86} height={86} alt="" unoptimized /> : <Icon size={48} strokeWidth={1.7} />}</span>
        </div>
        <h2 id={titleId}>{title}</h2>
        <p className="game-result-subject">{subject}</p>
        {children && <div className="game-result-details">{children}</div>}
        <div className="game-result-actions">{actions}</div>
      </div>
    </dialog>
  );
}
