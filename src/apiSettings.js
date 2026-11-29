export async function openApiSettings(onSaved) {
  if (document.querySelector(".api-settings-dialog")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "api-settings-dialog";
  dialog.setAttribute("aria-labelledby", "api-settings-title");
  dialog.innerHTML = `
    <form class="api-settings-form" autocomplete="off">
      <div class="panel-head"><h2 id="api-settings-title">API 设置</h2><button type="button" class="mini-button" data-close>关闭</button></div>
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
        <legend>千问 / 阿里云百炼 · 语音与备用润色</legend>
        <label class="field"><span data-status="qwen">API Key</span><input type="password" name="dashscopeApiKey" autocomplete="new-password" maxlength="512" placeholder="填写或替换密钥（中国内地服务）" /></label>
        <label class="api-clear"><input type="checkbox" name="clearQwenKey" />删除已保存的千问密钥</label>
        <div class="api-settings-grid">
          <label class="field"><span>文字模型 ID</span><input name="qwenTextModel" maxlength="128" /></label>
          <label class="field"><span>语音模型 ID</span><input name="qwenTtsModel" maxlength="128" /></label>
        </div>
        <label class="field"><span>默认声音 ID（项目内声音选择优先）</span><input name="qwenTtsVoice" maxlength="128" /></label>
        <label class="field"><span>默认语音风格指令（仅 instruct 模型支持）</span><textarea name="qwenTtsInstructions" rows="3" maxlength="4000"></textarea></label>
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
  dialog.querySelector("[data-close]").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { form.reset(); dialog.remove(); });

  function populate(settings) {
    for (const [name, value] of Object.entries(settings)) {
      const input = form.elements.namedItem(name);
      if (input && typeof value === "string") input.value = value;
    }
    form.elements.deepseekApiKey.value = "";
    form.elements.dashscopeApiKey.value = "";
    form.elements.clearDeepseekKey.checked = false;
    form.elements.clearQwenKey.checked = false;
    dialog.querySelector('[data-status="deepseek"]').textContent = `API Key · ${settings.deepseekConfigured ? "已配置" : "未配置"}`;
    dialog.querySelector('[data-status="qwen"]').textContent = `API Key · ${settings.qwenConfigured ? "已配置" : "未配置"}`;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    saveButton.disabled = true;
    const patch = Object.fromEntries(new FormData(form));
    patch.clearDeepseekKey = form.elements.clearDeepseekKey.checked;
    patch.clearQwenKey = form.elements.clearQwenKey.checked;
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
      onSaved?.();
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
    status.textContent = "模型 ID 可按服务商控制台的可用模型填写。";
  } catch (error) {
    status.textContent = error.message;
  }
}
