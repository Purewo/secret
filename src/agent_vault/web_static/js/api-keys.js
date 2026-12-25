"use strict";

function renderApiKeys() {
  const container = document.querySelector("#apiKeyList");
  if (!container) return;
  container.replaceChildren();
  if (!state.apiKeys.length) {
    container.append(emptyState("还没有 API Key", "给受信任的 Agent 创建一把可撤销的访问钥匙。", false, true));
    return;
  }
  state.apiKeys.forEach((record) => {
    const row = createElement("article", "card api-key-row");
    const identity = createElement("div", "api-key-identity");
    identity.append(iconTile("key", "tile--blue"));
    const identityText = createElement("div");
    identityText.append(createElement("strong", "", record.name), createElement("small", "", record.note || "没有公开备注"));
    identityText.append(createElement("small", "api-key-permission-summary", permissionLabel(record.permissions)));
    identity.append(identityText);

    const token = createElement("div", "api-key-token");
    const tokenValue = createElement("code", "", `${record.prefix}••••••••••••`);
    tokenValue.dataset.keyId = record.id;
    token.append(tokenValue);

    const status = createElement("span", `badge ${record.status === "revoked" ? "badge--danger" : "badge--ok"}`, record.status === "revoked" ? "已撤销" : "已启用");
    const actions = createElement("div", "api-key-actions");
    const reveal = createElement("button", "btn btn--sm", "显示");
    reveal.type = "button";
    reveal.title = "显示 API Key";
    reveal.setAttribute("aria-label", `显示 ${record.name} 的 API Key`);
    reveal.disabled = record.status === "revoked";
    reveal.addEventListener("click", () => revealApiKey(record, tokenValue, reveal));
    const permission = createElement("button", "btn btn--sm", "权限");
    permission.type = "button";
    permission.disabled = record.status === "revoked";
    permission.addEventListener("click", () => openApiKeyPermissionDialog(record));
    const statusAction = createElement("button", "btn btn--sm", record.status === "revoked" ? "启用" : "撤销");
    statusAction.type = "button";
    statusAction.addEventListener("click", () => toggleApiKeyStatus(record, statusAction));
    const remove = createElement("button", "btn btn--sm btn--danger-soft", "删除");
    remove.type = "button";
    remove.addEventListener("click", () => deleteApiKey(record, remove));
    actions.append(reveal, permission, statusAction, remove);

    row.append(identity, token, status, actions);
    container.append(row);
  });
}

function permissionLabel(permissions) {
  const content = !permissions?.read ? "无内容权限" : `${permissions.add ? "可读 + 新增" : "只读"}${permissions.delete ? " · 可删除" : ""}`;
  const skills = permissions?.skill_categories?.length ? ` · Skill ${permissions.skill_categories.includes("__all__") ? "全部" : `${permissions.skill_categories.length} 类`}` : "";
  const uploads = permissions?.skill_upload_categories?.length ? " · 可上传" : "";
  const memoryCapabilities = [
    (permissions?.backup_read ?? permissions?.memory_read) && "读取",
    (permissions?.backup_upload ?? permissions?.memory_upload) && "上传",
    (permissions?.backup_delete ?? permissions?.memory_delete) && "删除",
  ].filter(Boolean);
  const memory = memoryCapabilities.length ? ` · Agent 备份 ${memoryCapabilities.join(" + ")}` : "";
  const service = serviceNames(permissions?.service_ids || []).map((name) => ` · ${name}`).join("");
  const inactiveCount = (permissions?.inactive_service_ids || []).length;
  const inactive = inactiveCount ? ` · ${inactiveCount} 项服务待重新授权` : "";
  return content + skills + uploads + memory + service + inactive;
}

function serviceName(id) {
  return state.services.find((service) => service.id === id)?.name || id;
}

function serviceNames(ids) {
  return (ids || []).map((id) => serviceName(id));
}

function selectedServiceIds() {
  return [...document.querySelectorAll("#apiPermissionServices input[name='service_ids']:checked")].map((input) => input.value);
}

function discardedInactiveServiceIds() {
  return [...document.querySelectorAll("#apiPermissionInactiveServices input[name='discard_inactive_service_ids']:checked")].map((input) => input.value);
}

