"use strict";

function allSecrets() {
  if (!state.snapshot) return [];
  const assigned = state.snapshot.entries.flatMap((entry) =>
    entry.variables.map((record) => ({ ...record, entryLabel: entry.id, entryId: entry.id })),
  );
  const unassigned = state.snapshot.unassigned.map((record) => ({ ...record, entryLabel: "独立变量", entryId: null }));
  return [...assigned, ...unassigned].sort((a, b) => a.name.localeCompare(b.name));
}

function renderSecrets() {
  const container = document.querySelector("#secretList");
  const query = state.query.toLocaleLowerCase("zh-CN");
  const searching = Boolean(query);
  const source = searching ? allSecrets() : state.snapshot.unassigned.map((record) => ({ ...record, entryLabel: "独立变量", entryId: null }));
  const matches = source.filter((record) => {
    if (!searching) return true;
    return `${record.field_name || ""} ${record.name} ${record.note || ""} ${record.entryLabel} ${(record.tags || []).join(" ")}`
      .toLocaleLowerCase("zh-CN")
      .includes(query);
  });
  const records = searching ? matches.slice(0, 50) : matches;
  document.querySelector("#lookupTitle").textContent = searching ? "检索结果" : "独立变量";
  document.querySelector("#lookupDescription").textContent = searching
    ? `正在查找与“${state.query}”有关的变量。`
    : "单独保存、不属于任何条目的变量。";
  document.querySelector("#lookupCount").textContent = matches.length > records.length
    ? `前 ${records.length} / 共 ${matches.length} 条`
    : `${records.length} 条`;
  container.replaceChildren();
  if (!records.length) {
    container.append(emptyState(
      searching ? "没有匹配的变量" : "还没有独立变量",
      searching ? "换个变量名、资源名、公开备注或标签试试。" : "不想建条目时，可以直接添加一个变量。",
      !searching,
      true,
    ));
    return;
  }

  records.forEach((record) => {
    const row = createElement("div", "secret-row");
    const name = createElement("div", "secret-name");
    const nameText = createElement("div");
    const strong = createElement("strong", "", record.field_name || record.name);
    strong.title = record.name;
    const note = createElement("small", "", record.note || "没有公开备注");
    const inlineValue = createElement("code", "lookup-inline-value is-masked", "••••••••••••••••");
    inlineValue.hidden = true;
    nameText.append(strong, note, inlineValue);
    name.append(iconTile("key", "tile--sm"), nameText);

    const entry = createElement("span", "secret-entry", record.entryLabel);
    entry.title = record.entryLabel;
    const tags = createElement("div", "tag-row");
    appendTags(tags, record.tags);
    const date = createElement("span", "secret-date", formatDate(record.updated_at));
    const actions = createElement("div", "lookup-actions");
    if (record.entryId) {
      const open = createElement("button", "btn btn--sm", "打开资源");
      open.type = "button";
      open.addEventListener("click", () => openDetail(record.entryId));
      actions.append(open);
    } else {
      const reveal = createElement("button", "btn btn--sm", "显示");
      reveal.type = "button";
      reveal.setAttribute("aria-label", `显示 ${record.name}`);
      reveal.addEventListener("click", () => toggleSecretValue(record.name, inlineValue, reveal));
      const copy = createElement("button", "btn btn--sm", "复制");
      copy.type = "button";
      copy.setAttribute("aria-label", `复制 ${record.name}`);
      copy.addEventListener("click", () => copySecretValue(record.name, copy));
      const edit = createElement("button", "btn btn--sm", "修改");
      edit.type = "button";
      edit.setAttribute("aria-label", `修改 ${record.name}`);
      edit.addEventListener("click", () => openSecretEditor(record, edit));
      const remove = createElement("button", "btn btn--sm btn--danger-soft", "删除");
      remove.type = "button";
      remove.setAttribute("aria-label", `删除 ${record.name}`);
      remove.addEventListener("click", () => deleteStandaloneSecret(record.name));
      actions.append(reveal, copy, edit, remove);
    }
    row.append(name, entry, tags, date, actions);
    container.append(row);
  });
}

function populateEntrySelect(selectedId = "") {
  secretEntrySelect.replaceChildren();
  const none = new Option("不归入条目，单独保存", "");
  secretEntrySelect.append(none);
  (state.snapshot?.entries || []).forEach((entry) => {
    secretEntrySelect.append(new Option(`${entry.id} · ${entry.description}`, entry.id));
  });
  secretEntrySelect.value = selectedId;
}

function setSecretDialogMode(editingName) {
  state.editingSecretName = editingName;
  document.querySelector("#secretDialogTitle").textContent = editingName ? "修改变量" : "添加变量";
  document.querySelector("#secretEntryField").hidden = Boolean(editingName);
  secretForm.elements.name.readOnly = Boolean(editingName);
}

