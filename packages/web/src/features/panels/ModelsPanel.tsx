import { Icon } from "../../components/Icon";
import { DialogShell } from "../../components/DialogShell";
import { currentBot, useAppStore } from "../../store/appStore";
import { modelLabel, providerLabel, usableModels } from "../../lib/utils";
import { authLabel } from "./providerAuth";
import { levels } from "./shared";

export function ModelsPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  if (!bot.providersLoaded)
    return (
      <>
        <div className="empty">加载中</div>
        <button
          type="button"
          className="secondary full"
          onClick={() => state.openModal({ kind: "add-provider" })}
        >
          <Icon name="plus" />
          添加供应商
        </button>
      </>
    );
  const providers = bot.providers;
  return (
    <>
      {providers.length ? (
        providers.map((provider) => (
          <div key={provider.id} className="group modelList providerGroup">
            <button
              type="button"
              className="row"
              onClick={() => state.openProvider(provider.id)}
            >
              <span className="modelGlyph">
                <Icon name="plug" />
              </span>
              <span className="grow modelLabel">
                {providerLabel(provider)}
                <small>
                  {authLabel(provider)} · {provider.models.length} 个模型
                </small>
              </span>
              <Icon name="chevron-right" />
            </button>
            {provider.models.map((model) => (
              <button
                key={model.id}
                type="button"
                className="row modelChild"
                onClick={() =>
                  state.openModal({
                    kind: "edit-model",
                    providerId: provider.id,
                    modelId: model.id,
                  })
                }
              >
                <span className="modelGlyph">
                  <Icon name="cpu" />
                </span>
                <span className="grow modelLabel">
                  {modelLabel(model, providerLabel(provider))}
                  <small>{model.model || "未设置模型 ID"}</small>
                </span>
                <Icon name="chevron-right" />
              </button>
            ))}
          </div>
        ))
      ) : (
        <div className="empty">暂无供应商</div>
      )}
      <button
        type="button"
        className="secondary full"
        onClick={() => state.openModal({ kind: "add-provider" })}
      >
        <Icon name="plus" />
        添加供应商
      </button>
    </>
  );
}

export function ChooseModelDialog() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const selected = bot.modelRef;
  const models = usableModels(bot.providers).map(
    ({ provider, model }) =>
      ["model:" + model.id, modelLabel(model, providerLabel(provider))] as [
        string,
        string,
      ],
  );
  return (
    <DialogShell title="使用模型" hideFooter>
      {!bot.providersLoaded ? (
        <div className="empty">加载中</div>
      ) : models.length ? (
        <div className="modelChoiceList">
          {models.map(([id, name]) => (
            <button
              key={id}
              type="button"
              className={`modelChoice${selected === id ? " selected" : ""}`}
              data-model-ref={id}
              onClick={() => void state.setBotModelRef(id)}
            >
              <strong className="modelLabel">{name}</strong>
              {selected === id && <Icon name="check" />}
            </button>
          ))}
        </div>
      ) : (
        <div className="empty">请先添加模型</div>
      )}
    </DialogShell>
  );
}

export function ChooseThinkingDialog() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const selected = bot.thinking || "low";
  return (
    <DialogShell title="思考等级" hideFooter>
      <div className="modelChoiceList">
        {levels.map(([id, name]) => (
          <button
            key={id}
            type="button"
            className={`modelChoice${selected === id ? " selected" : ""}`}
            onClick={() => void state.setBotThinking(id)}
          >
            <strong>{name}</strong>
            {selected === id && <Icon name="check" />}
          </button>
        ))}
      </div>
    </DialogShell>
  );
}