function showPermissionSection(name) {
  apiKeyPermissionForm.querySelectorAll("[data-permission-section]").forEach((section) => {
    const active = section.dataset.permissionSection === name;
    section.classList.toggle("is-open", active);
    section.querySelector(".permission-section__toggle").setAttribute("aria-expanded", String(active));
    section.querySelector(".permission-section__body").hidden = !active;
  });
}

function permissionScopeLabel(values) {
  if (values.includes("__all__")) return "全部分类（含未来）";
  return values.length ? `${values.length} 个分类` : "未开放";
}

function updatePermissionSummary() {
  const selected = (name) => [...apiKeyPermissionForm.querySelectorAll(`input[name='${name}']:checked`)].map((input) => input.value);
  const level = apiKeyPermissionForm.querySelector("input[name='level']:checked")?.value || "none";
  const categories = selected("categories");
  const deleteAllowed = document.querySelector("#apiPermissionDelete").checked;
  const vaultCapabilities = [];
  if (level === "read") vaultCapabilities.push("只读");
  if (level === "add") vaultCapabilities.push("可读 + 新增");
  if (deleteAllowed) vaultCapabilities.push("可删除");
  document.querySelector("#permissionVaultSummary").textContent = vaultCapabilities.length
    ? `${vaultCapabilities.join(" · ")} · ${permissionScopeLabel(categories)}` : "未开放";

  const skillReads = [...new Set([...selected("skill_categories"), ...selected("skill_upload_categories")])];
  const skillUploads = selected("skill_upload_categories");
  document.querySelector("#permissionSkillSummary").textContent = skillReads.length || skillUploads.length
    ? `读取 ${permissionScopeLabel(skillReads)} · 上传 ${permissionScopeLabel(skillUploads)}` : "未开放";
  const memory = [];
  if (document.querySelector("#apiPermissionMemoryRead")?.checked) memory.push("读取");
  if (document.querySelector("#apiPermissionMemoryUpload")?.checked) memory.push("上传");
  if (document.querySelector("#apiPermissionMemoryDelete")?.checked) memory.push("删除");
  document.querySelector("#permissionMemorySummary").textContent = memory.length ? memory.join(" · ") : "未开放";
  const activeServices = serviceNames(selectedServiceIds());
  const remainingInactive = document.querySelectorAll("#apiPermissionInactiveServices input[name='discard_inactive_service_ids']:not(:checked)").length;
  document.querySelector("#permissionServiceSummary").textContent = activeServices.join(" · ")
    || (remainingInactive ? "未开放（有待重新授权）" : "未开放");
}

function renderServicePermissionOptions(permissions) {
  const activeIds = permissions?.service_ids || [];
  const inactiveIds = permissions?.inactive_service_ids || [];
  const servicesContainer = document.querySelector("#apiPermissionServices");
  if (!state.services.length) {
    servicesContainer.replaceChildren(createElement("p", "permission-hint", "尚未挂载任何 MCP 服务，请先在“服务中心”挂载后再授权。"));
  } else {
    servicesContainer.replaceChildren(...state.services.map((service) => {
      const reconnectRequired = service.status === "reconnect_required";
      const label = createElement("label", "permission-delete");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.name = "service_ids";
      checkbox.value = service.id;
      checkbox.disabled = reconnectRequired;
      checkbox.checked = !reconnectRequired && activeIds.includes(service.id);
      const copy = createElement("span");
      const title = createElement("strong", "", reconnectRequired ? `${service.name}（待重新连接）` : service.name);
      const description = reconnectRequired
        ? (service.status_message || "连接已停用，请先在服务中心重新连接后再授权。")
        : (inactiveIds.includes(service.id)
          ? "原授权已停用，当前未生效；勾选并保存后即可重新授权。"
          : "允许调用该 MCP 服务的全部工具，包括上游后续新增的工具。");
      copy.append(title, createElement("small", "", description));
      label.append(checkbox, copy);
      return label;
    }));
  }
  const inactiveContainer = document.querySelector("#apiPermissionInactiveServices");
  if (!inactiveIds.length) {
    inactiveContainer.replaceChildren();
    return;
  }
  const block = createElement("div", "permission-inactive");
  block.append(
    createElement("strong", "", "已停用的旧服务授权（不能调用）"),
    createElement("p", "permission-hint", "服务地址变更或升级后旧授权会自动停用，不会预先勾选。如需恢复，请先确保服务已重新连接，再在上方重新勾选；普通保存会保留停用记录，勾选下方选项可清除记录。"),
  );
  inactiveIds.forEach((id) => {
    const existing = state.services.find((service) => service.id === id);
    const label = createElement("label", "permission-delete");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.name = "discard_inactive_service_ids";
    checkbox.value = id;
    checkbox.checked = false;
    const copy = createElement("span");
    const statusNote = !existing
      ? "该服务已不存在，勾选以清除停用记录。"
      : existing.status === "reconnect_required"
        ? "服务待重新连接；重连前无法重新授权，勾选可先清除此停用记录。"
        : "服务已就绪；请在上方重新勾选以恢复授权，或勾选此处清除停用记录。";
    copy.append(
      createElement("strong", "", existing ? `${existing.name} (${id})` : id),
      createElement("small", "", statusNote),
    );
    label.append(checkbox, copy);
    block.append(label);
  });
  inactiveContainer.replaceChildren(block);
}

