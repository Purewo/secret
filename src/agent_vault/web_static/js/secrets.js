"use strict";

function allSecrets() {
  if (!state.snapshot) return [];
  const assigned = state.snapshot.entries.flatMap((entry) =>
    entry.variables.map((record) => ({ ...record, entryLabel: entry.id, entryId: entry.id })),
  );
  const unassigned = state.snapshot.unassigned.map((record) => ({ ...record, entryLabel: "待整理", entryId: null }));
  return [...assigned, ...unassigned].sort((a, b) => a.name.localeCompare(b.name));
}

function renderSecrets() {
  const container = document.querySelector("#secretList");
  const query = state.query.toLocaleLowerCase("zh-CN");
  const searching = Boolean(query);
  const source = searching ? allSecrets() : state.snapshot.unassigned.map((record) => ({ ...record, entryLabel: "待整理", entryId: null }));
  const matches = source.filter((record) => {
    if (!searching) return true;
    return `${record.field_name || ""} ${record.name} ${record.note || ""} ${record.entryLabel} ${(record.tags || []).join(" ")}`
      .toLocaleLowerCase("zh-CN")
      .includes(query);
  });
  const records = searching ? matches.slice(0, 50) : matches;
  document.querySelector("#lookupMode").textContent = searching ? "SEARCH RESULTS" : "NEEDS A HOME";
  document.querySelector("#lookupTitle").textContent = searching ? "检索结果" : "待整理变量";
  document.querySelector("#lookupDescription").textContent = searching
    ? `正在查找与“${state.query}”有关的变量。`
    : "这些变量尚未归入任何资源，值得顺手整理一下。";
  document.querySelector("#lookupCount").textContent = matches.length > records.length
    ? `前 ${records.length} / 共 ${matches.length} 条`
    : `${records.length} 条`;
  container.replaceChildren();
  if (!records.length) {
    container.append(emptyState(
      searching ? "没有匹配的变量" : "已经整理得很干净",
      searching ? "换个变量名、资源名、公开备注或标签试试。" : "目前没有尚未归类的秘密变量。",
      false,
      true,
    ));
    return;
  }

  records.forEach((record) => {
    const row = createElement("div", "secret-row lookup-row");
    const name = createElement("div", "secret-name");
    const icon = createElement("span", "secret-name__icon", "◆");
    const nameText = createElement("div");
    const strong = createElement("strong", "", record.field_name || record.name);
    strong.title = record.name;
    const note = createElement("small", "", record.note || "没有公开备注");
    const inlineValue = createElement("code", "lookup-inline-value is-masked", "••••••••••••••••");
    inlineValue.hidden = true;
    nameText.append(strong, note, inlineValue);
    name.append(icon, nameText);

    const entry = createElement("span", "secret-entry", record.entryLabel);
    entry.title = record.entryLabel;
    const tags = createElement("div", "tag-row");
    appendTags(tags, record.tags);
    const date = createElement("span", "secret-date", formatDate(record.updated_at));
    const actions = createElement("div", "lookup-actions");
    if (record.entryId) {
      const open = createElement("button", "lookup-action lookup-action--open", "打开资源");
      open.type = "button";
      open.addEventListener("click", () => openDetail(record.entryId));
      actions.append(open);
    } else {
      const reveal = createElement("button", "lookup-action", "显示");
      reveal.type = "button";
      reveal.setAttribute("aria-label", `显示 ${record.name}`);
      reveal.addEventListener("click", () => toggleSecretValue(record.name, inlineValue, reveal));
      const copy = createElement("button", "lookup-action lookup-action--copy", "复制");
      copy.type = "button";
      copy.setAttribute("aria-label", `复制 ${record.name}`);
      copy.addEventListener("click", () => copySecretValue(record.name, copy));
      actions.append(reveal, copy);
    }
    row.append(name, entry, tags, date, actions);
    container.append(row);
  });
}

function populateEntrySelect(selectedId = "") {
  secretEntrySelect.replaceChildren();
  const none = new Option("暂不归类", "");
  secretEntrySelect.append(none);
  (state.snapshot?.entries || []).forEach((entry) => {
    secretEntrySelect.append(new Option(`${entry.id} · ${entry.description}`, entry.id));
  });
  secretEntrySelect.value = selectedId;
}

function openSecretDialog(entryId = "") {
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
    const entry = secretForm.elements.entry.value;
    await api(entry ? "/api/entries/fields" : "/api/secrets", {
      method: "POST",
      body: JSON.stringify(entry ? {entry, fields: [field]} : field),
    });
    closeDialog(secretDialog);
    await loadSnapshot();
    toast("秘密已加密保存", `${variableName} 已安全写入保险柜。`);
  } catch (error) {
    showFormError(secretForm, error.message);
  } finally {
    setLoading(button, false);
  }
});

document.querySelector("[data-toggle-secret]").addEventListener("click", (event) => {
  const reveal = secretValue.classList.toggle("is-masked") === false;
  event.currentTarget.setAttribute("aria-label", reveal ? "隐藏秘密值" : "显示秘密值");
});

document.querySelector("#unassignedCard").addEventListener("click", () => {
  updateSearch("", null);
  navigate("secrets");
});
