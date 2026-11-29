import {
  EDGE_TTS_VOICES,
  NARRATION_LENGTH_OPTIONS,
  NARRATION_TEMPLATES,
} from "./studioModel.js";
import { escapeHtml } from "./studioViewModel.js";

export const AZURE_SPEECH_SETTINGS_DESCRIPTION =
  "不填 Key 时，使用 Edge 免费朗读接口：无需注册、完全免费，但它是非官方接口，微软变更规则时可能暂时不可用。填入你自己的 Azure Speech Key 和区域后，自动切换到微软官方接口：每月有 50 万字符免费额度（约 11 小时语音），超出部分按量计费、走你自己的 Azure 账户。Key 只保存在这台设备本地，不会发送到 Azure 接口以外的任何地方。";

export const IMPORT_SCRIPT_MODE_OPTIONS = [
  { id: "ask", name: "每次导入后询问（推荐）" },
  { id: "vision", name: "自动看图写稿（需百炼 Key）" },
  { id: "refine", name: "自动 AI 润色（正文与备注）" },
  { id: "manual", name: "稍后手动编写" },
];

export const RATE_PRESET_OPTIONS = ["-20%", "-10%", "+0%", "+10%", "+20%"];

function renderEngineStatusStrip(renderEngine) {
  if (!renderEngine || renderEngine.loading) {
    return `<div class="engine-status-strip"><span>正在检测服务端渲染内核与内置字体包...</span></div>`;
  }
  const kernelOk = Boolean(renderEngine.available);
  const kernelLabel = renderEngine.sourceLabel || (kernelOk ? "LibreOffice 可用" : "未检测到 LibreOffice");
  const fontInfo = renderEngine.fontAssets || {};
  const fontSummary = fontInfo.available
    ? `${fontInfo.sourceLabel || "已检测到内置字体"}（${Number(fontInfo.fontFiles || 0)} 个字体文件）`
    : "未检测到内置中文字体包（复杂排版可能触发系统字体替换）";
  const warnings = [
    ...(Array.isArray(renderEngine.warnings) ? renderEngine.warnings : []),
    ...(Array.isArray(fontInfo.warnings) ? fontInfo.warnings : []),
  ].filter(Boolean);

  return `
    <div class="engine-status-strip">
      <div class="status-inline">
        <span class="status-dot ${kernelOk ? "dot-locked" : "dot-warn"}"></span>
        <span><strong>渲染内核：</strong>${escapeHtml(kernelLabel)}${
          renderEngine.preferredEngineLabel ? ` · 优先 ${escapeHtml(renderEngine.preferredEngineLabel)}` : ""
        }</span>
      </div>
      <div class="status-inline">
        <span class="status-dot ${fontInfo.available ? "dot-locked" : "dot-warn"}"></span>
        <span><strong>内置字体：</strong>${escapeHtml(fontSummary)}</span>
      </div>
      ${warnings.map((w) => `<div class="settings-feedback is-error">提示：${escapeHtml(w)}</div>`).join("")}
    </div>
  `;
}

