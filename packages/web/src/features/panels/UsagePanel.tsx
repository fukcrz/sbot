import { useEffect } from "react";
import { useAppStore, currentBot } from "../../store/appStore";
import { CustomSelect } from "../../components/CustomSelect";
import type { Bot, SelectOption, UsageRange } from "../../types";

/** 将用量记录里的实际调用标识映射为界面上的「供应商名/模型名」 */
function usageModelLabel(bot: Bot, providerKey: string, modelKey: string) {
  const raw = `${providerKey}/${modelKey}`;
  if (!bot.providers.length) return raw;
  const id = providerKey.includes(":")
    ? providerKey.slice(providerKey.lastIndexOf(":") + 1)
    : providerKey;
  const provider = bot.providers.find(
    (item) => item.id === providerKey || item.id === id,
  );
  if (!provider) return raw;
  const model = provider.models.find(
    (item) => item.model === modelKey || item.id === modelKey,
  );
  return `${provider.name}/${model?.name || modelKey}`;
}

const rangeOptions: SelectOption[] = [
  ["today", "今天"],
  ["yesterday", "昨天"],
  ["week", "本周"],
  ["lastWeek", "上周"],
  ["month", "本月"],
  ["lastMonth", "上月"],
  ["all", "累计"],
];

const chartTitles: Record<UsageRange, string> = {
  today: "每小时用量",
  yesterday: "每小时用量",
  week: "每日用量",
  lastWeek: "每日用量",
  month: "每日用量",
  lastMonth: "每日用量",
  all: "每月用量",
};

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
  const selected: UsageRange = (bot?.usageRange || "week") as UsageRange;
  const loadUsage = store.loadUsage;
  const botId = bot?.id;

  useEffect(() => {
    if (botId) void loadUsage(botId, selected);
  }, [botId, selected, loadUsage]);

  if (!bot) return null;
  const summary =
    bot.usage && bot.usage.range === selected ? bot.usage.data : undefined;

  const toolbar = (
    <div className="usageToolbar">
      <div className="field">
        <span>时间范围</span>
        <CustomSelect
          label="时间范围"
          options={rangeOptions}
          value={selected}
          onChange={(range) => store.updateBotUsageRange(range as UsageRange)}
          searchable={false}
        />
      </div>
    </div>
  );

  if (!summary) {
    return (
      <>
        {toolbar}
        <div className="empty">
          {bot.usageLoading === false ? "暂无用量" : "加载中"}
        </div>
      </>
    );
  }

  const series = summary.series;
  const chartTitle = chartTitles[selected];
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
  const slot = plotWidth / Math.max(series.length, 1);
  const barWidth = Math.max(2.5, Math.min(18, slot * 0.56));
  const labelEvery =
    series.length <= 8
      ? 1
      : series.length <= 12
        ? 2
        : Math.ceil(series.length / 7);

  return (
    <>
      {toolbar}
      <div className="usageTotals">
        <div>
          <small>输入 Token</small>
          <strong>{formatToken(summary.input)}</strong>
        </div>
        <div>
          <small>输出 Token</small>
          <strong>{formatToken(summary.output)}</strong>
        </div>
        <div>
          <small>用量未知</small>
          <strong>{summary.unknownRequests} 次</strong>
        </div>
      </div>
      <section className="usageSection">
        <div className="usageSectionHead">
          <h3>{chartTitle}</h3>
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
          aria-label={chartTitle}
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
            const showLabel =
              index % labelEvery === 0 || index === series.length - 1;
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
        {summary.models.length ? (
          summary.models.map((m) => (
            <div className="usageRow" key={`${m.provider}/${m.model}`}>
              <span className="grow">
                {usageModelLabel(bot, m.provider, m.model)}
                <small>
                  输入 {formatToken(m.input)} · 输出 {formatToken(m.output)}
                </small>
              </span>
              <strong>{formatToken(m.input + m.output)}</strong>
            </div>
          ))
        ) : (
          <div className="empty">暂无用量</div>
        )}
      </section>
    </>
  );
}
