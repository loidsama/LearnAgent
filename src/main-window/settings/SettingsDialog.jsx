import React, { useEffect, useState } from 'react';
import { Modal, Button, Toggle, FormField } from '../../components.jsx';

import { RECALL_DEFAULTS, RECALL_FIELDS } from '../../../core/recall-settings.mjs';

const api = window.yanstudy;
const emptyProvider = {
  name: '',
  baseUrl: 'https://api.openai.com/v1',
  model: '',
  apiKey: '',
  vision: false,
  tools: false,
  outputParameter: 'max_tokens',
  contextWindow: 32768,
  outputTokens: 4096,
};

function InterfaceSettings({ ui, updateUiSettings, resetFloatingPosition }) {
  const [draft, setDraft] = useState({
    floatingWidth: ui?.floatingWidth ?? 420,
    floatingOutputHeight: ui?.floatingOutputHeight ?? 280,
    floatingInputHeight: ui?.floatingInputHeight ?? 180,
  });
  const [notice, setNotice] = useState('');
  useEffect(() => {
    setDraft({
      floatingWidth: ui?.floatingWidth ?? 420,
      floatingOutputHeight: ui?.floatingOutputHeight ?? 280,
      floatingInputHeight: ui?.floatingInputHeight ?? 180,
    });
  }, [ui?.floatingWidth, ui?.floatingOutputHeight, ui?.floatingInputHeight]);

  const apply = async (patch) => {
    setNotice('');
    const result = await updateUiSettings(patch);
    if (result) {
      setDraft({
        floatingWidth: result.floatingWidth,
        floatingOutputHeight: result.floatingOutputHeight,
        floatingInputHeight: result.floatingInputHeight,
      });
      setNotice('已应用。');
    }
  };

  return (
    <div className="interface-settings">
      <Toggle checked={!!ui?.floatingBall} onChange={(value) => apply({ floatingBall: value })}>
        显示悬浮球
      </Toggle>
      <p className="help">悬浮球始终显示在桌面上层，可拖动位置；关闭后可通过托盘重新打开。</p>
      <div className="field-grid">
        <FormField label="展开宽度（像素）" hint="320–720">
          <input
            type="number"
            min="320"
            max="720"
            step="10"
            value={draft.floatingWidth}
            onChange={(event) => setDraft({ ...draft, floatingWidth: event.target.value })}
            onBlur={() => apply({ floatingWidth: draft.floatingWidth })}
          />
        </FormField>
        <FormField label="对话显示高度（像素）" hint="160–640">
          <input
            type="number"
            min="160"
            max="640"
            step="10"
            value={draft.floatingOutputHeight}
            onChange={(event) => setDraft({ ...draft, floatingOutputHeight: event.target.value })}
            onBlur={() => apply({ floatingOutputHeight: draft.floatingOutputHeight })}
          />
        </FormField>
      </div>
      <FormField label="输入框高度（像素）" hint="140–400；实际展开高度为两者之和加球行">
        <input
          type="number"
          min="140"
          max="400"
          step="10"
          value={draft.floatingInputHeight}
          onChange={(event) => setDraft({ ...draft, floatingInputHeight: event.target.value })}
          onBlur={() => apply({ floatingInputHeight: draft.floatingInputHeight })}
        />
      </FormField>
      <div className="preset-row">
        <Button
          onClick={() =>
            apply({ floatingWidth: 360, floatingOutputHeight: 220, floatingInputHeight: 160 })
          }
        >
          紧凑
        </Button>
        <Button
          onClick={() =>
            apply({ floatingWidth: 420, floatingOutputHeight: 280, floatingInputHeight: 180 })
          }
        >
          标准
        </Button>
        <Button
          onClick={() =>
            apply({ floatingWidth: 520, floatingOutputHeight: 360, floatingInputHeight: 220 })
          }
        >
          宽松
        </Button>
        <Button
          onClick={() =>
            apply({ floatingWidth: 420, floatingOutputHeight: 280, floatingInputHeight: 180 })
          }
        >
          恢复默认
        </Button>
      </div>
      <div className="modal-actions">
        <Button
          onClick={async () => {
            const result = await resetFloatingPosition();
            if (result) setNotice('已重置悬浮球位置。');
          }}
        >
          重置悬浮球位置
        </Button>
      </div>
      {notice && (
        <p className="success" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}

const fields = RECALL_FIELDS.map((field) => {
  const key = field.path.join('.');
  const percent = [
    'minCoverage',
    'budgetRatio',
    'entryRatio',
    'perDocumentRatio',
    'previousWeight',
  ].includes(field.path.at(-1));
  return { ...field, key, scale: percent ? 100 : 1 };
});
const valueAt = (source, path) => path.reduce((node, key) => node?.[key], source);
const recallDraft = (source) =>
  Object.fromEntries(
    fields.map(({ key, path, scale }) => [
      key,
      String(
        Number(((valueAt(source, path) ?? valueAt(RECALL_DEFAULTS, path)) * scale).toFixed(3)),
      ),
    ]),
  );

function RecallSettings({ recall, mutate, fail }) {
  const [draft, setDraft] = useState(() => recallDraft(recall));
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async (values) => {
    const patch = {};
    for (const { key, path, scale } of fields) {
      const parent = path.slice(0, -1).reduce((obj, part) => (obj[part] ??= {}), patch);
      parent[path.at(-1)] = Number(values[key]) / scale;
    }
    setSaving(true);
    try {
      await mutate('settings', { recall: patch });
      setDraft(values);
      setNotice('已保存，下一次提问生效。');
    } catch (error) {
      fail(error);
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      className="interface-settings"
      onSubmit={(event) => {
        event.preventDefault();
        save(draft);
      }}
    >
      <p className="help">
        提高相关性门槛会减少注入的条目。承接上文的追问没有匹配时，保底条数设为 1
        会加入最近更新的记忆，设为 0 即可关闭。追问扩展阈值设为 0 可停用扩展和保底。
      </p>
      {Object.entries({ memory: '长期记忆', materials: '资料片段', query: '短问题与追问' }).map(
        ([group, title]) => (
          <fieldset key={group} disabled={saving}>
            <legend>{title}</legend>
            <div className="field-grid">
              {fields
                .filter((field) => field.path[0] === group)
                .map(({ key, path, label, min, max, int, scale }) => (
                  <FormField
                    key={key}
                    label={label + (scale === 100 ? '（%）' : '')}
                    hint={`${min * scale}–${max * scale}，默认 ${valueAt(RECALL_DEFAULTS, path) * scale}`}
                  >
                    <input
                      required
                      type="number"
                      min={min * scale}
                      max={max * scale}
                      step={int ? 1 : 0.001 * scale}
                      value={draft[key]}
                      onChange={(event) => {
                        setNotice('');
                        setDraft({ ...draft, [key]: event.target.value });
                      }}
                    />
                  </FormField>
                ))}
            </div>
          </fieldset>
        ),
      )}
      <div className="preset-row">
        <Button type="submit" disabled={saving}>
          保存全部
        </Button>
        <Button type="button" disabled={saving} onClick={() => save(recallDraft(RECALL_DEFAULTS))}>
          恢复默认
        </Button>
      </div>
      {notice && (
        <p className="success" role="status">
          {notice}
        </p>
      )}
    </form>
  );
}

export function SettingsDialog({
  providers,
  activeProvider,
  ui,
  recall,
  onClose,
  mutate,
  refresh,
  fail,
  confirmDelete,
  updateUiSettings,
  resetFloatingPosition,
}) {
  const [tab, setTab] = useState('model');
  const [form, setForm] = useState({ ...(activeProvider || emptyProvider), apiKey: '' });
  const [notice, setNotice] = useState('');
  const [working, setWorking] = useState(false);

  return (
    <Modal title="设置" wide onClose={onClose}>
      <div className="settings-tabs" role="tablist" aria-label="设置分类">
        <button
          role="tab"
          aria-selected={tab === 'model'}
          className={tab === 'model' ? 'active' : ''}
          onClick={() => setTab('model')}
        >
          模型服务
        </button>
        <button
          role="tab"
          aria-selected={tab === 'ui'}
          className={tab === 'ui' ? 'active' : ''}
          onClick={() => setTab('ui')}
        >
          界面
        </button>
        <button
          role="tab"
          aria-selected={tab === 'recall'}
          className={tab === 'recall' ? 'active' : ''}
          onClick={() => setTab('recall')}
        >
          检索
        </button>
      </div>

      {tab === 'ui' ? (
        <InterfaceSettings
          ui={ui}
          updateUiSettings={updateUiSettings}
          resetFloatingPosition={resetFloatingPosition}
        />
      ) : tab === 'recall' ? (
        <RecallSettings recall={recall} mutate={mutate} fail={fail} />
      ) : (
        <div className="settings-layout">
          <aside className="provider-list">
            <span className="eyebrow">模型服务</span>
            {providers.map((provider) => (
              <button
                key={provider.id}
                className={provider.id === form.id ? 'active' : ''}
                onClick={() => {
                  setForm({ ...provider, apiKey: '' });
                  setNotice('');
                }}
              >
                <strong>{provider.name}</strong>
                <small>{provider.model}</small>
              </button>
            ))}
            <Button
              icon="plus"
              onClick={() => {
                setForm({ ...emptyProvider });
                setNotice('');
              }}
            >
              添加服务
            </Button>
            <p className="help">支持 OpenAI 兼容的 Chat Completions 流式接口，以及本机兼容服务。</p>
          </aside>
          <form
            className="provider-form"
            onSubmit={(event) => {
              event.preventDefault();
              (async () => {
                setWorking(true);
                try {
                  const pid = await mutate('saveProvider', form);
                  const snap = await refresh();
                  setForm({
                    ...snap.providers.find((provider) => provider.id === pid),
                    apiKey: '',
                  });
                  setNotice('已保存。可在顶部切换当前模型。');
                } catch (error) {
                  fail(error);
                } finally {
                  setWorking(false);
                }
              })();
            }}
          >
            <div className="field-grid">
              <FormField label="服务名称">
                <input
                  required
                  value={form.name || ''}
                  placeholder="例如：我的模型服务"
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                />
              </FormField>
              <FormField label="模型 ID">
                <input
                  required
                  value={form.model || ''}
                  placeholder="填写服务商提供的模型 ID"
                  onChange={(event) => setForm({ ...form, model: event.target.value })}
                />
              </FormField>
            </div>
            <FormField
              label="API 基地址"
              hint="通常以 /v1 结尾，不要填写 /chat/completions。远程地址需要 HTTPS。"
            >
              <input
                required
                type="url"
                value={form.baseUrl || ''}
                onChange={(event) => setForm({ ...form, baseUrl: event.target.value })}
              />
            </FormField>
            <FormField
              label="API 密钥"
              hint={
                form.hasKey
                  ? '沿用原地址时可留空。更改地址时请填写新密钥，或勾选移除已保存的密钥。'
                  : '使用系统凭据加密保存。本机无需认证的服务可留空。'
              }
            >
              <input
                type="password"
                autoComplete="new-password"
                value={form.apiKey || ''}
                onChange={(event) =>
                  setForm({ ...form, apiKey: event.target.value, clearKey: false })
                }
              />
            </FormField>
            {!!form.hasKey && (
              <Toggle
                checked={form.clearKey}
                onChange={(value) => setForm({ ...form, clearKey: value, apiKey: '' })}
              >
                移除已保存的密钥
              </Toggle>
            )}
            <div className="field-grid">
              <FormField label="模型上下文容量（Token）">
                <input
                  required
                  type="number"
                  min="1"
                  value={form.contextWindow}
                  onChange={(event) => setForm({ ...form, contextWindow: event.target.value })}
                />
              </FormField>
              <FormField label="最大输出长度（Token）">
                <input
                  required
                  type="number"
                  min="1"
                  value={form.outputTokens}
                  onChange={(event) => setForm({ ...form, outputTokens: event.target.value })}
                />
              </FormField>
            </div>
            <FormField
              label="输出长度参数"
              hint="按服务文档选择。部分推理模型要求 max_completion_tokens。"
            >
              <select
                value={form.outputParameter || 'max_tokens'}
                onChange={(event) => setForm({ ...form, outputParameter: event.target.value })}
              >
                <option value="max_tokens">max_tokens（常见兼容接口）</option>
                <option value="max_completion_tokens">max_completion_tokens</option>
              </select>
            </FormField>
            <p className="help">
              容量为模型技术参数，示例值不代表实际能力；请按服务商文档填写。超长历史据此整理，原始记录保留。
            </p>
            <div className="toggle-row">
              <Toggle
                checked={form.vision}
                onChange={(value) => setForm({ ...form, vision: value })}
              >
                支持图片理解
              </Toggle>
              <Toggle checked={form.tools} onChange={(value) => setForm({ ...form, tools: value })}>
                支持工具调用
              </Toggle>
            </div>
            <p className="help">
              未启用工具也可对话和读取资料。启用后可按需检索所选资料、提出待确认记忆；不授予系统或跨项目访问权限。
            </p>
            {notice && (
              <p className="success" role="status">
                {notice}
              </p>
            )}
            <div className="modal-actions">
              {form.id && (
                <Button
                  type="button"
                  className="danger"
                  onClick={() => confirmDelete('Provider', form)}
                >
                  删除服务
                </Button>
              )}
              <Button
                type="button"
                disabled={working}
                onClick={() => {
                  (async () => {
                    setWorking(true);
                    setNotice('正在测试文本接口…');
                    try {
                      setNotice(await api.command('testProvider', form));
                    } catch (error) {
                      fail(error);
                    } finally {
                      setWorking(false);
                    }
                  })();
                }}
              >
                测试连接
              </Button>
              <Button className="primary" type="submit" disabled={working}>
                保存服务
              </Button>
            </div>
          </form>
        </div>
      )}
    </Modal>
  );
}
