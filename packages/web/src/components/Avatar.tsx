import type { Bot } from "../types";

export function Avatar({
  bot,
}: {
  bot: Pick<Bot, "shape" | "color">;
}) {
  return (
    <span
      className={`face ${bot.shape}`}
      style={{ "--color": bot.color } as React.CSSProperties}
    />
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
