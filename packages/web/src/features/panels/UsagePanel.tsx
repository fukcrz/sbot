import { useAppStore, currentBot } from "../../store/appStore";
import { CustomSelect } from "../../components/CustomSelect";
import type { SelectOption } from "../../types";

interface UsageSpec {
  label: string;
  chartTitle: string;
  labels: string[];
  input?: number[];
  output?: number[];
  totalInput?: number;
  totalOutput?: number;
  phase?: number;
  unknown: number;
}

const specs: Record<string, UsageSpec> = {
  today: {
    label: "今天",
    chartTitle: "每小时用量",
    labels: ["00", "02", "04", "06", "08", "10", "12", "14", "16", "18", "20", "22"],
    input: [0.1, 0.06, 0.08, 0.12, 0.25, 0.39, 0.44, 0.37, 0.31, 0.28, 0.25, 0.19],
    output: [0.03, 0.02, 0.03, 0.05, 0.1, 0.15, 0.17, 0.14, 0.11, 0.1, 0.09, 0.07],
    unknown: 1,
  },
  yesterday: {
    label: "昨天",
    chartTitle: "每小时用量",
    labels: ["00", "02", "04", "06", "08", "10", "12", "14", "16", "18", "20", "22"],
    input: [0.08, 0.05, 0.07, 0.14, 0.27, 0.43, 0.48, 0.4, 0.34, 0.3, 0.28, 0.28],
    output: [0.03, 0.02, 0.03, 0.05, 0.1, 0.16, 0.18, 0.15, 0.12, 0.12, 0.12, 0.1],
    unknown: 2,
  },
  week: {
    label: "本周",
    chartTitle: "每日用量",
    labels: ["周一", "周二", "周三", "周四", "周五", "周六", "周日"],
    input: [1.48, 1.72, 1.61, 1.54, 1.83, 1.52, 1.6],
    output: [0.53, 0.62, 0.58, 0.57, 0.7, 0.64, 0.64],
    unknown: 3,
  },
  lastWeek: {
    label: "上周",
    chartTitle: "每日用量",
    labels: ["周一", "周二", "周三", "周四", "周五", "周六", "周日"],
    input: [1.36, 1.55, 1.48, 1.62, 1.7, 1.52, 1.57],
    output: [0.49, 0.56, 0.53, 0.59, 0.61, 0.57, 0.61],
    unknown: 2,
  },
  month: {
    label: "本月",
    chartTitle: "每日用量",
    labels: Array.from({ length: 30 }, (_, i) => `${i + 1}日`),
    totalInput: 28.6e6,
    totalOutput: 10.44e6,
    phase: 0.4,
    unknown: 5,
  },
  lastMonth: {
    label: "上月",
    chartTitle: "每日用量",
    labels: Array.from({ length: 30 }, (_, i) => `${i + 1}日`),
    totalInput: 33.4e6,
    totalOutput: 12.18e6,
    phase: 2.3,
    unknown: 4,
  },
  all: {
    label: "累计",
    chartTitle: "每月用量",
    labels: ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"],
    totalInput: 146.8e6,
    totalOutput: 53.7e6,
    phase: 1.1,
    unknown: 12,
  },
};

const rangeOptions: SelectOption[] = [
  ["today", "今天"],
  ["yesterday", "昨天"],
  ["week", "本周"],
  ["lastWeek", "上周"],
  ["month", "本月"],
  ["lastMonth", "上月"],
  ["all", "累计"],
];

function formatToken(value: number) {
  if (value >= 1e9) return `${(value / 1e9).toFixed(2).replace(/\.?0+$/, "")}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(1).replace(/\.?0+$/, "")}K`;
  return String(value);
}

