"use client";

import { useId, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";

type Tone = "green" | "gold" | "red" | "blue" | "paper";

interface GameButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: Tone;
  size?: "sm" | "md" | "lg";
  icon?: ReactNode;
  /** 화면에서 가장 중요한 버튼 하나에만 */
  shine?: boolean;
}

export function GameButton({ tone = "green", size = "md", icon, shine, className, children, type = "button", ...rest }: GameButtonProps): ReactElement {
  return (
    <button type={type} data-tone={tone} data-size={size} className={cn("gx-btn", shine && "gx-shine", className)} {...rest}>
      {icon}
      {children}
    </button>
  );
}

/** 둥근 그림 단추. 이름은 아래 작은 글자와 화면 읽기에 쓴다. */
export function RoundButton({ label, caption = true, tone, className, children, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & {
  label: string;
  caption?: boolean;
  tone?: "red" | "blue" | "green";
}): ReactElement {
  return (
    <span className={cn("inline-flex flex-col items-center", className)}>
      <button type="button" aria-label={label} title={label} data-tone={tone} className="gx-round" {...rest}>{children}</button>
      {caption ? <span aria-hidden="true" className="gx-round-label">{label}</span> : null}
    </span>
  );
}

export function CloseButton({ onClick, label = "닫기", disabled, className }: { onClick: () => void; label?: string; disabled?: boolean; className?: string }): ReactElement {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className={cn("gx-close ml-auto", className)}>
      <X aria-hidden="true" size={26} strokeWidth={4} />
    </button>
  );
}

/** 긴 설명은 ? 단추 뒤에 둔다. flex-wrap 안에 넣으면 설명이 다음 줄에 펼쳐진다. */
export function HelpTip({ children, label = "설명" }: { children: ReactNode; label?: string }): ReactElement {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button type="button" aria-label={label} aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen((v) => !v)} className="gx-help">?</button>
      {open ? <span id={id} role="note" className="gx-help-text order-last block">{children}</span> : null}
    </>
  );
}

export function GameBar({ value, label, tone = "green", busy, children, className, style }: {
  /** 0~100 */
  value: number;
  label: string;
  tone?: "green" | "gold" | "red" | "blue";
  busy?: boolean;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}): ReactElement {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}
      data-tone={tone} data-busy={busy} className={cn("gx-bar", className)} style={style}>
      <i style={{ width: `${pct}%` }} />
      {children !== undefined ? <span>{children}</span> : null}
    </div>
  );
}

export function LevelBadge({ level, className }: { level: number; className?: string }): ReactElement {
  return <span className={cn("gx-level", className)}><span className="sr-only">레벨 {level}</span><span aria-hidden="true">Lv.{level}</span></span>;
}
