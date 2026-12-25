"use strict";

function openDetail(entryId) {
  const entry = state.snapshot?.entries.find((item) => item.id === entryId);
  if (!entry) {
    toast("暂时打不开详情", "请刷新页面后再试。", "error");
    return;
  }
  state.activeEntryId = entry.id;
  document.querySelector("#detailIcon").textContent = entry.id.slice(0, 2);
  document.querySelector("#detailCount").textContent = `${entry.secret_count} 个变量`;
  document.querySelector("#detailTitle").textContent = entry.id;
  document.querySelector("#detailDescription").textContent = entry.description;
  document.querySelector("#detailEditEntry").hidden = !accountTemplateParts(entry);
  populateCategoryOptions(document.querySelector("#detailCategorySelect"), categoryIdForEntry(entry));
  const tags = document.querySelector("#detailTags");
  tags.replaceChildren();
  appendTags(tags, entry.tags);
  renderDetailVariables(entry);
  if (!detailDialog.open) detailDialog.showModal();
}

function clearAccountPreviewTimer() {
  if (state.accountPreviewTimer) window.clearInterval(state.accountPreviewTimer);
  state.accountPreviewTimer = null;
}

function accountValueRow(name, label, masked = true) {
  const row = createElement("div", "account-preview__row");
  row.append(createElement("span", "account-preview__label", label));
  const value = createElement("code", `account-preview__value${masked ? " is-masked" : ""}`, masked ? "••••••••••••••••" : "读取中");
  const action = createElement("button", "btn btn--sm", masked ? "显示" : "复制");
  action.type = "button";
  action.addEventListener("click", () => masked ? toggleSecretValue(name, value, action) : copySecretValue(name, action));
  row.append(value, action);
  return row;
}

async function renderAccountTemplateCard(parts) {
  clearAccountPreviewTimer();
  const container = document.querySelector("#detailVariableList");
  const card = createElement("section", "card account-preview-card");
  const accountValue = createElement("strong", "account-preview__account", "读取中…");
  card.append(createElement("span", "account-preview__kicker", "账号"), accountValue, createElement("small", "account-preview__hint", "账号默认显示，密码保持隐藏"));
  container.prepend(card);
  try {
    const account = await requestSecretValue(parts.account.name);
    if (!card.isConnected) return;
    accountValue.textContent = account.value;
    account.value = "";
  } catch (error) {
    accountValue.textContent = "账号读取失败";
  }
  card.append(accountValueRow(parts.password.name, "密码"));
  if (parts.twoFactor) {
    const twoFactor = createElement("div", "account-preview__totp");
    const totpLabel = createElement("span", "account-preview__label", "2FA 动态验证码");
    const code = createElement("strong", "account-preview__totp-code", "------");
    const countdown = createElement("span", "account-preview__countdown", "读取中");
    twoFactor.append(totpLabel, code, countdown);
    card.append(twoFactor);
    let twoFactorSecret = "";
    const refresh = async () => {
      try {
        if (!twoFactorSecret) {
          const secret = await requestSecretValue(parts.twoFactor.name);
          twoFactorSecret = secret.value;
          secret.value = "";
        }
        const result = await generateTotp(twoFactorSecret);
        if (!card.isConnected) return;
        code.textContent = result.code;
        countdown.textContent = `${result.remaining}s 后过期`;
      } catch (error) {
        code.textContent = "不可用";
        countdown.textContent = "请检查 2FA 密钥格式";
      }
    };
    await refresh();
    state.accountPreviewTimer = window.setInterval(refresh, 1000);
  }
}

function renderDetailVariables(entry) {
  const container = document.querySelector("#detailVariableList");
  container.replaceChildren();
  clearAccountPreviewTimer();
  const template = accountTemplateParts(entry);
  if (template) {
    renderAccountTemplateCard(template);
    template.custom.forEach((record, index) => renderDetailVariable(record, index, container));
    return;
  }
  if (!entry.variables.length) {
    container.append(emptyState(
      "这个条目还是空的",
      "添加第一枚秘密变量，让它真正开始工作。",
      false,
      true,
    ));
    return;
  }

  entry.variables.forEach((record, index) => renderDetailVariable(record, index, container));
}