function openApiKeyPermissionDialog(record) {
  state.activePermissionKeyId = record.id;
  document.querySelector("#permissionKeyName").textContent = record.name;
  const permissions = record.permissions || { categories: [], read: false, add: false, delete: false };
  apiKeyPermissionForm.querySelectorAll("input[name='level']").forEach((input) => {
    input.checked = input.value === (permissions.read ? (permissions.add ? "add" : "read") : "none");
  });
  const categoryList = document.querySelector("#apiPermissionCategoryList");
  categoryList.replaceChildren();
  [{ id: "__all__", name: "全部内容分类（含未来）", entry_count: null }, ...(state.snapshot?.categories || [])].forEach((category) => {
    const label = createElement("label", "permission-category-item");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.name = "categories";
    checkbox.value = category.id;
    checkbox.checked = (permissions.categories || []).includes(category.id);
    label.append(checkbox, createElement("span", "", category.entry_count === null ? category.name : `${category.name} · ${category.entry_count}`));
    categoryList.append(label);
  });
  document.querySelector("#apiPermissionDelete").checked = Boolean(permissions.delete);
  renderServicePermissionOptions(permissions);
  document.querySelector("#apiPermissionMemoryRead").checked = Boolean(permissions.backup_read ?? permissions.memory_read);
  document.querySelector("#apiPermissionMemoryUpload").checked = Boolean(permissions.backup_upload ?? permissions.memory_upload);
  document.querySelector("#apiPermissionMemoryDelete").checked = Boolean(permissions.backup_delete ?? permissions.memory_delete);
  const skillOptions = [{ id: "__all__", name: "全部 Skill 分类（含未来）", skill_count: null }, ...state.skillCategories];
  for (const [containerId, field] of [["apiPermissionSkillCategoryList", "skill_categories"], ["apiPermissionSkillUploadCategoryList", "skill_upload_categories"]]) {
    const container = document.querySelector(`#${containerId}`);
    container.replaceChildren();
    skillOptions.forEach((category) => {
      const label = createElement("label", "permission-category-item");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.name = field;
      checkbox.value = category.id;
      checkbox.checked = (permissions[field] || []).includes(category.id);
      label.append(checkbox, createElement("span", "", category.skill_count === null ? category.name : `${category.name} · ${category.skill_count} 个 Skill`));
      container.append(label);
    });
  }
  document.querySelector("[data-api-permission-error]").textContent = "";
  updatePermissionSummary();
  showPermissionSection("general");
  apiKeyPermissionDialog.showModal();
}

function closeApiKeyPermissionDialog() {
  state.activePermissionKeyId = null;
  if (apiKeyPermissionDialog.open) apiKeyPermissionDialog.close();
}

apiKeyPermissionForm.querySelectorAll("[data-permission-section]").forEach((section) => {
  section.querySelector(".permission-section__toggle").addEventListener("click", () => {
    showPermissionSection(section.dataset.permissionSection);
  });
});

apiKeyPermissionForm.addEventListener("change", updatePermissionSummary);