function niceMax(value: number) {
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const step =
    [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(
      (candidate) => normalized <= candidate,
    ) || 10;
  return step * magnitude;
}

export function UsagePanel() {
  const store = useAppStore();
  const bot = currentBot(store);
  if (!bot) return null;
  const selected = bot.usageRange && specs[bot.usageRange] ? bot.usageRange : "week";
  const spec = specs[selected];
  let series: { label: string; input: number; output: number }[];
  if (spec.input) {
    series = spec.labels.map((label, i) => ({
      label,
      input: Math.round(spec.input![i] * 1e6),
      output: Math.round(spec.output![i] * 1e6),
    }));
  } else {
    const phase = spec.phase ?? 0;
    const rawInput = spec.labels.map(
      (_, i) =>
        1 + 0.26 * Math.sin(i * 1.37 + phase) + 0.1 * Math.cos(i * 0.61 + phase),
    );
    const rawOutput = spec.labels.map(
      (_, i) => 0.82 + 0.22 * Math.sin(i * 1.71 + phase + 0.8),
    );
    const sum = (list: number[]) => list.reduce((total, value) => total + value, 0);
    const sumInput = sum(rawInput);
    const sumOutput = sum(rawOutput);
    series = spec.labels.map((label, i) => ({
      label,
      input: Math.round((rawInput[i] / sumInput) * spec.totalInput!),
      output: Math.round((rawOutput[i] / sumOutput) * spec.totalOutput!),
    }));
  }
  const totals = {
    input: series.reduce((total, item) => total + item.input, 0),
    output: series.reduce((total, item) => total + item.output, 0),
    unknown: spec.unknown,
  };
  const models = [
    {
      name: "claude-sonnet-4-5",
      input: Math.round(totals.input * 0.64),
      output: Math.round(totals.output * 0.64),
    },
    {
      name: "gpt-5",
      input: totals.input - Math.round(totals.input * 0.64),
      output: totals.output - Math.round(totals.output * 0.64),
    },
  ];

  const width = 340;
  const height = 168;
  const left = 38;
  const right = 6;
  const top = 10;
  const bottom = 28;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const max = Math.max(...series.map((item) => item.input + item.output), 1);
  const yMax = niceMax(max);
  const slot = plotWidth / series.length;
  const barWidth = Math.max(2.5, Math.min(18, slot * 0.56));
  const labelEvery =
    series.length <= 8 ? 1 : series.length <= 12 ? 2 : Math.ceil(series.length / 7);

  return (
    <>
      <div className="usageToolbar">
        <div className="field">
          <span>时间范围</span>
          <CustomSelect
            label="时间范围"
            options={rangeOptions}
            value={selected}
            onChange={(range) => store.updateBotUsageRange(range)}
            searchable={false}
          />
        </div>
      </div>
      <div className="usageTotals">
        <div>
          <small>输入 Token</small>
          <strong>{formatToken(totals.input)}</strong>
        </div>
        <div>
          <small>输出 Token</small>
          <strong>{formatToken(totals.output)}</strong>
        </div>
        <div>
          <small>用量未知</small>
          <strong>{totals.unknown} 次</strong>
        </div>
      </div>
      <section className="usageSection">
        <div className="usageSectionHead">
          <h3>{spec.chartTitle}</h3>
          <div className="usageLegend">
            <span>
              <i />
              输入
            </span>
            <span>
              <i />
              输出
            </span>
          </div>
        </div>
        <svg
          className="usageChart"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={spec.chartTitle}
        >
          <defs>
            <linearGradient id="usageInput" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#58d1b5" />
              <stop offset="1" stopColor="#2b9d86" />
            </linearGradient>
            <linearGradient id="usageOutput" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#ffc86d" />
              <stop offset="1" stopColor="#dc8d27" />
            </linearGradient>
          </defs>
          {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
            const y = top + plotHeight * (1 - ratio);
            return (
              <line
                key={ratio}
                x1={left}
                y1={y}
                x2={width - right}
                y2={y}
                className="usageGridLine"
              />
            );
          })}
          {series.map((item, index) => {
            const x = left + slot * index + (slot - barWidth) / 2;
            const total = item.input + item.output;
            const totalHeight = (total / yMax) * plotHeight;
            const inputHeight = total ? (item.input / total) * totalHeight : 0;
            const outputHeight = totalHeight - inputHeight;
            const baseY = top + plotHeight;
            const inputY = baseY - inputHeight;
            const outputY = inputY - outputHeight;
            const showLabel = index % labelEvery === 0 || index === series.length - 1;
            return (
              <g key={item.label + index}>
                <title>{`${item.label} · 输入 ${formatToken(item.input)} · 输出 ${formatToken(item.output)}`}</title>
                {total ? (
                  <>
                    <rect
                      x={x}
                      y={inputY}
                      width={barWidth}
                      height={Math.max(1, inputHeight)}
                      rx={Math.min(3, barWidth / 2)}
                      fill="url(#usageInput)"
                    />
                    <rect
                      x={x}
                      y={outputY}
                      width={barWidth}
                      height={Math.max(1, outputHeight)}
                      rx={Math.min(2, barWidth / 2)}
                      fill="url(#usageOutput)"
                    />
                  </>
                ) : null}
                {showLabel && (
                  <text
                    x={x + barWidth / 2}
                    y={height - 8}
                    textAnchor="middle"
                    className="usageAxisLabel"
                  >
                    {item.label}
                  </text>
                )}
              </g>
            );
          })}
          {[0, 0.5, 1].map((ratio) => {
            const y = top + plotHeight * (1 - ratio) + 3;
            return (
              <text
                key={ratio}
                x={left - 7}
                y={y}
                textAnchor="end"
                className="usageAxisLabel"
              >
                {ratio ? formatToken(yMax * ratio) : "0"}
              </text>
            );
          })}
        </svg>
      </section>
      <section className="usageSection">
        <h3>按模型</h3>
        {models.map((m) => (
          <div className="usageRow" key={m.name}>
            <span className="grow">
              {m.name}
              <small>
                输入 {formatToken(m.input)} · 输出 {formatToken(m.output)}
              </small>
            </span>
            <strong>{formatToken(m.input + m.output)}</strong>
          </div>
        ))}
      </section>
    </>
  );
}
