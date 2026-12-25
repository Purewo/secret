"use strict";

function serviceBase() {
  const local = ["localhost", "[::1]"].includes(location.hostname) || /^127(?:\.\d+){3}$/.test(location.hostname);
  return local ? "http://127.0.0.1:2006/mcp" : new URL("/mcp", location.origin).href;
}

function renderServices() {
  const container = document.querySelector("#mountedServices");
  if (!state.services.length) {
    const empty = createElement("article", "card service-card service-card--empty");
    empty.append(
      createElement("h2", "", "尚未挂载 MCP 服务"),
      createElement("p", "", "点击右上角「挂载 MCP 服务」接入 Streamable HTTP 上游。挂载后可在此检测连接、查看工具，并在 API 密钥权限中按需授权。"),
    );
    container.replaceChildren(empty);
    return;
  }
  container.replaceChildren(...state.services.map((service) => {
    const reconnectRequired = service.status === "reconnect_required";
    const check = reconnectRequired ? {} : (state.serviceChecks[service.id] || {});
    const card = createElement("article", `card service-card${reconnectRequired ? " service-card--reconnect" : ""}`);
    const statusText = reconnectRequired
      ? (service.status_message || "连接已停用，请编辑并保存以重新连接。")
      : (check.error
        || (check.tools ? (check.tools.length ? `连接正常 · ${check.tools.length} 个工具` : "连接正常 · 暂无工具") : check.pending ? "正在检测…" : "尚未检测"));
    const status = createElement("p", (reconnectRequired || check.error) ? "service-card__error" : "", statusText);
    status.setAttribute("role", "status");
    const details = document.createElement("dl");
    const row = (title, ...content) => {
      const value = document.createElement("dd");
      value.append(...content);
      details.append(createElement("dt", "", title), value);
    };
    row("连接状态", reconnectRequired ? "待重新连接（已停用）" : "已就绪");
    row("上游 MCP 地址", createElement("code", "", service.url));
    row("Bearer Token", service.has_token ? "已加密保存（不回显）" : "未设置");
    row("专用入口", createElement("code", "", `${serviceBase()}/${service.id}`));
    row("工具名前缀", createElement("code", "", `${service.id}.`));
    if (!reconnectRequired && check.tools) {
      if (check.tools.length) {
        const tools = document.createElement("details");
        const list = createElement("ul", "service-tools");
        check.tools.forEach((tool) => {
          const item = document.createElement("li");
          item.append(createElement("code", "", tool.name), createElement("span", "", tool.description || "无说明"));
          list.append(item);
        });
        tools.append(createElement("summary", "", `查看工具（${check.tools.length}）`), list);
        row("已发现工具", tools);
      } else {
        row("已发现工具", "上游未返回任何工具");
      }
    }
    const actions = createElement("div", "service-actions");
    const buttons = reconnectRequired
      ? [["重新连接", () => openServiceDialog(service)], ["删除", () => deleteService(service)]]
      : [["重新检测", () => checkService(service.id)], ["编辑", () => openServiceDialog(service)], ["删除", () => deleteService(service)]];
    buttons.forEach(([text, action]) => {
      const extraClass = text === "删除" ? "btn--danger-soft" : (text === "重新连接" ? "btn--primary" : "");
      const button = createElement("button", `btn btn--sm ${extraClass}`.trim(), text);
      button.type = "button";
      button.disabled = text === "重新检测" && Boolean(check.pending);
      button.setAttribute("aria-label", `${text} ${service.name}`);
      button.addEventListener("click", action);
      actions.append(button);
    });
    const head = createElement("div", "card__head");
    head.append(iconTile("nodes"), createElement("h2", "", service.name));
    card.append(head, status, details, actions);
    return card;
  }));
}

async function checkService(id) {
  const service = state.services.find((item) => item.id === id);
  if (service?.status === "reconnect_required") return;
  const check = { pending: true };
  state.serviceChecks[id] = check;
  renderServices();
  let result;
  try {
    result = { tools: (await api(`/api/services/${encodeURIComponent(id)}/check`, { method: "POST", body: "{}" })).tools };
  } catch (error) {
    result = { error: error.message };
  }
  if (state.serviceChecks[id] !== check) return; // A newer check or edit replaced this one.
  state.serviceChecks[id] = result;
  renderServices();
}

