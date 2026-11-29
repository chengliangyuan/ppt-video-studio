import { EDGE_TTS_VOICES } from "./studioModel.js";

export const AZURE_SPEECH_SETTINGS_DESCRIPTION =
  "不填 Key 时，使用 Edge 免费朗读接口：无需注册、完全免费，但它是非官方接口，微软变更规则时可能暂时不可用。填入你自己的 Azure Speech Key 和区域后，自动切换到微软官方接口：每月有 50 万字符免费额度（约 11 小时语音），超出部分按量计费、走你自己的 Azure 账户。Key 只保存在这台设备本地，不会发送到 Azure 接口以外的任何地方。";

export async function openApiSettings(onSaved) {
  if (document.querySelector(".api-settings-dialog")) return;
  const edgeVoiceOptionsHtml = EDGE_TTS_VOICES.map(
    (voice) => `<option value="${voice.id}">${voice.name} (${voice.id})</option>`,
  ).join("");

  const dialog = document.createElement("dialog");
  dialog.className = "api-settings-dialog";
  dialog.setAttribute("aria-labelledby", "api-settings-title");
  dialog.innerHTML = `
    <form class="api-settings-form" autocomplete="off">
      <div class="panel-head"><h2 id="api-settings-title">API 与语音引擎设置</h2><button type="button" class="mini-button" data-close>关闭</button></div>
      <p>密钥仅保存在这台电脑的用户配置目录，不写入项目、草稿或导出方案。留空保留已有密钥。</p>
      <fieldset disabled>
        <legend>DeepSeek · 口播稿润色</legend>
        <label class="field"><span data-status="deepseek">API Key</span><input type="password" name="deepseekApiKey" autocomplete="new-password" maxlength="512" placeholder="填写或替换密钥" /></label>
        <label class="api-clear"><input type="checkbox" name="clearDeepseekKey" />删除已保存的 DeepSeek 密钥</label>
        <label class="field"><span>模型 ID</span><input name="deepseekModel" maxlength="128" /></label>
        <div class="api-settings-grid">
          <label class="field"><span>思考模式</span><select name="deepseekThinking"><option value="disabled">关闭</option><option value="enabled">开启</option></select></label>
          <label class="field"><span>思考强度</span><select name="deepseekReasoningEffort"><option value="high">high</option><option value="max">max</option></select></label>
        </div>
      </fieldset>
      <fieldset disabled>
        <legend>千问 / 阿里云百炼 · 视觉写稿与备用润色</legend>
        <label class="field"><span data-status="qwen">API Key</span><input type="password" name="dashscopeApiKey" autocomplete="new-password" maxlength="512" placeholder="填写或替换密钥（中国内地服务）" /></label>
        <label class="api-clear"><input type="checkbox" name="clearQwenKey" />删除已保存的百炼密钥</label>
        <div class="api-settings-grid">
          <label class="field"><span>文字模型 ID</span><input name="qwenTextModel" maxlength="128" /></label>
          <label class="field"><span>视觉模型 ID（图文页看图写稿）</span><input name="qwenVlModel" maxlength="128" placeholder="qwen-vl-plus" /></label>
        </div>
        <label class="field"><span>图文页触发看图写稿的正文字数阈值（默认 30 字）</span><input type="number" name="visionMinTextLength" min="0" max="500" step="5" /></label>
      </fieldset>
      <fieldset disabled>
        <legend>Azure Speech（微软官方语音）</legend>
        <p class="api-settings-note">${AZURE_SPEECH_SETTINGS_DESCRIPTION}</p>
        <div class="api-settings-grid">
          <label class="field"><span data-status="azure">Azure Speech Key</span><input type="password" name="azureKey" autocomplete="new-password" maxlength="512" placeholder="填写或替换 Azure Speech Key" /></label>
          <label class="field"><span>服务区域（Region，如 eastasia）</span><input name="azureRegion" maxlength="64" placeholder="例如 eastasia" /></label>
        </div>
        <label class="api-clear"><input type="checkbox" name="clearAzureKey" />删除已保存的 Azure Speech Key</label>
      </fieldset>
      <fieldset disabled>
        <legend>语音引擎（TTS）· 全局默认</legend>
        <label class="field">
          <span>语音引擎</span>
          <select name="ttsProvider" data-tts-provider-select>
            <option value="edge">Edge 免费（未填 Azure Key 时默认）</option>
            <option value="azure">Azure Speech（微软官方接口，填 Key 与区域后自动切换）</option>
            <option value="custom">自定义（OpenAI /v1/audio/speech 兼容）</option>
          </select>
        </label>
        <p class="api-settings-note" data-tts-effective-hint>默认使用 Edge 免费神经语音；项目右侧栏可按单个课件覆盖语音引擎与音色。</p>

        <div class="tts-provider-panel" data-tts-panel="microsoft">
          <div class="api-settings-grid">
            <label class="field"><span>默认中文神经音色（Edge / Azure 共用）</span><select name="edgeTtsVoice">${edgeVoiceOptionsHtml}</select></label>
            <label class="field"><span>语速（如 +0%、+10%、-10%）</span><input name="edgeTtsRate" maxlength="16" placeholder="+0%" /></label>
          </div>
          <p class="api-settings-note">Edge 免费与 Azure Speech 共用同一批微软中文神经音色，切换引擎时自动保留同名音色；逐句合成支持失败自动重试与兜底。</p>
        </div>

        <div class="tts-provider-panel" data-tts-panel="custom" hidden>
          <label class="field"><span>接口地址 Base URL（自动拼接 /v1/audio/speech）</span><input name="customTtsBaseUrl" maxlength="512" placeholder="例如 http://127.0.0.1:8880" /></label>
          <div class="api-settings-grid">
            <label class="field"><span>模型 ID（如 kokoro / tts-1）</span><input name="customTtsModel" maxlength="128" placeholder="kokoro" /></label>
            <label class="field"><span>音色 ID（如 zf_xiaoxiao / alloy）</span><input name="customTtsVoice" maxlength="128" placeholder="zf_xiaoxiao" /></label>
          </div>
          <label class="field"><span data-status="customTts">API Key（可选，本地引擎可留空）</span><input type="password" name="customTtsApiKey" autocomplete="new-password" maxlength="512" placeholder="可选；本地 Kokoro-FastAPI 通常可留空" /></label>
          <label class="api-clear"><input type="checkbox" name="clearCustomTtsKey" />删除已保存的自定义 TTS 密钥</label>
        </div>
      </fieldset>
      <fieldset data-font-section>
        <legend>自定义字体（LibreOffice 服务端直出渲染）</legend>
        <p class="api-settings-note">上传自有授权的 .ttf / .otf 字体到服务端字体目录，供 PPT 转 PDF 与直出页图使用。</p>
        <div class="font-upload-row">
          <input type="file" accept=".ttf,.otf" data-font-input />
          <button type="button" class="mini-button mini-button-accent" data-font-upload>上传字体</button>
        </div>
        <p class="api-settings-note" data-font-status>正在读取已上传字体...</p>
        <ul class="font-upload-list" data-font-list></ul>
      </fieldset>
      <p class="api-settings-status" role="status">正在读取设置...</p>
      <p class="api-settings-note">启用润色会将文本发送给模型服务商；启用配音会发送口播稿。保存设置本身不会发起付费调用。</p>
      <button type="submit" class="primary-button" disabled>保存设置</button>
    </form>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  const form = dialog.querySelector("form");
  const status = dialog.querySelector("[role=status]");
  const saveButton = dialog.querySelector("[type=submit]");
  const fontInput = dialog.querySelector("[data-font-input]");
  const fontUploadButton = dialog.querySelector("[data-font-upload]");
  const fontStatus = dialog.querySelector("[data-font-status]");
  const fontList = dialog.querySelector("[data-font-list]");
  const ttsProviderSelect = dialog.querySelector("[data-tts-provider-select]");
  const ttsEffectiveHint = dialog.querySelector("[data-tts-effective-hint]");
  const ttsPanels = Array.from(dialog.querySelectorAll("[data-tts-panel]"));

  function syncTtsProviderPanels(providerValue) {
    const active = providerValue || ttsProviderSelect?.value || "edge";
    const panelKey = active === "custom" ? "custom" : "microsoft";
    ttsPanels.forEach((panel) => {
      panel.hidden = panel.getAttribute("data-tts-panel") !== panelKey;
    });
  }

  ttsProviderSelect?.addEventListener("change", () => {
    syncTtsProviderPanels(ttsProviderSelect.value);
  });

  dialog.querySelector("[data-close]").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { form.reset(); dialog.remove(); });

  function renderFontFiles(files = []) {
    if (!fontList || !fontStatus) return;
    if (!Array.isArray(files) || files.length === 0) {
      fontStatus.textContent = "尚未上传自定义字体。";
      fontList.innerHTML = "";
      return;
    }
    fontStatus.textContent = `已安装 ${files.length} 个用户自定义字体（新导入的 PPTX 会自动挂载）：`;
    fontList.innerHTML = files
      .map((item) => {
        const kb = Math.max(1, Math.round((Number(item.sizeBytes) || 0) / 1024));
        const li = document.createElement("li");
        li.textContent = `${item.fileName} (${kb} KB)`;
        return li.outerHTML;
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
      if (fontStatus) {
        fontStatus.textContent = error instanceof Error ? error.message : "无法读取字体列表。";
      }
    }
  }

  if (fontUploadButton && fontInput) {
    fontUploadButton.addEventListener("click", async () => {
      const file = fontInput.files?.[0];
      if (!file) {
        if (fontStatus) fontStatus.textContent = "请先选择一个 .ttf 或 .otf 字体文件。";
        return;
      }
      fontUploadButton.disabled = true;
      if (fontStatus) fontStatus.textContent = `正在上传字体 ${file.name}...`;
      try {
        const response = await fetch(`/api/fonts?fileName=${encodeURIComponent(file.name)}`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: await file.arrayBuffer(),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "字体上传失败。");
        fontInput.value = "";
        renderFontFiles(payload.files || []);
        if (fontStatus) fontStatus.textContent = `字体 ${payload.file?.fileName || file.name} 上传成功。`;
        onSaved?.({ type: "font" });
      } catch (error) {
        if (fontStatus) fontStatus.textContent = error instanceof Error ? error.message : "字体上传失败。";
      } finally {
        fontUploadButton.disabled = false;
      }
    });
  }

  void refreshFontList();

  function populate(settings) {
    for (const [name, value] of Object.entries(settings)) {
      const input = form.elements.namedItem(name);
      if (input && (typeof value === "string" || typeof value === "number")) {
        input.value = String(value);
      }
    }
    form.elements.deepseekApiKey.value = "";
    form.elements.dashscopeApiKey.value = "";
    if (form.elements.azureKey) form.elements.azureKey.value = "";
    if (form.elements.customTtsApiKey) form.elements.customTtsApiKey.value = "";
    form.elements.clearDeepseekKey.checked = false;
    form.elements.clearQwenKey.checked = false;
    if (form.elements.clearAzureKey) form.elements.clearAzureKey.checked = false;
    if (form.elements.clearCustomTtsKey) form.elements.clearCustomTtsKey.checked = false;
    dialog.querySelector('[data-status="deepseek"]').textContent = `API Key · ${settings.deepseekConfigured ? "已配置" : "未配置"}`;
    dialog.querySelector('[data-status="qwen"]').textContent = `API Key · ${settings.qwenConfigured ? "已配置" : "未配置"}`;
    const azureStatusEl = dialog.querySelector('[data-status="azure"]');
    if (azureStatusEl) {
      azureStatusEl.textContent = `Azure Speech Key · ${settings.azureConfigured ? "已配置" : "未配置"}`;
    }
    const customKeyLabel = dialog.querySelector('[data-status="customTts"]');
    if (customKeyLabel) {
      customKeyLabel.textContent = `API Key（可选） · ${settings.customTtsApiKeyConfigured ? "已配置" : "未配置"}`;
    }

    const azureReady = Boolean(settings.azureReady);
    const azureOption = ttsProviderSelect?.querySelector('option[value="azure"]');
    if (azureOption) {
      azureOption.disabled = !azureReady;
    }

    const effectiveProvider = settings.ttsProvider || (azureReady ? "azure" : "edge");
    if (ttsProviderSelect) {
      ttsProviderSelect.value = effectiveProvider;
    }
    if (ttsEffectiveHint) {
      ttsEffectiveHint.textContent =
        effectiveProvider === "azure"
          ? `当前全局生效：Azure Speech（区域：${settings.azureRegion || ""}）；失败重试后自动兜底至 Edge 免费。`
          : effectiveProvider === "custom"
            ? "当前全局生效：自定义（OpenAI 兼容）语音引擎；项目右侧栏可按单个课件覆盖。"
            : "当前全局生效：Edge 免费神经语音（无需 Key）；上方填入 Azure Key 与区域后将自动切换为官方接口。";
    }
    syncTtsProviderPanels(effectiveProvider);
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    saveButton.disabled = true;
    const patch = Object.fromEntries(new FormData(form));
    patch.clearDeepseekKey = form.elements.clearDeepseekKey.checked;
    patch.clearQwenKey = form.elements.clearQwenKey.checked;
    patch.clearAzureKey = Boolean(form.elements.clearAzureKey?.checked);
    patch.clearCustomTtsKey = Boolean(form.elements.clearCustomTtsKey?.checked);
    status.textContent = "正在保存...";
    try {
      const response = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-PPT-Studio-Settings": "1" },
        body: JSON.stringify(patch),
      });
      const settings = await response.json();
      if (!response.ok) throw new Error(settings.error || "保存失败。");
      populate(settings);
      onSaved?.({ type: "settings", settings });
      status.textContent = "设置已保存，立即生效。密钥不会回传到页面。";
    } catch (error) {
      status.textContent = error.message || "无法连接本机服务。";
    } finally {
      saveButton.disabled = false;
    }
  });

  try {
    const response = await fetch("/api/settings", { cache: "no-store" });
    if (!response.ok) throw new Error("无法读取设置，请确认本机服务已启动。");
    populate(await response.json());
    dialog.querySelectorAll("fieldset").forEach((fieldset) => { fieldset.disabled = false; });
    saveButton.disabled = false;
    status.textContent = "默认使用 Edge 免费引擎（无需密钥）；填写 Azure Speech Key 与区域后自动升级官方接口。";
  } catch (error) {
    status.textContent = error.message;
  }
}