export function mountSettingsView(container, { aiSettings = {}, renderEngine = null, onSettingsSaved, onFontUploaded } = {}) {
  if (!container) return { updateRenderEngine() {}, updateSettings() {} };

  const edgeVoiceOptionsHtml = EDGE_TTS_VOICES.map(
    (voice) => `<option value="${escapeHtml(voice.id)}">${escapeHtml(voice.name)} (${escapeHtml(voice.id)})</option>`,
  ).join("");

  const templateOptionsHtml = NARRATION_TEMPLATES.map(
    (item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`,
  ).join("");

  const lengthOptionsHtml = NARRATION_LENGTH_OPTIONS.map(
    (item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`,
  ).join("");

  const importModeOptionsHtml = IMPORT_SCRIPT_MODE_OPTIONS.map(
    (item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`,
  ).join("");

  const rateDatalistHtml = RATE_PRESET_OPTIONS.map((rate) => `<option value="${rate}"></option>`).join("");

  container.innerHTML = `
    <div class="settings-wrap">
      <div class="settings-page-head">
        <h1 class="settings-page-title">全局设置</h1>
        <p class="settings-page-note">密钥仅保存在本机用户配置目录，留空保留已有密钥，不会回传页面。</p>
      </div>

      <!-- Group 1: 语音引擎 -->
      <form class="settings-card" data-settings-group="tts" autocomplete="off">
        <div class="settings-card-head">
          <h2 class="settings-card-title">1. 语音引擎（TTS）</h2>
          <p class="settings-card-desc">${escapeHtml(AZURE_SPEECH_SETTINGS_DESCRIPTION)}</p>
        </div>

        <div class="settings-row">
          <label class="settings-label" for="set-ttsProvider">全局语音引擎</label>
          <div class="settings-control-col">
            <select id="set-ttsProvider" class="form-control" name="ttsProvider">
              <option value="edge">Edge 免费（未填 Azure Key 时默认）</option>
              <option value="azure">Azure Speech（微软官方接口，填 Key 与区域后可用）</option>
              <option value="custom">自定义（OpenAI /v1/audio/speech 兼容）</option>
            </select>
            <span class="settings-page-note" data-tts-hint></span>
          </div>
        </div>

        <div class="settings-row">
          <label class="settings-label" for="set-azureKey">Azure Speech Key</label>
          <div class="settings-control-col">
            <input id="set-azureKey" class="form-control" type="password" name="azureKey" autocomplete="new-password" maxlength="512" placeholder="填写或替换密钥（留空保留）" />
            <div class="settings-inline-meta">
              <span class="status-inline" data-key-status="azure"><span class="status-dot dot-draft"></span><span>未配置</span></span>
              <label class="settings-clear-label"><input type="checkbox" name="clearAzureKey" />清除已保存密钥</label>
            </div>
          </div>
        </div>

        <div class="settings-row">
          <label class="settings-label" for="set-azureRegion">Azure 服务区域</label>
          <div class="settings-control-col">
            <input id="set-azureRegion" class="form-control" name="azureRegion" maxlength="64" placeholder="例如 eastasia / japaneast" />
          </div>
        </div>

        <div class="settings-row">
          <label class="settings-label" for="set-edgeTtsVoice">默认中文音色</label>
          <div class="settings-control-col">
            <select id="set-edgeTtsVoice" class="form-control" name="edgeTtsVoice">${edgeVoiceOptionsHtml}</select>
          </div>
        </div>

        <div class="settings-row">
          <label class="settings-label" for="set-edgeTtsRate">全局语速</label>
          <div class="settings-control-col">
            <input id="set-edgeTtsRate" class="form-control" name="edgeTtsRate" list="v2-rate-presets" maxlength="16" placeholder="+0%" />
            <datalist id="v2-rate-presets">${rateDatalistHtml}</datalist>
            <span class="settings-page-note">全局生效，支持如 -20%、-10%、+0%、+10%、+20%。</span>
          </div>
        </div>

        <details class="inspector-details" data-custom-tts-details>
          <summary>自定义语音引擎（高级 · OpenAI 兼容）</summary>
          <div class="inspector-details-body">
            <div class="settings-row">
              <label class="settings-label" for="set-customTtsBaseUrl">接口 Base URL</label>
              <div class="settings-control-col">
                <input id="set-customTtsBaseUrl" class="form-control" name="customTtsBaseUrl" maxlength="512" placeholder="例如 http://127.0.0.1:8880" />
              </div>
            </div>
            <div class="settings-row">
              <label class="settings-label" for="set-customTtsModel">模型 ID</label>
              <div class="settings-control-col">
                <input id="set-customTtsModel" class="form-control" name="customTtsModel" maxlength="128" placeholder="kokoro" />
              </div>
            </div>
            <div class="settings-row">
              <label class="settings-label" for="set-customTtsVoice">默认音色 ID</label>
              <div class="settings-control-col">
                <input id="set-customTtsVoice" class="form-control" name="customTtsVoice" maxlength="128" placeholder="zf_xiaoxiao" />
              </div>
            </div>
            <div class="settings-row">
              <label class="settings-label" for="set-customTtsApiKey">API Key（可选）</label>
              <div class="settings-control-col">
                <input id="set-customTtsApiKey" class="form-control" type="password" name="customTtsApiKey" autocomplete="new-password" maxlength="512" placeholder="本地引擎通常可留空" />
                <div class="settings-inline-meta">
                  <span class="status-inline" data-key-status="customTts"><span class="status-dot dot-draft"></span><span>未配置</span></span>
                  <label class="settings-clear-label"><input type="checkbox" name="clearCustomTtsKey" />清除已保存密钥</label>
                </div>
              </div>
            </div>
          </div>
        </details>

        <div class="settings-card-foot">
          <span class="settings-feedback" data-feedback="tts" role="status"></span>
          <button type="submit" class="btn btn-primary" data-save-btn="tts">保存语音引擎</button>
        </div>
      </form>

      <!-- Group 2: AI 润色 -->
      <form class="settings-card" data-settings-group="narration" autocomplete="off">
        <div class="settings-card-head">
          <h2 class="settings-card-title">2. AI 润色与导入默认</h2>
          <p class="settings-card-desc">配置 DeepSeek 润色模型、新建项目默认讲稿风格与长度，以及导入 PPTX 后的默认写稿策略。</p>
        </div>

        <div class="settings-row">
          <label class="settings-label" for="set-deepseekApiKey">DeepSeek Key</label>
          <div class="settings-control-col">
            <input id="set-deepseekApiKey" class="form-control" type="password" name="deepseekApiKey" autocomplete="new-password" maxlength="512" placeholder="填写或替换密钥（留空保留）" />
            <div class="settings-inline-meta">
              <span class="status-inline" data-key-status="deepseek"><span class="status-dot dot-draft"></span><span>未配置</span></span>
              <label class="settings-clear-label"><input type="checkbox" name="clearDeepseekKey" />清除已保存密钥</label>
            </div>
          </div>
        </div>

        <div class="settings-row">
          <label class="settings-label" for="set-deepseekModel">DeepSeek 模型</label>
          <div class="settings-control-col">
            <input id="set-deepseekModel" class="form-control" name="deepseekModel" maxlength="128" placeholder="deepseek-chat" />
          </div>
        </div>

        <div class="settings-row">
          <label class="settings-label" for="set-narrationTemplate">润色模板默认</label>
          <div class="settings-control-col">
            <select id="set-narrationTemplate" class="form-control" name="narrationTemplate">${templateOptionsHtml}</select>
          </div>
        </div>

        <div class="settings-row">
          <label class="settings-label" for="set-narrationLength">写稿目标长度</label>
          <div class="settings-control-col">
            <select id="set-narrationLength" class="form-control" name="narrationLength">${lengthOptionsHtml}</select>
          </div>
        </div>

        <div class="settings-row" data-custom-prompt-row>
          <label class="settings-label" for="set-narrationCustomPrompt">自定义模板提示词</label>
          <div class="settings-control-col">
            <textarea id="set-narrationCustomPrompt" class="form-control" name="narrationCustomPrompt" rows="3" maxlength="4000" placeholder="当模板选择「自定义模板」时作为系统提示词生效"></textarea>
          </div>
        </div>

        <div class="settings-row">
          <label class="settings-label" for="set-importScriptMode">导入后写稿策略</label>
          <div class="settings-control-col">
            <select id="set-importScriptMode" class="form-control" name="importScriptMode">${importModeOptionsHtml}</select>
          </div>
        </div>

        <details class="inspector-details">
          <summary>高级推理参数（DeepSeek 思考模式）</summary>
          <div class="inspector-details-body">
            <div class="settings-row">
              <label class="settings-label" for="set-deepseekThinking">思考模式</label>
              <div class="settings-control-col">
                <select id="set-deepseekThinking" class="form-control" name="deepseekThinking">
                  <option value="disabled">关闭（默认，速度更快）</option>
                  <option value="enabled">开启</option>
                </select>
              </div>
            </div>
            <div class="settings-row">
              <label class="settings-label" for="set-deepseekReasoningEffort">思考强度</label>
              <div class="settings-control-col">
                <select id="set-deepseekReasoningEffort" class="form-control" name="deepseekReasoningEffort">
                  <option value="high">high</option>
                  <option value="max">max</option>
                </select>
              </div>
            </div>
          </div>
        </details>

        <div class="settings-card-foot">
          <span class="settings-feedback" data-feedback="narration" role="status"></span>
          <button type="submit" class="btn btn-primary" data-save-btn="narration">保存 AI 润色</button>
        </div>
      </form>

      <!-- Group 3: 看图写稿 -->
      <form class="settings-card" data-settings-group="vision" autocomplete="off">
        <div class="settings-card-head">
          <h2 class="settings-card-title">3. 看图写稿（阿里云百炼 / Qwen-VL）</h2>
          <p class="settings-card-desc">当幻灯片正文少于阈值字数时，使用视觉模型读取原页画面生成口播稿，也可作为备用文本润色模型。</p>
        </div>

        <div class="settings-row">
          <label class="settings-label" for="set-dashscopeApiKey">百炼 API Key</label>
          <div class="settings-control-col">
            <input id="set-dashscopeApiKey" class="form-control" type="password" name="dashscopeApiKey" autocomplete="new-password" maxlength="512" placeholder="填写或替换密钥（留空保留）" />
            <div class="settings-inline-meta">
              <span class="status-inline" data-key-status="qwen"><span class="status-dot dot-draft"></span><span>未配置</span></span>
              <label class="settings-clear-label"><input type="checkbox" name="clearQwenKey" />清除已保存密钥</label>
            </div>
          </div>
        </div>

        <div class="settings-row">
          <label class="settings-label" for="set-qwenVlModel">VL 视觉模型</label>
          <div class="settings-control-col">
            <input id="set-qwenVlModel" class="form-control" name="qwenVlModel" maxlength="128" placeholder="qwen-vl-plus" />
          </div>
        </div>

        <div class="settings-row">
          <label class="settings-label" for="set-visionScriptEnabled">默认启用看图写稿</label>
          <div class="settings-control-col">
            <label class="toggle-line">
              <span>新建项目默认开启图文页看图写稿</span>
              <input id="set-visionScriptEnabled" type="checkbox" name="visionScriptEnabled" />
            </label>
          </div>
        </div>

        <div class="settings-row">
          <label class="settings-label" for="set-visionMinTextLength">启用字数阈值</label>
          <div class="settings-control-col">
            <input id="set-visionMinTextLength" class="form-control" type="number" name="visionMinTextLength" min="0" max="500" step="5" />
            <span class="settings-page-note">单页正文字符数少于该阈值且有原页快照时触发看图写稿（默认 30 字）。</span>
          </div>
        </div>

        <details class="inspector-details">
          <summary>高级备用模型（千问文字模型）</summary>
          <div class="inspector-details-body">
            <div class="settings-row">
              <label class="settings-label" for="set-qwenTextModel">千问文字模型 ID</label>
              <div class="settings-control-col">
                <input id="set-qwenTextModel" class="form-control" name="qwenTextModel" maxlength="128" placeholder="qwen-plus" />
              </div>
            </div>
          </div>
        </details>

        <div class="settings-card-foot">
          <span class="settings-feedback" data-feedback="vision" role="status"></span>
          <button type="submit" class="btn btn-primary" data-save-btn="vision">保存看图写稿</button>
        </div>
      </form>

      <!-- Group 4: 字体与渲染内核 -->
      <section class="settings-card" data-settings-group="fonts">
        <div class="settings-card-head">
          <h2 class="settings-card-title">4. 字体与服务端渲染内核</h2>
          <p class="settings-card-desc">查看 LibreOffice 直出内核状态，并上传自有授权的 .ttf / .otf 字体供 PPTX 转图使用。</p>
        </div>

        <div data-render-engine-mount>${renderEngineStatusStrip(renderEngine)}</div>

        <div class="settings-row">
          <label class="settings-label" for="set-font-file">上传自定义字体</label>
          <div class="settings-control-col">
            <div class="compact-row">
              <input id="set-font-file" class="form-control" type="file" accept=".ttf,.otf" data-font-input />
              <button type="button" class="btn btn-primary" data-font-upload>上传字体</button>
            </div>
            <span class="settings-feedback" data-feedback="fonts" role="status">正在读取已安装字体...</span>
          </div>
        </div>

        <ul class="font-list" data-font-list></ul>
      </section>
    </div>
  `;

  const ttsForm = container.querySelector('form[data-settings-group="tts"]');
  const narrationForm = container.querySelector('form[data-settings-group="narration"]');
  const visionForm = container.querySelector('form[data-settings-group="vision"]');
  const fontInput = container.querySelector("[data-font-input]");
  const fontUploadBtn = container.querySelector("[data-font-upload]");
  const fontListEl = container.querySelector("[data-font-list]");
  const fontFeedbackEl = container.querySelector('[data-feedback="fonts"]');
  const renderEngineMount = container.querySelector("[data-render-engine-mount]");

  function setKeyStatus(keyName, configured) {
    const el = container.querySelector(`[data-key-status="${keyName}"]`);
    if (!el) return;
    el.innerHTML = `<span class="status-dot ${configured ? "dot-locked" : "dot-draft"}"></span><span>${
      configured ? "已配置" : "未配置"
    }</span>`;
  }

  function setFeedback(group, text, tone = "") {
    const el = container.querySelector(`[data-feedback="${group}"]`);
    if (!el) return;
    el.textContent = text;
    el.className = `settings-feedback${tone ? ` is-${tone}` : ""}`;
  }

  function populateSettings(settings = {}) {
    if (!settings || typeof settings !== "object") return;
    // Group 1: TTS
    if (ttsForm) {
      const azureReady = Boolean(settings.azureReady);
      const providerSelect = ttsForm.elements.namedItem("ttsProvider");
      if (providerSelect) {
        const azureOpt = providerSelect.querySelector('option[value="azure"]');
        if (azureOpt) azureOpt.disabled = !azureReady;
        providerSelect.value = settings.ttsProvider || (azureReady ? "azure" : "edge");
      }
      if (ttsForm.elements.namedItem("azureRegion")) {
        ttsForm.elements.namedItem("azureRegion").value = String(settings.azureRegion || "");
      }
      if (ttsForm.elements.namedItem("edgeTtsVoice")) {
        ttsForm.elements.namedItem("edgeTtsVoice").value = String(settings.edgeTtsVoice || "zh-CN-XiaoxiaoNeural");
      }
      if (ttsForm.elements.namedItem("edgeTtsRate")) {
        ttsForm.elements.namedItem("edgeTtsRate").value = String(settings.edgeTtsRate || "+0%");
      }
      if (ttsForm.elements.namedItem("customTtsBaseUrl")) {
        ttsForm.elements.namedItem("customTtsBaseUrl").value = String(settings.customTtsBaseUrl || "");
      }
      if (ttsForm.elements.namedItem("customTtsModel")) {
        ttsForm.elements.namedItem("customTtsModel").value = String(settings.customTtsModel || "kokoro");
      }
      if (ttsForm.elements.namedItem("customTtsVoice")) {
        ttsForm.elements.namedItem("customTtsVoice").value = String(settings.customTtsVoice || "zf_xiaoxiao");
      }
      if (ttsForm.elements.namedItem("azureKey")) ttsForm.elements.namedItem("azureKey").value = "";
      if (ttsForm.elements.namedItem("customTtsApiKey")) ttsForm.elements.namedItem("customTtsApiKey").value = "";
      if (ttsForm.elements.namedItem("clearAzureKey")) ttsForm.elements.namedItem("clearAzureKey").checked = false;
      if (ttsForm.elements.namedItem("clearCustomTtsKey")) ttsForm.elements.namedItem("clearCustomTtsKey").checked = false;

      const customDetails = ttsForm.querySelector("[data-custom-tts-details]");
      if (customDetails && settings.ttsProvider === "custom") {
        customDetails.open = true;
      }

      const hintEl = ttsForm.querySelector("[data-tts-hint]");
      if (hintEl) {
        hintEl.textContent =
          settings.ttsProvider === "azure"
            ? `当前生效：Azure Speech（区域 ${settings.azureRegion || ""}），失败重试后自动兜底 Edge 免费。`
            : settings.ttsProvider === "custom"
              ? `当前生效：自定义引擎（${settings.customTtsBaseUrl || "未填地址"}）。`
              : "当前生效：Edge 免费神经语音；填写 Azure Key 与区域保存后将自动切换为官方接口。";
      }
    }

    // Group 2: Narration
    if (narrationForm) {
      if (narrationForm.elements.namedItem("deepseekApiKey")) narrationForm.elements.namedItem("deepseekApiKey").value = "";
      if (narrationForm.elements.namedItem("clearDeepseekKey")) narrationForm.elements.namedItem("clearDeepseekKey").checked = false;
      if (narrationForm.elements.namedItem("deepseekModel")) {
        narrationForm.elements.namedItem("deepseekModel").value = String(settings.deepseekModel || "deepseek-chat");
      }
      if (narrationForm.elements.namedItem("narrationTemplate")) {
        narrationForm.elements.namedItem("narrationTemplate").value = String(settings.narrationTemplate || "training");
      }
      if (narrationForm.elements.namedItem("narrationLength")) {
        narrationForm.elements.namedItem("narrationLength").value = String(settings.narrationLength || "standard");
      }
      if (narrationForm.elements.namedItem("narrationCustomPrompt")) {
        narrationForm.elements.namedItem("narrationCustomPrompt").value = String(settings.narrationCustomPrompt || "");
      }
      if (narrationForm.elements.namedItem("importScriptMode")) {
        narrationForm.elements.namedItem("importScriptMode").value = String(settings.importScriptMode || "ask");
      }
      if (narrationForm.elements.namedItem("deepseekThinking")) {
        narrationForm.elements.namedItem("deepseekThinking").value = String(settings.deepseekThinking || "disabled");
      }
      if (narrationForm.elements.namedItem("deepseekReasoningEffort")) {
        narrationForm.elements.namedItem("deepseekReasoningEffort").value = String(settings.deepseekReasoningEffort || "high");
      }
    }

    // Group 3: Vision
    if (visionForm) {
      if (visionForm.elements.namedItem("dashscopeApiKey")) visionForm.elements.namedItem("dashscopeApiKey").value = "";
      if (visionForm.elements.namedItem("clearQwenKey")) visionForm.elements.namedItem("clearQwenKey").checked = false;
      if (visionForm.elements.namedItem("qwenVlModel")) {
        visionForm.elements.namedItem("qwenVlModel").value = String(settings.qwenVlModel || "qwen-vl-plus");
      }
      if (visionForm.elements.namedItem("visionScriptEnabled")) {
        visionForm.elements.namedItem("visionScriptEnabled").checked =
          String(settings.visionScriptEnabled || "").toLowerCase() === "true" || settings.visionScriptEnabled === true;
      }
      if (visionForm.elements.namedItem("visionMinTextLength")) {
        visionForm.elements.namedItem("visionMinTextLength").value = String(settings.visionMinTextLength ?? "30");
      }
      if (visionForm.elements.namedItem("qwenTextModel")) {
        visionForm.elements.namedItem("qwenTextModel").value = String(settings.qwenTextModel || "qwen-plus");
      }
    }

    setKeyStatus("azure", Boolean(settings.azureConfigured));
    setKeyStatus("customTts", Boolean(settings.customTtsApiKeyConfigured));
    setKeyStatus("deepseek", Boolean(settings.deepseekConfigured));
    setKeyStatus("qwen", Boolean(settings.qwenConfigured));
  }

  async function submitPatch(group, patch) {
    const btn = container.querySelector(`[data-save-btn="${group}"]`);
    if (btn) btn.disabled = true;
    setFeedback(group, "正在保存...", "");
    try {
      const response = await fetch("/api/settings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-PPT-Studio-Settings": "1",
        },
        body: JSON.stringify(patch),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || "保存失败。");
      }
      populateSettings(payload);
      setFeedback(group, "已保存并立即生效。", "ok");
      onSettingsSaved?.(payload);
    } catch (error) {
      setFeedback(group, error instanceof Error ? error.message : "保存失败。", "error");
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  ttsForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    const formData = new FormData(ttsForm);
    const patch = {
      ttsProvider: String(formData.get("ttsProvider") || "edge"),
      azureKey: String(formData.get("azureKey") || ""),
      azureRegion: String(formData.get("azureRegion") || ""),
      clearAzureKey: Boolean(ttsForm.elements.namedItem("clearAzureKey")?.checked),
      edgeTtsVoice: String(formData.get("edgeTtsVoice") || "zh-CN-XiaoxiaoNeural"),
      edgeTtsRate: String(formData.get("edgeTtsRate") || "+0%"),
      customTtsBaseUrl: String(formData.get("customTtsBaseUrl") || ""),
      customTtsModel: String(formData.get("customTtsModel") || "kokoro"),
      customTtsVoice: String(formData.get("customTtsVoice") || "zf_xiaoxiao"),
      customTtsApiKey: String(formData.get("customTtsApiKey") || ""),
      clearCustomTtsKey: Boolean(ttsForm.elements.namedItem("clearCustomTtsKey")?.checked),
    };
    void submitPatch("tts", patch);
  });

  narrationForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    const formData = new FormData(narrationForm);
    const patch = {
      deepseekApiKey: String(formData.get("deepseekApiKey") || ""),
      clearDeepseekKey: Boolean(narrationForm.elements.namedItem("clearDeepseekKey")?.checked),
      deepseekModel: String(formData.get("deepseekModel") || "deepseek-chat"),
      narrationTemplate: String(formData.get("narrationTemplate") || "training"),
      narrationLength: String(formData.get("narrationLength") || "standard"),
      narrationCustomPrompt: String(formData.get("narrationCustomPrompt") || ""),
      importScriptMode: String(formData.get("importScriptMode") || "ask"),
      deepseekThinking: String(formData.get("deepseekThinking") || "disabled"),
      deepseekReasoningEffort: String(formData.get("deepseekReasoningEffort") || "high"),
    };
    void submitPatch("narration", patch);
  });

  visionForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    const formData = new FormData(visionForm);
    const minLenRaw = String(formData.get("visionMinTextLength") ?? "30").trim();
    const patch = {
      dashscopeApiKey: String(formData.get("dashscopeApiKey") || ""),
      clearQwenKey: Boolean(visionForm.elements.namedItem("clearQwenKey")?.checked),
      qwenVlModel: String(formData.get("qwenVlModel") || "qwen-vl-plus"),
      visionScriptEnabled: visionForm.elements.namedItem("visionScriptEnabled")?.checked ? "true" : "false",
      visionMinTextLength: minLenRaw || "30",
      qwenTextModel: String(formData.get("qwenTextModel") || "qwen-plus"),
    };
    void submitPatch("vision", patch);
  });

  function renderFontFiles(files = []) {
    if (!fontListEl || !fontFeedbackEl) return;
    if (!Array.isArray(files) || files.length === 0) {
      fontFeedbackEl.textContent = "尚未上传自定义字体。";
      fontFeedbackEl.className = "settings-feedback";
      fontListEl.innerHTML = "";
      return;
    }
    fontFeedbackEl.textContent = `已安装 ${files.length} 个用户字体（新导入 PPTX 自动挂载）。`;
    fontFeedbackEl.className = "settings-feedback is-ok";
    fontListEl.innerHTML = files
      .map((item) => {
        const kb = Math.max(1, Math.round((Number(item.sizeBytes) || 0) / 1024));
        return `<li class="font-list-item"><span>${escapeHtml(item.fileName)}</span><span class="settings-page-note">${kb} KB</span></li>`;
      })
      .join("");
  }

  async function refreshFontList() {
    try {
      const response = await fetch("/api/fonts", { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "读取字体列表失败。");
      renderFontFiles(payload.files || []);
    } catch (error) {
      if (fontFeedbackEl) {
        fontFeedbackEl.textContent = error instanceof Error ? error.message : "无法读取字体列表。";
        fontFeedbackEl.className = "settings-feedback is-error";
      }
    }
  }

  fontUploadBtn?.addEventListener("click", async () => {
    const file = fontInput?.files?.[0];
    if (!file) {
      setFeedback("fonts", "请先选择一个 .ttf 或 .otf 字体文件。", "error");
      return;
    }
    fontUploadBtn.disabled = true;
    setFeedback("fonts", `正在上传 ${file.name}...`, "");
    try {
      const response = await fetch(`/api/fonts?fileName=${encodeURIComponent(file.name)}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: await file.arrayBuffer(),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "字体上传失败。");
      if (fontInput) fontInput.value = "";
      renderFontFiles(payload.files || []);
      setFeedback("fonts", `字体 ${payload.file?.fileName || file.name} 上传成功。`, "ok");
      onFontUploaded?.();
    } catch (error) {
      setFeedback("fonts", error instanceof Error ? error.message : "字体上传失败。", "error");
    } finally {
      fontUploadBtn.disabled = false;
    }
  });

  populateSettings(aiSettings);
  void refreshFontList();

  // Fetch freshest settings on mount
  void fetch("/api/settings", { cache: "no-store" })
    .then((res) => (res.ok ? res.json() : null))
    .then((fresh) => {
      if (fresh) {
        populateSettings(fresh);
        onSettingsSaved?.(fresh, { silent: true });
      }
    })
    .catch(() => undefined);

  return {
    updateSettings(nextSettings) {
      populateSettings(nextSettings);
    },
    updateRenderEngine(nextEngine) {
      if (renderEngineMount) {
        renderEngineMount.innerHTML = renderEngineStatusStrip(nextEngine);
      }
    },
  };
}

export function openApiSettings() {
  if (typeof window !== "undefined") {
    window.location.hash = "#/settings";
  }
}
