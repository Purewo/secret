"use strict";

function serviceBase() {
  const local = ["localhost", "[::1]"].includes(location.hostname) || /^127(?:\.\d+){3}$/.test(location.hostname);
  return local ? "http://127.0.0.1:2006/mcp" : new URL("/mcp", location.origin).href;
}

function renderServices() {
  document.querySelector("#mountedServices").replaceChildren(...state.services.map((service) => {
    const check = state.serviceChecks[service.id] || {};
    const card = createElement("article", "card service-card");
    const status = createElement("p", check.error ? "service-card__error" : "", check.error
      || (check.tools ? `连接正常 · ${check.tools.length} 个工具` : check.pending ? "正在检测…" : "尚未检测"));
    status.setAttribute("role", "status");
    const details = document.createElement("dl");
    const row = (title, ...content) => {
      const value = document.createElement("dd");
      value.append(...content);
      details.append(createElement("dt", "", title), value);
    };
    row("上游 MCP 地址", createElement("code", "", service.url));
    row("Bearer Token", service.has_token ? "已加密保存" : "未设置");
    row("专用入口", createElement("code", "", `${serviceBase()}/${service.id}`));
    if (check.tools?.length) {
      const tools = document.createElement("details");
      const list = createElement("ul", "service-tools");
      check.tools.forEach((tool) => {
        const item = document.createElement("li");
        item.append(createElement("code", "", tool.name), createElement("span", "", tool.description));
        list.append(item);
      });
      tools.append(createElement("summary", "", "查看工具"), list);
      row("已发现工具", tools);
    }
    const actions = createElement("div", "service-actions");
    [["重新检测", () => checkService(service.id)], ["编辑", () => openServiceDialog(service)], ["删除", () => deleteService(service)]].forEach(([text, action]) => {
      const button = createElement("button", `btn btn--sm ${text === "删除" ? "btn--danger-soft" : ""}`.trim(), text);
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

function openServiceDialog(service = null) {
  state.editingServiceId = service?.id || null;
  serviceForm.reset();
  clearFormError(serviceForm);
  const { name, id, url } = serviceForm.elements;
  name.value = service?.name || "";
  id.value = service?.id || "";
  id.disabled = Boolean(service);
  id.dataset.edited = "";
  url.value = service?.url || "";
  document.querySelector("#serviceDialogTitle").textContent = service ? "编辑 MCP 服务" : "挂载 MCP 服务";
  document.querySelector("#serviceTokenHint").textContent = service?.has_token
    ? "已加密保存。留空则继续使用，填写新 Token 则替换" : "加密保存，仅由服务中心使用。上游不需要认证时可留空";
  document.querySelector("#serviceClearToken").hidden = !service?.has_token;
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

document.querySelector("#serviceMount").addEventListener("click", () => openServiceDialog());
document.querySelectorAll("[data-close-service]").forEach((button) => button.addEventListener("click", () => serviceDialog.close()));

serviceForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearFormError(serviceForm);
  if (!serviceForm.reportValidity()) return;
  const { name, id, url, token, clear_token: clearToken } = serviceForm.elements;
  const payload = { name: name.value.trim(), url: url.value.trim() };
  if (token.value.trim()) payload.token = token.value.trim();
  else if (clearToken.checked) payload.token = "";
  const editing = state.editingServiceId;
  if (!editing) payload.id = id.value;
  const button = serviceForm.querySelector("button[type='submit']");
  setLoading(button, true);
  try {
    const path = editing ? `/api/services/${encodeURIComponent(editing)}` : "/api/services";
    const { service } = await api(path, { method: "POST", body: JSON.stringify(payload) });
    serviceDialog.close();
    toast("MCP 服务已保存", editing ? service.name : "在 API 密钥权限中勾选后，Agent 即可使用。");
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
