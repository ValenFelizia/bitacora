import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, RotateCcw } from "lucide-react";
import type { ModelState } from "../../server/src/contracts";
import { NO_MODELS } from "../../server/src/models";

const focusRing =
  "focus-visible:outline-2 focus-visible:outline-ink focus-visible:outline-offset-2";

function effortNote(effortText: string): string {
  if (/\bmuy alto\b|\bm[aá]ximo\b/i.test(effortText)) {
    return "Se toma más tiempo para pensar a fondo antes de responder.";
  }
  if (/\bbajo\b/i.test(effortText)) {
    return "Responde más rápido.";
  }
  if (/\bmedio\b/i.test(effortText)) {
    return "Equilibra velocidad y detalle antes de responder.";
  }
  if (/\balto\b/i.test(effortText)) {
    return "Piensa más antes de responder (tarda un poco más).";
  }
  return "Piensa según el nivel del modelo antes de responder.";
}

/**
 * Shows which model works on the requests and lets the user pick another one.
 * The choice is the same for every work and applies from the next request.
 */
export function ModelPicker({
  model,
  disabled,
  onChoose,
  onRefresh,
}: {
  model: ModelState;
  disabled: boolean;
  onChoose: (id: string) => void;
  /** Asks for the account's list again; the server skips it when the one on hand is fresh. */
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const items = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]') ?? [])];

  function close(restoreFocus: boolean) {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    const current = items().find((item) => item.getAttribute("aria-checked") === "true");
    (current ?? items()[0])?.focus();
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) close(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  useEffect(() => {
    // The list arrived with the menu open: «Volver a intentar» is gone, so
    // the focus goes to the model in use instead of falling to the page.
    if (!open || menu.current?.contains(document.activeElement)) return;
    items().find((item) => item.getAttribute("aria-checked") === "true")?.focus();
  }, [model.choices.length]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  function onMenuKey(event: React.KeyboardEvent) {
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    const move = (to: number) => {
      event.preventDefault();
      list[(to + list.length) % list.length]?.focus();
    };
    if (event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowUp") move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(list.length - 1);
    else if (event.key === "Escape") {
      // Closes the menu only, not a drawer or a preview underneath.
      event.stopPropagation();
      event.preventDefault();
      close(true);
    } else if (event.key === "Tab") close(false);
  }

  const choices = model.choices.length ? model.choices : [model.current];
  const note = effortNote(model.effortText);
  return (
    <div className="min-w-0">
      <button
        ref={trigger}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Modelo: ${model.current.name}. ${note} Cambiar modelo`}
        title="Cambiar el modelo"
        onClick={() => {
          if (!open) onRefresh();
          setOpen((value) => !value);
        }}
        className={`inline-flex max-w-full items-center gap-1 h-[36px] max-[959px]:h-[40px] px-2 rounded-[6px] text-[13px] text-ink hover:bg-soft cursor-pointer disabled:opacity-40 disabled:cursor-default transition-colors duration-150 ${focusRing}`}
      >
        <span className="truncate font-bold">{model.current.name}</span>
        <ChevronDown size={16} strokeWidth={1.75} className="text-muted shrink-0" aria-hidden="true" />
      </button>
      {open && (
        <div
          className="pointer-events-none flex flex-col justify-end"
          style={{
            position: "fixed",
            positionAnchor: "--composer",
            top: "0.5rem",
            bottom: "anchor(top)",
            left: "anchor(left)",
            width: "min(380px, anchor-size(width))",
            marginBottom: "0.5rem",
            zIndex: 20,
          } as React.CSSProperties}
        >
          <div
            ref={menu}
            role="menu"
            aria-label="Elegir modelo"
            onKeyDown={onMenuKey}
            className="pointer-events-auto max-h-full overflow-y-auto rounded-[6px] border border-line bg-surface p-1"
          >
          <p className="px-3 pt-2 pb-1.5 text-[13px] text-muted">Con qué modelo trabajo</p>
          {choices.map((choice) => {
            const selected = choice.id === model.current.id;
            return (
              <button
                key={choice.id}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => {
                  if (!selected) onChoose(choice.id);
                  close(true);
                }}
                className={`w-full grid grid-cols-[18px_minmax(0,1fr)] gap-2.5 items-start px-3 py-2 rounded-[6px] text-left cursor-pointer hover:bg-soft transition-colors duration-150 ${focusRing}`}
              >
                <span className="mt-[3px] text-ink">
                  {selected && <Check size={18} strokeWidth={1.75} aria-hidden="true" />}
                </span>
                <span className="min-w-0 flex flex-col">
                  <span className="text-[15px] text-ink">
                    <span className="font-bold">{choice.name}</span>
                    {choice.recommended && <span className="text-[13px] text-muted"> · Recomendado</span>}
                  </span>
                  <span className="text-[13px] text-muted leading-snug">{choice.description}</span>
                </span>
              </button>
            );
          })}
          {model.choices.length ? (
            <p className="mt-1 border-t border-line px-3 pt-2 pb-1.5 text-[13px] text-muted leading-snug">
              {`${note} El cambio vale para todos tus trabajos desde el próximo pedido.`}
            </p>
          ) : model.listed ? (
            <p role="status" className="mt-1 border-t border-line px-3 pt-2 pb-1.5 text-[13px] text-muted leading-snug">
              {`${NO_MODELS} Si pedís algo, lo intento con este.`}
            </p>
          ) : (
            <div className="mt-1 border-t border-line px-3 pt-2 pb-2 flex flex-col items-start gap-2">
              <p role="status" className="text-[13px] text-muted leading-snug">
                {model.listing
                  ? "Buscando modelos…"
                  : "No pude traer los modelos de tu cuenta. Trabajo con este."}
              </p>
              <button
                type="button"
                role="menuitem"
                aria-disabled={model.listing}
                onClick={() => {
                  if (!model.listing) onRefresh();
                }}
                className={`inline-flex items-center justify-center gap-2 px-3 py-1.5 rounded-[6px] border border-ink bg-surface text-ink font-bold text-[13px] hover:bg-soft cursor-pointer aria-disabled:opacity-40 aria-disabled:cursor-default transition-colors duration-150 ${focusRing}`}
              >
                <RotateCcw size={16} strokeWidth={1.75} aria-hidden="true" />
                Volver a intentar
              </button>
            </div>
          )}
          </div>
        </div>
      )}
    </div>
  );
}