function renderDetailVariable(record, index, container) {
    const item = createElement("section", "card detail-variable");
    item.dataset.position = String(index + 1);

    const heading = createElement("div", "detail-variable__heading");
    const identity = createElement("div", "detail-variable__identity");
    const name = createElement("strong", "", record.field_name || record.name);
    name.title = record.name;
    const note = createElement("small", "", record.note || "没有公开备注");
    identity.append(name, note);
    if (record.field_name && record.field_name !== record.name) {
      identity.append(createElement("small", "", `脚本引用：${record.name}`));
    }
    heading.append(iconTile("key", "tile--sm"), identity);

    const valueRow = createElement("div", "detail-value-row");
    const value = createElement("code", "detail-value is-masked", "••••••••••••••••");
    value.setAttribute("aria-label", `${record.name} 当前为隐藏状态`);
    const actions = createElement("div", "detail-variable__actions");
    const reveal = createElement("button", "btn btn--sm", "显示");
    reveal.type = "button";
    reveal.setAttribute("aria-label", `显示 ${record.name}`);
    reveal.addEventListener("click", () => toggleSecretValue(record.name, value, reveal));
    const copy = createElement("button", "btn btn--sm", "复制");
    copy.type = "button";
    copy.setAttribute("aria-label", `复制 ${record.name}`);
    copy.addEventListener("click", () => copySecretValue(record.name, copy));
    actions.append(reveal, copy);
    const edit = createElement("button", "btn btn--sm", "修改");
    edit.type = "button";
    edit.addEventListener("click", () => addFieldRow(record));
    const remove = createElement("button", "btn btn--sm btn--danger-soft", "删除");
    remove.type = "button";
    remove.addEventListener("click", async () => {
      const entry = state.activeEntryId;
      if (!confirm(`删除 ${entry} 中的 ${record.field_name || record.name}？`)) return;
      try {
        await api(`/api/secrets/${encodeURIComponent(record.name)}`, {method: "DELETE"});
        await loadSnapshot();
        if (state.activeEntryId === entry) openDetail(entry);
      } catch (error) { toast("删除失败", error.message, "error"); }
    });
    actions.append(edit, remove);
    valueRow.append(value, actions);

    const foot = createElement("div", "detail-variable__foot");
    const tagRow = createElement("div", "tag-row");
    appendTags(tagRow, record.tags);
    foot.append(tagRow, createElement("span", "", `更新于 ${formatDate(record.updated_at)}`));
    item.append(heading, valueRow, foot);
  container.append(item);
}

function closeDetail() {
  state.activeEntryId = null;
  clearAccountPreviewTimer();
  document.querySelector("#detailVariableList").replaceChildren();
  if (detailDialog.open) detailDialog.close();
}

document.querySelectorAll("[data-close-detail]").forEach((button) => {
  button.addEventListener("click", closeDetail);
});

detailDialog.addEventListener("click", (event) => {
  if (event.target === detailDialog) closeDetail();
});

detailDialog.addEventListener("close", () => {
  resetFieldRows();
  state.activeEntryId = null;
  clearAccountPreviewTimer();
  document.querySelector("#detailVariableList").replaceChildren();
});

const detailFieldsForm = document.querySelector("#detailFieldsForm");
const detailFieldRows = document.querySelector("#detailFieldRows");

function resetFieldRows() {
  detailFieldRows.replaceChildren();
  detailFieldsForm.hidden = true;
  clearFormError(detailFieldsForm);
}