async function revealApiKey(record, tokenElement, button) {
  if (button.dataset.revealed === "true") {
    tokenElement.textContent = `${record.prefix}••••••••••••`;
    tokenElement.classList.remove("is-visible");
    button.dataset.revealed = "false";
    button.textContent = "显示";
    button.title = "显示 API Key";
    const copy = button.parentElement.querySelector(".api-key-copy");
    if (copy) copy.hidden = true;
    return;
  }
  button.disabled = true;
  try {
    const payload = await api(`/api/api-keys/${encodeURIComponent(record.id)}/reveal`, { method: "POST", body: "{}" });
    tokenElement.textContent = payload.api_key;
    tokenElement.classList.add("is-visible");
    button.dataset.revealed = "true";
    button.title = "隐藏 API Key";
    button.textContent = "隐藏";
    let copy = button.parentElement.querySelector(".api-key-copy");
    if (!copy) {
      copy = createElement("button", "btn btn--sm api-key-copy", "复制");
      copy.type = "button";
      copy.addEventListener("click", async () => {
        await navigator.clipboard.writeText(tokenElement.textContent);
        toast("已复制 API Key", "请通过安全渠道交给受信任的 Agent。 ");
      });
      button.parentElement.insertBefore(copy, button.nextSibling);
    }
    copy.hidden = false;
    payload.api_key = "";
  } catch (error) {
    toast("读取 API Key 失败", error.message, "error");
  } finally {
    button.disabled = false;
  }
}

function openApiKeyActionDialog(record, type, button) {
  state.pendingApiKeyAction = { record, type, button };
  const destructive = type === "delete";
  const restoring = type === "restore";
  document.querySelector("#apiKeyActionTitle").textContent = destructive ? "永久删除 API Key" : restoring ? "重新启用 API Key" : "撤销 API Key";
  document.querySelector("#apiKeyActionName").textContent = record.name;
  document.querySelector("#apiKeyActionPrefix").textContent = `${record.prefix}••••••••••••`;
  document.querySelector("#apiKeyActionLead").textContent = destructive
    ? "这会永久删除这把钥匙，任何持有它的 Agent 都将立即失去访问权限。"
    : restoring
      ? "这会恢复这把钥匙当前保存的权限配置，持有它的 Agent 将重新获得访问权限。"
      : "这会立即阻止这把钥匙认证，但之后仍可以重新启用。";
  const warning = document.querySelector("#apiKeyActionWarning");
  warning.hidden = !destructive;
  const confirm = document.querySelector("#apiKeyActionConfirm");
  confirm.textContent = destructive ? "永久删除" : restoring ? "重新启用" : "撤销访问";
  confirm.className = destructive ? "btn btn--danger" : "btn btn--primary";
  apiKeyActionDialog.showModal();
}

function closeApiKeyActionDialog() {
  state.pendingApiKeyAction = null;
  if (apiKeyActionDialog.open) apiKeyActionDialog.close();
}

async function toggleApiKeyStatus(record, button) {
  const revoked = record.status === "revoked";
  openApiKeyActionDialog(record, revoked ? "restore" : "revoke", button);
}

async function deleteApiKey(record, button) {
  openApiKeyActionDialog(record, "delete", button);
}

async function confirmApiKeyAction() {
  const pending = state.pendingApiKeyAction;
  if (!pending) return;
  const { record, type, button } = pending;
  button.disabled = true;
  closeApiKeyActionDialog();
  try {
    if (type === "delete") {
      await api(`/api/api-keys/${encodeURIComponent(record.id)}`, { method: "DELETE" });
    } else {
      await api(`/api/api-keys/${encodeURIComponent(record.id)}/${type}`, { method: "POST", body: "{}" });
    }
    await loadSnapshot();
    toast(type === "delete" ? "API Key 已永久删除" : type === "restore" ? "API Key 已启用" : "API Key 已撤销", type === "delete" ? `${record.name} 已从独立密钥库移除。` : type === "restore" ? `${record.name} 已恢复访问。` : `${record.name} 已不能继续访问内容 API。`);
  } catch (error) {
    button.disabled = false;
    toast(type === "delete" ? "删除失败" : "状态更新失败", error.message, "error");
  }
}

function openApiKeyDialog() {
  apiKeyForm.reset();
  clearFormError(apiKeyForm);
  apiKeyDialog.showModal();
  window.setTimeout(() => apiKeyForm.elements.name.focus(), 50);
}

function closeApiKeyDialog() {
  if (apiKeyDialog.open) apiKeyDialog.close();
}

function closeApiKeyRevealDialog() {
  document.querySelector("#apiKeyRevealValue").textContent = "avk_••••••••";
  if (apiKeyRevealDialog.open) apiKeyRevealDialog.close();
}

