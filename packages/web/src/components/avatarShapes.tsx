import type { Shape } from "../types";

type EyeSpec = { x1: number; x2: number; y: number; rx: number; ry: number };

const Eyes = ({ e }: { e: EyeSpec }) => (
  <g className="eyes">
    <ellipse cx={e.x1} cy={e.y} rx={e.rx} ry={e.ry} />
    <ellipse cx={e.x2} cy={e.y} rx={e.rx} ry={e.ry} />
  </g>
);

/* fit：把各形象轮廓统一放大/居中到约 98×98 的可见区域，避免不同形象大小不一 */
const FIGURES: Record<Shape, { fit: string; draw: () => React.ReactNode }> = {
  circle: {
    fit: "translate(-1.04 -1.04) scale(1.021)",
    draw: () => (
      <>
        <circle className="body" cx="50" cy="50" r="48" />
        <Eyes e={{ x1: 40, x2: 60, y: 44, rx: 4.8, ry: 9.4 }} />
      </>
    ),
  },
  square: {
    fit: "translate(-2.13 -2.13) scale(1.043)",
    draw: () => (
      <>
        <rect className="body" x="3" y="3" width="94" height="94" rx="30" />
        <Eyes e={{ x1: 40, x2: 60, y: 45, rx: 4.6, ry: 9.2 }} />
      </>
    ),
  },
  diamond: {
    fit: "translate(-22.06 -22.06) scale(1.441)",
    draw: () => (
      <>
        <rect
          className="body"
          x="16"
          y="16"
          width="68"
          height="68"
          rx="15"
          transform="rotate(45 50 50)"
        />
        <Eyes e={{ x1: 41, x2: 59, y: 47, rx: 4.4, ry: 8.8 }} />
      </>
    ),
  },
  triangle: {
    fit: "translate(-18.06 -13.97) scale(1.361)",
    draw: () => (
      <>
        <polygon
          className="body"
          points="50,14 86,80 14,80"
          stroke="var(--color)"
          strokeWidth="16"
          strokeLinejoin="round"
        />
        <Eyes e={{ x1: 41, x2: 59, y: 60, rx: 4.2, ry: 8.2 }} />
      </>
    ),
  },
  hexagon: {
    fit: "translate(-14.47 -14.47) scale(1.289)",
    draw: () => (
      <>
        <polygon
          className="body"
          points="50,12 84,31 84,69 50,88 16,69 16,31"
          stroke="var(--color)"
          strokeWidth="12"
          strokeLinejoin="round"
        />
        <Eyes e={{ x1: 41, x2: 59, y: 50, rx: 4.4, ry: 8.8 }} />
      </>
    ),
  },
  star: {
    fit: "translate(-11.25 -8.80) scale(1.225)",
    draw: () => (
      <>
        <polygon
          className="body"
          points="50,10 62.3,35 90,39 70,58.5 74.7,86 50,73 25.3,86 30,58.5 10,39 37.7,35"
          stroke="var(--color)"
          strokeWidth="8"
          strokeLinejoin="round"
        />
        <g transform="translate(84 15)">
          <path
            className="soft acc acc-spark"
            d="M0-6Q1-1 6 0Q1 1 0 6Q-1 1-6 0Q-1-1 0-6Z"
          />
        </g>
        <g transform="translate(15 74) scale(0.72)">
          <path
            className="soft acc acc-spark s2"
            d="M0-6Q1-1 6 0Q1 1 0 6Q-1 1-6 0Q-1-1 0-6Z"
          />
        </g>
        <Eyes e={{ x1: 42, x2: 58, y: 50, rx: 3.6, ry: 7.4 }} />
      </>
    ),
  },
  cat: {
    fit: "translate(-9.76 -13.34) scale(1.195)",
    draw: () => (
      <>
        <g className="body">
          <ellipse cx="50" cy="58" rx="40" ry="36" />
          <polygon
            points="20,42 26,12 46,28"
            stroke="var(--color)"
            strokeWidth="9"
            strokeLinejoin="round"
          />
          <polygon
            points="80,42 74,12 54,28"
            stroke="var(--color)"
            strokeWidth="9"
            strokeLinejoin="round"
          />
          <polygon className="soft" points="27,35 29,22 38,30" />
          <polygon className="soft" points="73,35 71,22 62,30" />
        </g>
        <Eyes e={{ x1: 40, x2: 60, y: 58, rx: 4.6, ry: 9 }} />
      </>
    ),
  },
  ghost: {
    fit: "translate(-13.64 -8.55) scale(1.273)",
    draw: () => (
      <>
        <g className="body">
          <path d="M12 74 V46 C12 24 29 8 50 8 C71 8 88 24 88 46 V74 Z" />
          <circle cx="21.5" cy="74" r="10" />
          <circle cx="40.5" cy="74" r="10" />
          <circle cx="59.5" cy="74" r="10" />
          <circle cx="78.5" cy="74" r="10" />
        </g>
        <Eyes e={{ x1: 40, x2: 60, y: 44, rx: 4.6, ry: 9 }} />
      </>
    ),
  },
  robot: {
    fit: "translate(-10.12 -6.82) scale(1.202)",
    draw: () => (
      <>
        <line
          x1="50"
          y1="30"
          x2="50"
          y2="17"
          stroke="var(--color)"
          strokeWidth="5"
          strokeLinecap="round"
        />
        <circle className="body acc acc-antenna" cx="50" cy="13" r="6.5" />
        <g className="body">
          <rect x="13" y="46" width="9" height="22" rx="4.5" />
          <rect x="78" y="46" width="9" height="22" rx="4.5" />
          <rect x="16" y="26" width="68" height="62" rx="19" />
        </g>
        <Eyes e={{ x1: 40, x2: 60, y: 55, rx: 4.8, ry: 9.2 }} />
      </>
    ),
  },
  cloud: {
    fit: "translate(-14.47 -19.63) scale(1.289)",
    draw: () => (
      <>
        <g className="body">
          <rect x="14" y="54" width="72" height="30" rx="15" />
          <circle cx="31" cy="56" r="19" />
          <circle cx="52" cy="48" r="24" />
          <circle cx="71" cy="57" r="17" />
        </g>
        <Eyes e={{ x1: 41, x2: 59, y: 64, rx: 4.4, ry: 8.6 }} />
      </>
    ),
  },
  bunny: {
    fit: "translate(-5.75 -4.69) scale(1.115)",
    draw: () => (
      <>
        <g className="body acc acc-ears">
          <rect
            x="25"
            y="6"
            width="17"
            height="48"
            rx="8.5"
            transform="rotate(-7 33 30)"
          />
          <rect
            x="58"
            y="6"
            width="17"
            height="48"
            rx="8.5"
            transform="rotate(7 67 30)"
          />
          <rect
            className="soft"
            x="30"
            y="14"
            width="7"
            height="30"
            rx="3.5"
            transform="rotate(-7 33 30)"
          />
          <rect
            className="soft"
            x="63"
            y="14"
            width="7"
            height="30"
            rx="3.5"
            transform="rotate(7 67 30)"
          />
        </g>
        <ellipse className="body" cx="50" cy="63" rx="34" ry="30" />
        <Eyes e={{ x1: 41, x2: 59, y: 63, rx: 4.4, ry: 8.4 }} />
      </>
    ),
  },
  flame: {
    fit: "translate(-4.44 -4.44) scale(1.089)",
    draw: () => (
      <>
        <path
          className="body"
          d="M52 5 C56 21 81 40 81 62 C81 81 67 95 50 95 C33 95 19 81 19 62 C19 49 29 39 37 31 C39 39 43 44 48 44 C46 30 48 15 52 5 Z"
        />
        <path
          className="soft acc acc-core"
          d="M50 68 C54 74 58 79 58 84 C58 89 55 92 50 92 C45 92 42 89 42 84 C42 79 46 74 50 68 Z"
        />
        <Eyes e={{ x1: 41, x2: 59, y: 62, rx: 4.2, ry: 8.4 }} />
      </>
    ),
  },
  flower: {
    fit: "translate(-8.33 -8.33) scale(1.167)",
    draw: () => (
      <>
        {/* 花朵：五瓣花冠 + 浅色花心，花瓣不再整组旋转（配件动效只在运行中出现），视觉元素比原来的六瓣更少 */}
        <g className="body">
          <circle cx="50" cy="20" r="15" />
          <circle cx="78.5" cy="40.7" r="15" />
          <circle cx="67.6" cy="74.3" r="15" />
          <circle cx="32.4" cy="74.3" r="15" />
          <circle cx="21.5" cy="40.7" r="15" />
        </g>
        <circle className="soft" cx="50" cy="52" r="24" />
        <Eyes e={{ x1: 42, x2: 58, y: 52, rx: 3.8, ry: 7.8 }} />
      </>
    ),
  },
  mushroom: {
    fit: "translate(-9.76 -12.15) scale(1.195)",
    draw: () => (
      <>
        <rect className="body" x="33" y="54" width="34" height="38" rx="14" />
        <path
          className="body"
          d="M9 57 C9 31 27 12 50 12 C73 12 91 31 91 57 C91 62 87 64 82 64 L18 64 C13 64 9 62 9 57 Z"
        />
        <g className="soft">
          <circle cx="26" cy="40" r="5" />
          <circle cx="74" cy="36" r="4" />
          <circle cx="52" cy="24" r="3.4" />
        </g>
        <Eyes e={{ x1: 41, x2: 59, y: 46, rx: 4.4, ry: 8.4 }} />
      </>
    ),
  },
  octopus: {
    fit: "translate(-14.47 -17.05) scale(1.289)",
    draw: () => (
      <>
        <g className="body acc acc-legs">
          <rect x="15" y="58" width="15" height="32" rx="7.5" />
          <rect x="34" y="60" width="15" height="30" rx="7.5" />
          <rect x="53" y="60" width="15" height="30" rx="7.5" />
          <rect x="71" y="58" width="15" height="32" rx="7.5" />
        </g>
        <path
          className="body"
          d="M13 58 C13 32 29 14 50 14 C71 14 87 32 87 58 C87 66 82 70 74 70 L26 70 C18 70 13 66 13 58 Z"
        />
        <Eyes e={{ x1: 40, x2: 60, y: 44, rx: 4.6, ry: 9 }} />
      </>
    ),
  },
  bear: {
    fit: "translate(-9.76 -13.34) scale(1.195)",
    draw: () => (
      <>
        <g className="body">
          <circle cx="22" cy="25" r="13" />
          <circle cx="78" cy="25" r="13" />
        </g>
        <g className="soft">
          <circle cx="22" cy="25" r="6" />
          <circle cx="78" cy="25" r="6" />
        </g>
        <circle className="body" cx="50" cy="56" r="38" />
        <Eyes e={{ x1: 40, x2: 60, y: 56, rx: 4.4, ry: 8.6 }} />
      </>
    ),
  },
};

export function AvatarFigure({ shape }: { shape: Shape }) {
  const fig = FIGURES[shape] || FIGURES.circle;
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      <g transform={fig.fit}>{fig.draw()}</g>
    </svg>
  );
}

export const AVATAR_SHAPES: [Shape, string][] = [
  ["circle", "圆形"],
  ["square", "圆角方形"],
  ["diamond", "菱形"],
  ["triangle", "三角形"],
  ["hexagon", "六边形"],
  ["star", "星星"],
  ["cat", "猫咪"],
  ["ghost", "幽灵"],
  ["robot", "机器人"],
  ["cloud", "云朵"],
  ["bunny", "兔子"],
  ["flame", "火苗"],
  ["flower", "花朵"],
  ["mushroom", "蘑菇"],
  ["octopus", "章鱼"],
  ["bear", "小熊"],
];
