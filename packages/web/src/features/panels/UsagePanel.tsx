import { useEffect } from "react";
import { useAppStore, currentBot } from "../../store/appStore";
import { CustomSelect } from "../../components/CustomSelect";
import type { Bot, SelectOption, UsageRange, UsageSourceFilter } from "../../types";

/** 把用量记录里的 provider 标识对应当前 Bot 的供应商配置（兼容 Bot 前缀与历史 key） */
function findUsageProvider(bot: Bot, providerKey: string) {
  if (!bot.providers.length) return undefined;
  const id = providerKey.includes(":")
    ? providerKey.slice(providerKey.lastIndexOf(":") + 1)
    : providerKey;
  return bot.providers.find((item) => item.id === providerKey || item.id === id);
}

/**
 * 供应商筛选的显示名：优先当前 Bot 的供应商名称，无法映射时保留原始标识；
 * 同名供应商附加原始标识区分，底层筛选值仍是原始 provider 标识。
 */
function usageProviderLabel(bot: Bot, providerKey: string, allKeys: string[]) {
  const base = (key: string) => findUsageProvider(bot, key)?.name?.trim() || key;
  const name = base(providerKey);
  const sameName = allKeys.filter((key) => key !== providerKey && base(key) === name);
  if (!sameName.length) return name;
  // 同名供应商附加原始标识尾数区分；从 4 位起逐位加长直到在重名组内唯一
  const group = [providerKey, ...sameName];
  let length = 4;
  while (
    length < providerKey.length &&
    group.some((key) => key !== providerKey && key.slice(-length) === providerKey.slice(-length))
  ) {
    length += 1;
  }
  return `${name}（…${providerKey.slice(-length)}）`;
}

