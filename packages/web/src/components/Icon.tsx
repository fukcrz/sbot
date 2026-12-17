import type { CSSProperties, SVGProps } from "react";
import {
  Activity,
  Archive,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Bell,
  Brain,
  CalendarClock,
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleX,
  Contact,
  Copy,
  Cpu,
  Download,
  Eye,
  File,
  FileJson,
  FileText,
  GitBranch,
  HardDrive,
  History,
  Info,
  Keyboard,
  Layers,
  ListChecks,
  Loader,
  Maximize,
  MessagesSquare,
  Monitor,
  Music,
  Palette,
  PanelLeft,
  PanelRight,
  Pencil,
  Play,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ScrollText,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  Trash2,
  Upload,
  UserRound,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

export type IconName =
  | "activity" | "archive" | "arrow-down" | "arrow-left-right" | "arrow-up"
  | "bell" | "brain" | "calendar-clock" | "chart-no-axes-combined" | "check"
  | "chevron-down" | "chevron-left" | "chevron-right" | "circle-check"
  | "circle-x" | "contact" | "copy" | "cpu" | "download" | "eye" | "file"
  | "file-json" | "file-text" | "git-branch" | "hard-drive" | "history"
  | "info" | "keyboard" | "layers" | "list-checks" | "loader" | "maximize"
  | "messages-square" | "monitor" | "music" | "palette" | "panel-left"
  | "panel-right" | "pencil" | "play" | "plug" | "plus" | "puzzle"
  | "refresh-cw" | "rotate-ccw" | "rotate-cw" | "scroll-text" | "search"
  | "server" | "settings" | "sliders-horizontal" | "trash-2"
  | "upload" | "user-round" | "x" | "zoom-in" | "zoom-out";

const map = {
  activity: Activity,
  archive: Archive,
  "arrow-down": ArrowDown,
  "arrow-left-right": ArrowLeftRight,
  "arrow-up": ArrowUp,
  bell: Bell,
  brain: Brain,
  "calendar-clock": CalendarClock,
  "chart-no-axes-combined": ChartNoAxesCombined,
  check: Check,
  "chevron-down": ChevronDown,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  "circle-check": CircleCheck,
  "circle-x": CircleX,
  contact: Contact,
  copy: Copy,
  cpu: Cpu,
  download: Download,
  eye: Eye,
  file: File,
  "file-json": FileJson,
  "file-text": FileText,
  "git-branch": GitBranch,
  "hard-drive": HardDrive,
  history: History,
  info: Info,
  keyboard: Keyboard,
  layers: Layers,
  "list-checks": ListChecks,
  loader: Loader,
  maximize: Maximize,
  "messages-square": MessagesSquare,
  monitor: Monitor,
  music: Music,
  palette: Palette,
  "panel-left": PanelLeft,
  "panel-right": PanelRight,
  pencil: Pencil,
  play: Play,
  plug: Plug,
  plus: Plus,
  puzzle: Puzzle,
  "refresh-cw": RefreshCw,
  "rotate-ccw": RotateCcw,
  "rotate-cw": RotateCw,
  "scroll-text": ScrollText,
  search: Search,
  server: Server,
  settings: Settings,
  "sliders-horizontal": SlidersHorizontal,
  "trash-2": Trash2,
  upload: Upload,
  "user-round": UserRound,
  x: X,
  "zoom-in": ZoomIn,
  "zoom-out": ZoomOut,
} as const;

export function Icon({
  name,
  ...props
}: { name: IconName } & SVGProps<SVGSVGElement>) {
  const Component = map[name];
  return <Component {...props} />;
}

export type FaceStyle = CSSProperties & { "--color": string };