function openApiKeyRevealDialog(record) {
  document.querySelector("#apiKeyRevealName").textContent = record.name;
  document.querySelector("#apiKeyRevealValue").textContent = record.api_key;
  document.querySelector("#apiKeyRevealCopy").onclick = async () => {
    await navigator.clipboard.writeText(record.api_key);
    toast("已复制 API Key", "请通过安全渠道交给受信任的 Agent。 ");
  };
  apiKeyRevealDialog.showModal();
}

apiKeyForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearFormError(apiKeyForm);
  if (!apiKeyForm.reportValidity()) return;
  const button = apiKeyForm.querySelector("button[type='submit']");
  setLoading(button, true);
  try {
    const payload = await api("/api/api-keys", {
      method: "POST",
      body: JSON.stringify({
        name: apiKeyForm.elements.name.value.trim(),
        note: apiKeyForm.elements.note.value.trim(),
      }),
    });
    closeApiKeyDialog();
    await loadSnapshot();
    openApiKeyRevealDialog(payload.api_key);
    toast("API Key 已创建", "可在权限管理中为它授权。");
  } catch (error) {
    showFormError(apiKeyForm, error.message);
  } finally {
    setLoading(button, false);
  }
});

apiKeyPermissionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const errorRegion = document.querySelector("[data-api-permission-error]");
  errorRegion.textContent = "";
  const level = apiKeyPermissionForm.querySelector("input[name='level']:checked")?.value || "none";
  const categories = [...apiKeyPermissionForm.querySelectorAll("input[name='categories']:checked")].map((input) => input.value);
  const skillCategories = [...apiKeyPermissionForm.querySelectorAll("input[name='skill_categories']:checked")].map((input) => input.value);
  const skillUploadCategories = [...apiKeyPermissionForm.querySelectorAll("input[name='skill_upload_categories']:checked")].map((input) => input.value);
  const discardedInactive = discardedInactiveServiceIds();
  const permissions = {
    categories,
    skill_categories: skillCategories,
    skill_upload_categories: skillUploadCategories,
    service_ids: selectedServiceIds(),
    read: level !== "none",
    add: level === "add",
    delete: document.querySelector("#apiPermissionDelete").checked,
    backup_read: document.querySelector("#apiPermissionMemoryRead").checked,
    backup_upload: document.querySelector("#apiPermissionMemoryUpload").checked,
    backup_delete: document.querySelector("#apiPermissionMemoryDelete").checked,
  };
  if (discardedInactive.length) permissions.discard_inactive_service_ids = discardedInactive;
  const button = apiKeyPermissionForm.querySelector("button[type='submit']");
  setLoading(button, true);
  try {
    await api(`/api/api-keys/${encodeURIComponent(state.activePermissionKeyId)}/permissions`, {
      method: "POST",
      body: JSON.stringify(permissions),
    });
    closeApiKeyPermissionDialog();
    await loadSnapshot();
    toast("权限已保存", "新的分类范围会在下一次 Agent 请求时生效。");
  } catch (error) {
    errorRegion.textContent = error.message;
  } finally {
    setLoading(button, false);
  }
});

document.querySelectorAll("[data-close-api-key]").forEach((button) => {
  button.addEventListener("click", closeApiKeyDialog);
});

document.querySelectorAll("[data-close-api-key-reveal]").forEach((button) => {
  button.addEventListener("click", closeApiKeyRevealDialog);
});

document.querySelectorAll("[data-close-api-permission]").forEach((button) => {
  button.addEventListener("click", closeApiKeyPermissionDialog);
});

document.querySelectorAll("[data-close-api-action]").forEach((button) => {
  button.addEventListener("click", closeApiKeyActionDialog);
});

apiKeyDialog.addEventListener("click", (event) => {
  if (event.target === apiKeyDialog) closeApiKeyDialog();
});

apiKeyRevealDialog.addEventListener("click", (event) => {
  if (event.target === apiKeyRevealDialog) closeApiKeyRevealDialog();
});

apiKeyPermissionDialog.addEventListener("click", (event) => {
  if (event.target === apiKeyPermissionDialog) closeApiKeyPermissionDialog();
});

apiKeyActionDialog.addEventListener("click", (event) => {
  if (event.target === apiKeyActionDialog) closeApiKeyActionDialog();
});

document.querySelector("#apiKeyActionConfirm").addEventListener("click", confirmApiKeyAction);
document.querySelectorAll("[data-open-api-key]").forEach((button) => button.addEventListener("click", openApiKeyDialog));
