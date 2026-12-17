import { useEffect, useMemo, useRef, useState } from "react";
import type { SelectOption } from "../types";
import { Avatar } from "./Avatar";
import { Icon } from "./Icon";
import { useAppStore } from "../store/appStore";
import { allBots } from "../lib/inherit";

interface Props {
  label: string;
  options: SelectOption[];
  value: string;
  onChange: (value: string) => void;
  searchable?: boolean;
}

export function CustomSelect({
  label,
  options,
  value,
  onChange,
  searchable = true,
}: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [pos, setPos] = useState<React.CSSProperties>({});
  const posTop = useRef<number | undefined>(undefined);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const servers = useAppStore((s) => s.servers);
  const bots = useMemo(() => allBots({ servers }), [servers]);

  const selected =
    options.find(([v]) => String(v) === String(value)) ||
    options[0] || ["", ""];

  const labelFor = (option: SelectOption) => {
    const bot = bots.find((b) => b.id === option[0]);
    return (
      <>
        {bot && <Avatar bot={bot} />}
        <span className="cut">{option[1]}</span>
      </>
    );
  };

  const showSearch = searchable && options.length >= 8;

  useEffect(() => {
    if (!open) return;
    const button = buttonRef.current;
    const menu = menuRef.current;
    if (!button || !menu) return;
    const r = button.getBoundingClientRect();
    posTop.current = r.top;
    const z = (button as any).currentCSSZoom || 1;
    const above =
      r.top > innerHeight - r.bottom &&
      innerHeight - r.bottom < menu.offsetHeight * z + 16;
    setPos({
      width: r.width / z,
      left: r.left / z,
      maxHeight: Math.min(315, ((above ? r.top : innerHeight - r.bottom) - 12) / z),
      [above ? "bottom" : "top"]:
        (above ? innerHeight - r.top : r.bottom) / z + 5,
    });
    const focusTarget =
      searchRef.current ||
      menu.querySelector<HTMLButtonElement>('[aria-selected="true"]') ||
      menu.querySelector<HTMLButtonElement>("button");
    focusTarget?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onDocClick = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) close();
    };
    const onScroll = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      const top = buttonRef.current?.getBoundingClientRect().top;
      if (top !== undefined && Math.abs(top - (posTop.current ?? 0)) > 1) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (["Escape", "Tab"].includes(e.key)) {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
        }
        close();
        buttonRef.current?.focus();
        return;
      }
      const items = [
        ...(menuRef.current?.querySelectorAll<HTMLButtonElement>(
          "button:not([hidden])",
        ) || []),
      ];
      if (e.key === "Enter" && (e.target as HTMLElement).matches("input")) {
        e.preventDefault();
        items[0]?.click();
      }
      if (["ArrowDown", "ArrowUp"].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        items[
          (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length
        ]?.focus();
      }
    };
    document.addEventListener("click", onDocClick);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("click", onDocClick);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const choose = (option: SelectOption) => {
    onChange(option[0]);
    setOpen(false);
    buttonRef.current?.focus({ preventScroll: true });
  };

  const filtered = options.filter((o) =>
    o[1].toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div
      className={`customSelect${open ? " open" : ""}`}
      ref={rootRef}
      data-name={label}
    >
      <button
        type="button"
        className="selectTrigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        disabled={!options.length}
        ref={buttonRef}
        onClick={(e) => {
          e.stopPropagation();
          setSearch("");
          setOpen((v) => !v);
        }}
      >
        <span className="selectedLabel line">{labelFor(selected)}</span>
        <Icon name="chevron-down" />
      </button>
      {open && (
        <div className="selectMenu" role="listbox" ref={menuRef} style={pos}>
          {showSearch && (
            <input
              type="search"
              placeholder="搜索"
              aria-label="搜索选项"
              ref={searchRef}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          )}
          {filtered.map((option, i) => {
            const isSelected = String(option[0]) === String(selected[0]);
            return (
              <button
                key={option[0] + i}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => choose(option)}
              >
                {labelFor(option)}
                {isSelected && <Icon name="check" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
