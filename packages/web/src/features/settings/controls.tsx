import type { ReactNode } from "react";
import { useAppStore } from "../../store/appStore";
import { CustomSelect } from "../../components/CustomSelect";
import type { SelectOption, SettingsPrefs } from "../../types";

export function SettingRow({
  label,
  children,
  className,
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className ? `settingRow ${className}` : "settingRow"}>
      <span className="grow">{label}</span>
      {children}
    </div>
  );
}

export function MiniScene({ kind }: { kind: "dark" | "light" }) {
  return (
    <div className={`miniScene ${kind}`}>
      <span className="mSide" />
      <span className="mChat">
        <i />
        <i />
        <i />
      </span>
      <span className="mPanel" />
    </div>
  );
}

export function SettingGroup({ children }: { children: ReactNode }) {
  return <div className="settingGroup">{children}</div>;
}

export const toOptions = (values: string[]): SelectOption[] =>
  values.map((v) => [v, v] as SelectOption);

export function SwitchRow({
  label,
  prefKey,
  checked,
  onChange,
}: {
  label: string;
  prefKey: keyof SettingsPrefs;
  checked: boolean;
  onChange?: (checked: boolean) => void;
}) {
  const updatePrefs = useAppStore((s) => s.updatePrefs);
  return (
    <label className="settingRow">
      <span className="grow">{label}</span>
      <input
        className="switch"
        type="checkbox"
        name={prefKey}
        checked={checked}
        onChange={(e) => {
          updatePrefs({ [prefKey]: e.target.checked } as Partial<SettingsPrefs>);
          onChange?.(e.target.checked);
        }}
      />
    </label>
  );
}

export function ChoiceRow({
  label,
  prefKey,
  options,
}: {
  label: string;
  prefKey: keyof SettingsPrefs;
  options: SelectOption[];
}) {
  const value = useAppStore((s) => String(s.settings[prefKey] ?? ""));
  const updatePrefs = useAppStore((s) => s.updatePrefs);
  return (
    <SettingRow label={label}>
      <CustomSelect
        label={label}
        options={options}
        value={value}
        onChange={(v) =>
          updatePrefs({ [prefKey]: v } as Partial<SettingsPrefs>)
        }
      />
    </SettingRow>
  );
}

