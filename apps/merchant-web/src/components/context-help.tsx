'use client';

import * as React from 'react';
import { createPortal } from 'react-dom';
import { CircleHelp } from 'lucide-react';

/** A fixed portal prevents help text from being clipped by scrollable dialogs. */
export function ContextHelp({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const [position, setPosition] = React.useState({ left: 8, top: 8 });
  const trigger = React.useRef<HTMLButtonElement>(null);
  const popup = React.useRef<HTMLDivElement>(null);
  const id = React.useId();
  React.useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(320, window.innerWidth - 16);
      const height = popup.current?.offsetHeight ?? 100;
      setPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), top: rect.bottom + height + 8 > window.innerHeight ? Math.max(8, rect.top - height - 6) : rect.bottom + 6 });
    };
    const outside = (e: PointerEvent) => { if (!trigger.current?.contains(e.target as Node) && !popup.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); trigger.current?.focus(); } };
    place(); window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', key, true); };
  }, [open]);
  return <><button ref={trigger} type="button" aria-label={`Ajuda: ${label}`} aria-expanded={open} aria-describedby={open ? id : undefined} className="inline-flex align-middle text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" onMouseEnter={() => setOpen(true)} onMouseLeave={() => { if (document.activeElement !== trigger.current) setOpen(false); }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onClick={e => { e.preventDefault(); e.stopPropagation(); setOpen(true); }}><CircleHelp className="h-4 w-4" /></button>{open && createPortal(<div ref={popup} id={id} role="tooltip" style={{ position: 'fixed', left: position.left, top: position.top, width: 'min(320px, calc(100vw - 16px))' }} className="z-[100] rounded-lg border border-border bg-popover p-3 text-xs text-popover-foreground shadow-lg">{children}</div>, document.body)}</>;
}
