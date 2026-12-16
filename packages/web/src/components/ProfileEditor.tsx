import { useState } from "react";
import type { Bot } from "../types";
import { Avatar, AVATAR_SHAPES, PROFILE_COLORS } from "./Avatar";
import { Icon } from "./Icon";

interface Props {
  value: { name: string; role: string; color: string; shape: Bot["shape"] };
  onChange: (patch: Partial<Props["value"]>) => void;
  showFields?: boolean;
}

export function ProfileEditor({ value, onChange, showFields = true }: Props) {
  const [shapeOpen, setShapeOpen] = useState(false);
  return (
    <>
      <div className="transferAvatarEditor">
        <button
          type="button"
          id="profilePreview"
          title="更换头像样式"
          aria-label="更换头像样式"
          aria-expanded={shapeOpen}
          onClick={() => setShapeOpen((v) => !v)}
        >
          <Avatar bot={value as Pick<Bot, "shape" | "color">} />
          <Icon name="chevron-down" />
        </button>
        <strong>Bot 外观</strong>
        <div className="transferSwatches">
          {PROFILE_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              style={{ "--color": c } as React.CSSProperties}
              className={`swatch${c === value.color ? " selected" : ""}`}
              onClick={() => onChange({ color: c })}
            />
          ))}
        </div>
        <div className="avatarStylePop" hidden={!shapeOpen}>
          {AVATAR_SHAPES.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`avatarStyleOption${id === value.shape ? " selected" : ""}`}
              title={label}
              aria-label={label}
              onClick={() => {
                onChange({ shape: id });
                setShapeOpen(false);
              }}
            >
              <Avatar bot={{ shape: id, color: value.color }} />
            </button>
          ))}
        </div>
      </div>
      {showFields && (
        <div className="profileFields">
          <label className="field">
            <span>名称</span>
            <input
              name="name"
              type="text"
              required
              value={value.name}
              onChange={(e) => onChange({ name: e.target.value })}
            />
          </label>
          <label className="field">
            <span>标签</span>
            <input
              name="role"
              type="text"
              value={value.role}
              onChange={(e) => onChange({ role: e.target.value })}
            />
          </label>
        </div>
      )}
    </>
  );
}
