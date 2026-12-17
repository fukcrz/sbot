import type { Bot } from "../types";
import { BOT_STATUS_LABEL } from "../lib/utils";

export function Avatar({
  bot,
  status,
}: {
  bot: Pick<Bot, "shape" | "color">;
  status?: Bot["status"];
}) {
  const face = (
    <span
      className={`face ${bot.shape}`}
      style={{ "--color": bot.color } as React.CSSProperties}
    />
  );
  if (!status) return face;
  return (
    <span
      className={`avatarWrap ${status} ${bot.shape}`}
      style={{ "--color": bot.color } as React.CSSProperties}
      title={BOT_STATUS_LABEL[status]}
    >
      {face}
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

export const AVATAR_SHAPES: [Bot["shape"], string][] = [
  ["circle", "圆形"],
  ["square", "圆角方形"],
  ["diamond", "菱形"],
  ["triangle", "三角形"],
];