function updateServiceFormNotices() {
  const editing = state.editingService;
  const { url } = serviceForm.elements;
  const reconnectNotice = document.querySelector("#serviceReconnectNotice");
  const urlChangeNotice = document.querySelector("#serviceUrlChangeNotice");
  const tokenHint = document.querySelector("#serviceTokenHint");
  const urlChanged = Boolean(editing) && url.value.trim() !== editing.url;
  if (editing?.status === "reconnect_required") {
    reconnectNotice.textContent = editing.status_message || "连接已停用，保存后将重新连接；原 API Key 授权仍需在权限管理中重新勾选。";
    reconnectNotice.hidden = false;
  } else {
    reconnectNotice.textContent = "";
    reconnectNotice.hidden = true;
  }
  if (urlChanged) {
    urlChangeNotice.textContent = editing.has_token
      ? "已修改 MCP 地址：须重新填写 Bearer Token 或勾选“清除已保存的 Token”，且原 API Key 授权会停用，需重新授权。"
      : "已修改 MCP 地址：保存后原 API Key 授权会停用，需在权限管理中重新授权。";
    urlChangeNotice.hidden = false;
    tokenHint.textContent = editing.has_token
      ? "更换地址时不能沿用旧 Token，请填写新 Token 或勾选下方清除选项。"
      : "加密保存，仅由服务中心使用。上游不需要认证时可留空";
  } else {
    urlChangeNotice.textContent = "";
    urlChangeNotice.hidden = true;
    tokenHint.textContent = editing?.has_token
      ? "已加密保存（不回显）。留空则继续使用，填写新 Token 则替换"
      : "加密保存，仅由服务中心使用。上游不需要认证时可留空";
  }
}

function openServiceDialog(service = null) {
  state.editingServiceId = service?.id || null;
  state.editingService = service || null;
  serviceForm.reset();
  clearFormError(serviceForm);
  const { name, id, url, token } = serviceForm.elements;
  name.value = service?.name || "";
  id.value = service?.id || "";
  id.disabled = Boolean(service);
  id.dataset.edited = "";
  url.value = service?.url || "";
  token.value = "";
  document.querySelector("#serviceDialogTitle").textContent = !service
    ? "挂载 MCP 服务"
    : (service.status === "reconnect_required" ? "重新连接 MCP 服务" : "编辑 MCP 服务");
  document.querySelector("#serviceClearToken").hidden = !service?.has_token;
  updateServiceFormNotices();
  serviceDialog.showModal();
}

async function deleteService(service) {
  if (!window.confirm(`确定删除“${service.name}”吗？已保存的 Token 和各 API Key 对它的授权会一并移除。`)) return;
  try {
    await api(`/api/services/${encodeURIComponent(service.id)}`, { method: "DELETE" });
    delete state.serviceChecks[service.id];
    await loadSnapshot();
    toast("MCP 服务已删除", service.name);
  } catch (error) {
    toast("删除失败", error.message, "error");
  }
}

serviceForm.elements.id.addEventListener("input", (event) => { event.currentTarget.dataset.edited = "true"; });

serviceForm.elements.name.addEventListener("input", (event) => {
  const id = serviceForm.elements.id;
  if (id.disabled || id.dataset.edited) return;
  id.value = event.currentTarget.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 40);
});

serviceForm.elements.url.addEventListener("input", updateServiceFormNotices);

document.querySelector("#serviceMount").addEventListener("click", () => openServiceDialog());
document.querySelectorAll("[data-close-service]").forEach((button) => button.addEventListener("click", () => {
  serviceForm.elements.token.value = "";
  serviceDialog.close();
}));
serviceForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearFormError(serviceForm);
  if (!serviceForm.reportValidity()) return;
  const { name, id, url, token, clear_token: clearToken } = serviceForm.elements;
  const editing = state.editingServiceId;
  const editingService = state.editingService;
  const nextUrl = url.value.trim();
  const urlChanged = Boolean(editingService) && nextUrl !== editingService.url;
  if (urlChanged && editingService.has_token && !token.value.trim() && !clearToken.checked) {
    showFormError(serviceForm, "更换 MCP 地址时须重新填写 Token，或选择清除已保存的 Token。");
    return;
  }
  const payload = { name: name.value.trim(), url: nextUrl };
  if (token.value.trim()) payload.token = token.value.trim();
  else if (clearToken.checked) payload.token = "";
  if (!editing) payload.id = id.value;
  const button = serviceForm.querySelector("button[type='submit']");
  setLoading(button, true);
  try {
    const path = editing ? `/api/services/${encodeURIComponent(editing)}` : "/api/services";
    const { service } = await api(path, { method: "POST", body: JSON.stringify(payload) });
    delete state.serviceChecks[service.id];
    serviceDialog.close();
    const needsRegrant = !editing || urlChanged || editingService?.status === "reconnect_required";
    toast("MCP 服务已保存", needsRegrant ? "请在 API 密钥权限中重新勾选授权，Agent 即可使用。" : service.name);
    await loadSnapshot();
    checkService(service.id);
  } catch (error) {
    showFormError(serviceForm, error.message);
  } finally {
    token.value = "";
    setLoading(button, false);
  }
});

document.querySelector("#serviceApiKeys").addEventListener("click", () => {
  navigate("settings");
  setPersonalTab("apiKeys");
});