function addFieldRow(record) {
  if (detailFieldsForm.dataset.saving) return;
  const row = document.createElement("fieldset");
  row.className = "detail-field-row";
  row.innerHTML = `<label class="field"><span>字段名</span><input name="name" required maxlength="128" pattern="[A-Za-z_][A-Za-z0-9_]*" placeholder="例如 token"></label>
    <label class="field"><span>秘密值</span><textarea name="value" class="is-masked" required rows="2" spellcheck="false"></textarea></label>
    <label class="field"><span>公开备注</span><input name="note" maxlength="240"></label>
    <label class="field"><span>标签</span><input name="tags" placeholder="多个标签用逗号分隔"></label>
    <button type="button" class="btn btn--sm btn--ghost">移除此行</button>`;
  const name = row.querySelector('[name="name"]');
  if (record) {
    row.dataset.reference = record.name;
    name.value = record.field_name || record.name;
    name.readOnly = true;
    row.querySelector('[name="note"]').value = record.note || "";
    row.querySelector('[name="tags"]').value = (record.tags || []).join(", ");
  }
  row.querySelector("button").onclick = () => {
    row.remove();
    if (!detailFieldRows.children.length) resetFieldRows();
  };
  detailFieldsForm.hidden = false;
  detailFieldRows.append(row);
  (record ? row.querySelector("textarea") : name).focus();
}

document.querySelector("#detailAddSecret").addEventListener("click", () => addFieldRow());
document.querySelector("#discardFields").addEventListener("click", resetFieldRows);

detailFieldsForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (detailFieldsForm.dataset.saving || !detailFieldsForm.reportValidity()) return;
  const entry = state.activeEntryId;
  const rows = Array.from(detailFieldRows.children);
  const fields = rows.map(row => ({
    name: row.elements.namedItem("name").value.trim(), value: row.elements.namedItem("value").value,
    note: row.elements.namedItem("note").value.trim(), tags: normalizeTags(row.elements.namedItem("tags").value),
    reference: row.dataset.reference,
  }));
  detailFieldsForm.dataset.saving = "true";
  rows.forEach(row => row.disabled = true);
  try {
    await api("/api/entries/fields", {method: "POST", body: JSON.stringify({entry, fields})});
    if (state.activeEntryId === entry) resetFieldRows();
    await loadSnapshot();
    if (state.activeEntryId === entry) openDetail(entry);
  } catch (error) { if (state.activeEntryId === entry) showFormError(detailFieldsForm, error.message); }
  finally {
    delete detailFieldsForm.dataset.saving;
    rows.forEach(row => row.disabled = false);
  }
});

document.querySelector("#detailEditEntry").addEventListener("click", () => {
  const entryId = state.activeEntryId;
  closeDetail();
  if (entryId) openEntryEditor(entryId);
});

const renameDialog = document.querySelector("#renameDialog");
const renameForm = document.querySelector("#renameForm");

document.querySelector("#detailRename").addEventListener("click", () => {
  clearFormError(renameForm);
  renameForm.elements.name.value = state.activeEntryId;
  renameDialog.showModal();
  renameForm.elements.name.select();
});

renameForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearFormError(renameForm);
  if (!renameForm.reportValidity()) return;
  const id = state.activeEntryId;
  const name = renameForm.elements.name.value.trim();
  if (name === id) {
    closeDialog(renameDialog);
    return;
  }
  const button = renameForm.querySelector("button[type='submit']");
  setLoading(button, true);
  try {
    await api("/api/entries/rename", { method: "POST", body: JSON.stringify({ id, name }) });
    closeDialog(renameDialog);
    resetFieldRows();
    await loadSnapshot();
    openDetail(name);
    toast("条目已改名", `${id} 现在叫“${name}”。`);
  } catch (error) {
    showFormError(renameForm, error.message);
  } finally {
    setLoading(button, false);
  }
});

document.querySelector("#detailCategorySave").addEventListener("click", async (event) => {
  if (!state.activeEntryId) return;
  const button = event.currentTarget;
  const categoryId = document.querySelector("#detailCategorySelect").value;
  const categoryName = categories().find((category) => category.id === categoryId)?.name || "其他";
  setLoading(button, true);
  try {
    await api("/api/categories/assign", {
      method: "POST",
      body: JSON.stringify({ category: categoryId, entries: [state.activeEntryId] }),
    });
    await loadSnapshot();
    toast("归类已更新", `${state.activeEntryId} 已归入“${categoryName}”。`);
  } catch (error) {
    toast("归类失败", error.message, "error");
  } finally {
    setLoading(button, false);
  }
});