async function openSecretEditor(record, button) {
  button.disabled = true;
  try {
    const payload = await requestSecretValue(record.name);
    openSecretDialog();
    setSecretDialogMode(record.name);
    secretForm.elements.name.value = record.name;
    secretForm.elements.value.value = payload.value;
    secretForm.elements.note.value = record.note || "";
    secretForm.elements.tags.value = (record.tags || []).join(", ");
    payload.value = "";
  } catch (error) {
    toast("打开编辑失败", error.message, "error");
  } finally {
    button.disabled = false;
  }
}

async function deleteStandaloneSecret(name) {
  if (!confirm(`永久删除变量 ${name}？`)) return;
  try {
    await api(`/api/secrets/${encodeURIComponent(name)}`, { method: "DELETE" });
    await loadSnapshot();
    toast("变量已删除", `${name} 已从保险柜移除。`);
  } catch (error) {
    toast("删除失败", error.message, "error");
  }
}

function openSecretDialog(entryId = "") {
  setSecretDialogMode(null);
  secretForm.reset();
  clearFormError(secretForm);
  secretValue.classList.add("is-masked");
  populateEntrySelect(entryId);
  secretDialog.showModal();
  window.setTimeout(() => secretForm.elements.name.focus(), 50);
}

async function requestSecretValue(name) {
  return api("/api/secrets/reveal", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

async function toggleSecretValue(name, valueElement, button) {
  if (button.dataset.revealed === "true") {
    valueElement.textContent = "••••••••••••••••";
    valueElement.classList.add("is-masked");
    valueElement.setAttribute("aria-label", `${name} 当前为隐藏状态`);
    button.dataset.revealed = "false";
    button.textContent = "显示";
    button.setAttribute("aria-label", `显示 ${name}`);
    if (valueElement.classList.contains("lookup-inline-value")) valueElement.hidden = true;
    return;
  }

  button.disabled = true;
  button.textContent = "读取中";
  try {
    const payload = await requestSecretValue(name);
    valueElement.textContent = payload.value;
    valueElement.hidden = false;
    valueElement.classList.remove("is-masked");
    valueElement.setAttribute("aria-label", `${name} 的秘密值已显示`);
    button.dataset.revealed = "true";
    button.textContent = "隐藏";
    button.setAttribute("aria-label", `隐藏 ${name}`);
    payload.value = "";
  } catch (error) {
    button.textContent = "显示";
    if (valueElement.classList.contains("lookup-inline-value")) valueElement.hidden = true;
    toast("读取失败", error.message, "error");
  } finally {
    button.disabled = false;
  }
}

async function copySecretValue(name, button) {
  button.disabled = true;
  const original = button.textContent;
  button.textContent = "复制中";
  try {
    const payload = await requestSecretValue(name);
    await navigator.clipboard.writeText(payload.value);
    payload.value = "";
    button.textContent = "已复制";
    toast("已复制到剪贴板", `${name} 的值已复制，请在使用后及时清理剪贴板。`);
    window.setTimeout(() => {
      if (button.isConnected) button.textContent = original;
    }, 1800);
  } catch (error) {
    button.textContent = original;
    toast("复制失败", error.message, "error");
  } finally {
    button.disabled = false;
  }
}

secretForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearFormError(secretForm);
  if (!secretForm.reportValidity()) return;
  const button = secretForm.querySelector("button[type='submit']");
  setLoading(button, true);
  try {
    const variableName = secretForm.elements.name.value.trim();
    const field = {name: variableName, value: secretForm.elements.value.value,
      tags: normalizeTags(secretForm.elements.tags.value), note: secretForm.elements.note.value.trim()};
    const editing = state.editingSecretName;
    const entry = editing ? "" : secretForm.elements.entry.value;
    if (!editing && !entry && allSecrets().some((record) => record.name.toLowerCase() === variableName.toLowerCase())) {
      throw new Error(`变量 ${variableName} 已存在，请换个名字。`);
    }
    await api(entry ? "/api/entries/fields" : "/api/secrets", {
      method: "POST",
      body: JSON.stringify(entry ? {entry, fields: [field]} : field),
    });
    closeDialog(secretDialog);
    await loadSnapshot();
    if (!editing && !entry) {
      updateSearch("", null);
      navigate("secrets");
    }
    toast(editing ? "变量已更新" : "变量已加密保存", `${variableName} 已安全写入保险柜。`);
  } catch (error) {
    showFormError(secretForm, error.message);
  } finally {
    setLoading(button, false);
  }
});

document.querySelectorAll("[data-open-secret]").forEach((button) => button.addEventListener("click", () => openSecretDialog()));

secretDialog.addEventListener("close", () => secretForm.reset());

document.querySelector("[data-toggle-secret]").addEventListener("click", (event) => {
  const reveal = secretValue.classList.toggle("is-masked") === false;
  event.currentTarget.setAttribute("aria-label", reveal ? "隐藏秘密值" : "显示秘密值");
});

document.querySelector("#unassignedCard").addEventListener("click", () => {
  updateSearch("", null);
  navigate("secrets");
});