/** 将用量记录里的实际调用标识映射为界面上的「供应商名/模型名」 */
function usageModelLabel(
  bot: Bot,
  providerKey: string,
  modelKey: string,
  allProviderKeys: string[],
) {
  const provider = findUsageProvider(bot, providerKey);
  if (!provider) return `${providerKey}/${modelKey}`;
  const model = provider.models.find(
    (item) => item.model === modelKey || item.id === modelKey,
  );
  return `${usageProviderLabel(bot, providerKey, allProviderKeys)}/${model?.name || modelKey}`;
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

const sourceOptions: Array<[UsageSourceFilter, string]> = [
  ["all", "全部"],
  ["bot", "Bot"],
  ["worker", "Worker"],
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

function cacheHitRateLabel(input: number, cacheRead: number, cacheWrite: number) {
  const promptTotal = input + cacheRead + cacheWrite;
  if (promptTotal <= 0) return "—";
  return `${Math.round((cacheRead / promptTotal) * 100)}%`;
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
  const selectedSource: UsageSourceFilter = bot?.usageSource || "all";
  const selectedProvider = bot?.usageProvider || "";
  const loadUsage = store.loadUsage;
  const botId = bot?.id;

  useEffect(() => {
    if (botId) void loadUsage(botId, selected, selectedSource, selectedProvider);
  }, [botId, selected, selectedSource, selectedProvider, loadUsage]);

  if (!bot) return null;
  const summary =
    bot.usage &&
    bot.usage.range === selected &&
    bot.usage.data.source === selectedSource &&
    bot.usage.data.provider === selectedProvider
      ? bot.usage.data
      : undefined;

  const knownProviders = summary?.providers ?? bot.usage?.data.providers ?? [];
  const providerKeys =
    selectedProvider && !knownProviders.includes(selectedProvider)
      ? [selectedProvider, ...knownProviders]
      : knownProviders;
  const providerOptions: SelectOption[] = [
    ["", "全部供应商"],
    ...providerKeys.map(
      (key): SelectOption => [key, usageProviderLabel(bot, key, providerKeys)],
    ),
  ];

  const toolbar = (
    <div className="usageToolbar">
      <div className="field usageRangeField">
        <span>时间范围</span>
        <CustomSelect
          label="时间范围"
          options={rangeOptions}
          value={selected}
          onChange={(range) => store.updateBotUsageRange(range as UsageRange)}
          searchable={false}
        />
      </div>
      <div className="field usageSourceField">
        <span>来源</span>
        <div className="usageSourceTabs" role="group" aria-label="来源">
          {sourceOptions.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={selectedSource === value ? "active" : undefined}
              aria-pressed={selectedSource === value}
              onClick={() => store.updateBotUsageSource(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="field usageProviderField">
        <span>供应商</span>
        <CustomSelect
          label="供应商"
          options={providerOptions}
          value={selectedProvider}
          onChange={(provider) => store.updateBotUsageProvider(provider)}
          searchable={true}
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
  const max = Math.max(
    ...series.map((item) => item.input + item.output + item.cacheRead + item.cacheWrite),
    1,
  );
  const yMax = niceMax(max);
  const slot = plotWidth / Math.max(series.length, 1);
  const barWidth = Math.max(2.5, Math.min(18, slot * 0.56));
  const labelEvery =
    series.length <= 8
      ? 1
      : series.length <= 12
        ? 2
        : Math.ceil(series.length / 7);
  const hitRate = cacheHitRateLabel(summary.input, summary.cacheRead, summary.cacheWrite);
  const segments = [
    { key: "input", label: "输入", fill: "url(#usageInput)" },
    { key: "cacheRead", label: "缓存读取", fill: "url(#usageCacheRead)" },
    { key: "cacheWrite", label: "缓存写入", fill: "url(#usageCacheWrite)" },
    { key: "output", label: "输出", fill: "url(#usageOutput)" },
  ] as const;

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
          <small>缓存读取</small>
          <strong>{formatToken(summary.cacheRead)}</strong>
        </div>
        <div>
          <small>缓存写入</small>
          <strong>{formatToken(summary.cacheWrite)}</strong>
        </div>
        <div>
          <small>缓存命中率</small>
          <strong>{hitRate}</strong>
        </div>
        <div>
          <small>用量未知</small>
          <strong>{summary.unknownRequests} 次</strong>
        </div>
      </div>
      {summary.unknownSourceRequests > 0 && (
        <div className="usageSourceNote">
          含来源未知请求 {summary.unknownSourceRequests} 次
        </div>
      )}
      <section className="usageSection">
        <div className="usageSectionHead">
          <h3>{chartTitle}</h3>
          <div className="usageLegend">
            {segments.map((segment) => (
              <span key={segment.key}>
                <i className={`usageDot usageDot-${segment.key}`} />
                {segment.label}
              </span>
            ))}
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
            <linearGradient id="usageCacheRead" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#7ab8ff" />
              <stop offset="1" stopColor="#3c7fd9" />
            </linearGradient>
            <linearGradient id="usageCacheWrite" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#bda4ff" />
              <stop offset="1" stopColor="#7f5fd6" />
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
            const total =
              item.input + item.output + item.cacheRead + item.cacheWrite;
            const totalHeight = (total / yMax) * plotHeight;
            const baseY = top + plotHeight;
            const showLabel =
              index % labelEvery === 0 || index === series.length - 1;
            let cursorY = baseY;
            return (
              <g key={item.label + index}>
                <title>{`${item.label} · 输入 ${formatToken(item.input)} · 缓存读取 ${formatToken(item.cacheRead)} · 缓存写入 ${formatToken(item.cacheWrite)} · 输出 ${formatToken(item.output)}`}</title>
                {total
                  ? segments.map((segment) => {
                      const value = item[segment.key];
                      if (!value) return null;
                      const segmentHeight = (value / total) * totalHeight;
                      const y = cursorY - segmentHeight;
                      cursorY = y;
                      return (
                        <rect
                          key={segment.key}
                          x={x}
                          y={y}
                          width={barWidth}
                          height={Math.max(1, segmentHeight)}
                          rx={Math.min(2.5, barWidth / 2)}
                          fill={segment.fill}
                        />
                      );
                    })
                  : null}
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
              <div className="usageRowHead">
                <span className="usageModelName">
                  {usageModelLabel(bot, m.provider, m.model, summary.providers)}
                </span>
                <strong>
                  {formatToken(m.input + m.output + m.cacheRead + m.cacheWrite)}
                </strong>
              </div>
              <div className="usageRowStats">
                <span><small>输入</small><b>{formatToken(m.input)}</b></span>
                <span><small>缓存读</small><b>{formatToken(m.cacheRead)}</b></span>
                <span><small>缓存写</small><b>{formatToken(m.cacheWrite)}</b></span>
                <span><small>输出</small><b>{formatToken(m.output)}</b></span>
                <span><small>命中率</small><b>{cacheHitRateLabel(m.input, m.cacheRead, m.cacheWrite)}</b></span>
              </div>
            </div>
          ))
        ) : (
          <div className="empty">暂无用量</div>
        )}
      </section>
    </>
  );
}
