import type { Bot, TaskKind } from "../types";
import { BOT_STATUS_LABEL, TASK_LABEL } from "../lib/utils";
import { AvatarFigure, AVATAR_SHAPES } from "./avatarShapes";

type AvatarBot = Pick<Bot, "shape" | "color"> &
  Partial<Pick<Bot, "activity" | "unread" | "messages">>;

export type AvatarState = "pending" | "running" | "idle";

export function avatarState(
  bot: AvatarBot,
  status: Bot["status"],
): {
  state: AvatarState;
  task: TaskKind;
  workers: number;
  label: string;
} {
  const pending = !!bot.messages?.some((m) => m.question && !m.answered);
  const task: TaskKind = bot.activity?.task ?? "chat";
  const workers = Math.max(1, bot.activity?.workers ?? 1);
  if (pending)
    return { state: "pending", task, workers: 1, label: "待你回答" };
  if (status === "running")
    return {
      state: "running",
      task,
      workers,
      label: `${BOT_STATUS_LABEL.running} · ${TASK_LABEL[task]}${
        workers > 1 ? ` · ${workers} 个 Worker` : ""
      }`,
    };
  return {
    state: "idle",
    task,
    workers: 1,
    label: bot.unread
      ? `${BOT_STATUS_LABEL.idle} · 有新消息`
      : BOT_STATUS_LABEL.idle,
  };
}

export function Avatar({
  bot,
  status,
}: {
  bot: AvatarBot;
  status?: Bot["status"];
}) {
  const style = { "--color": bot.color } as React.CSSProperties;
  if (!status)
    return (
      <span className={`face ${bot.shape}`} style={style}>
        <AvatarFigure shape={bot.shape} />
      </span>
    );

  const { state, task, workers, label } = avatarState(bot, status);
  const copies =
    state === "running" ? Math.min(Math.max(workers - 1, 0), 3) : 0;
  return (
    <span
      className={`avatarWrap ${state}${bot.unread ? " hasUnread" : ""} ${bot.shape}`}
      data-task={state === "running" ? task : undefined}
      data-workers={state === "running" ? Math.min(workers, 4) : undefined}
      style={style}
      title={label}
    >
      {Array.from({ length: copies }, (_, i) => (
        <span
          key={i}
          className={`face copy ${bot.shape}`}
          data-copy={i + 1}
          style={style}
          aria-hidden="true"
        >
          <AvatarFigure shape={bot.shape} />
        </span>
      ))}
      <span className={`face ${bot.shape}`} style={style}>
        <AvatarFigure shape={bot.shape} />
      </span>
    </span>
  );
}

export const PROFILE_COLORS = [
  "#50b9a8",
  "#ffa939",
  "#875cf6",
  "#397cea",
  "#f07198",
  "#e96635",
];

const shuffle = <T,>(list: T[]): T[] => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

/**
 * 随机挑一个外观组合，尽量避开已有 Bot 用过的组合。
 * 先按组合（颜色 + 形状）去重，其次避开已用颜色、已用形状，最后才接受重复。
 */
export function randomAppearance(
  used: Pick<Bot, "color" | "shape">[],
): { color: string; shape: Bot["shape"] } {
  const combos = shuffle(
    PROFILE_COLORS.flatMap((color) =>
      AVATAR_SHAPES.map(([shape]) => ({ color, shape })),
    ),
  );
  const usedCombos = new Set(used.map((b) => `${b.color}|${b.shape}`));
  const usedColors = new Set(used.map((b) => b.color));
  const usedShapes = new Set(used.map((b) => b.shape));
  return (
    combos.find((c) => !usedCombos.has(`${c.color}|${c.shape}`)) ??
    combos.find((c) => !usedColors.has(c.color)) ??
    combos.find((c) => !usedShapes.has(c.shape)) ??
    combos[0]
  );
}

export { AVATAR_SHAPES };
