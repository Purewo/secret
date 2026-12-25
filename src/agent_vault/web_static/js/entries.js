"use strict";

function filteredEntries(includeCategory = true) {
  if (!state.snapshot) return [];
  const query = state.query.toLocaleLowerCase("zh-CN");
  let entries = state.snapshot.entries;
  if (includeCategory && state.activeCategory !== "__all__") {
    entries = entries.filter((entry) => categoryIdForEntry(entry) === state.activeCategory);
  }
  if (!query) return entries;
  return entries.filter((entry) => {
    const variableText = entry.variables
      .map((record) => `${record.field_name || ""} ${record.name} ${record.note || ""} ${(record.tags || []).join(" ")}`)
      .join(" ");
    return `${entry.id} ${entry.description} ${(entry.tags || []).join(" ")} ${variableText}`
      .toLocaleLowerCase("zh-CN")
      .includes(query);
  });
}

function renderEntries(container, entries, compact) {
  container.replaceChildren();
  if (!entries.length) {
    container.append(emptyState(
      state.query ? "没有匹配的资源" : "还没有资源条目",
      state.query ? "换个关键词试试，变量名和备注也可以搜索。" : "先创建一个条目，把同一台服务器或同一个账号的秘密收在一起。",
      !state.query,
    ));
    return;
  }
  const visibleEntries = compact ? entries.slice(0, 3) : entries;
  visibleEntries.forEach((entry) => {
    const template = accountTemplateParts(entry);
    if (template) {
      const card = createElement("article", "card entry-card entry-card--account");
      const title = createElement("h3");
      const account = createElement("button", "entry-card__email", "正在读取账号…");
      account.type = "button";
      account.title = "点击复制账号";
      title.append(account);
      const category = categoryForEntry(entry);
      const categoryLabel = createElement("small", "card__meta");
      categoryLabel.append(createElement("i", `dot dot--${category.color}`), document.createTextNode(category.name));
      const heading = createElement("div", "card__heading");
      heading.append(title, categoryLabel);
      const head = createElement("div", "card__head");
      head.append(iconTile("user", "tile--blue"), heading);
      card.append(head);
      if (entry.description && entry.description !== "账号模板") card.append(createElement("p", "card__desc", entry.description));
      container.append(card);
      hydrateAccountEntryCard(card, template, account);
      const details = createElement("button", "btn btn--sm entry-card__details", "查看详情");
      details.type = "button";
      details.addEventListener("click", () => openDetail(entry.id));
      card.append(details);
      return;
    }
    const card = createElement("button", "card card--action entry-card");
    card.type = "button";
    const title = createElement("h3", "", entry.id);
    title.title = entry.id;
    const category = categoryForEntry(entry);
    const categoryLabel = createElement("small", "card__meta");
    categoryLabel.append(createElement("i", `dot dot--${category.color}`), document.createTextNode(category.name));
    const heading = createElement("div", "card__heading");
    heading.append(title, categoryLabel);
    const head = createElement("div", "card__head");
    head.append(createElement("span", "tile", entry.id.slice(0, 2)), heading);
    const tags = createElement("div", "tag-row");
    appendTags(tags, entry.tags);
    const foot = createElement("div", "card__foot");
    foot.append(tags, createElement("span", "badge", `${entry.secret_count} 个变量`));
    card.append(head, createElement("p", "card__desc", entry.description), foot);
    card.addEventListener("click", () => openDetail(entry.id));
    container.append(card);
  });
}

function renderPaginatedEntries(entries) {
  const container = document.querySelector("#allEntries");
  const pagination = document.querySelector("#entryPagination");
  const totalItems = entries.length;
  if (!totalItems) {
    renderEntries(container, [], false);
    pagination.hidden = true;
    return;
  }

  const totalPages = Math.max(1, Math.ceil(totalItems / state.entryPageSize));
  state.entryPage = Math.min(Math.max(1, state.entryPage), totalPages);
  const start = (state.entryPage - 1) * state.entryPageSize;
  const end = Math.min(start + state.entryPageSize, totalItems);
  renderEntries(container, entries.slice(start, end), false);

  document.querySelector("#entryPageRange").textContent = `第 ${start + 1}–${end} 个`;
  document.querySelector("#entryPageTotal").textContent = `共 ${totalItems} 个资源`;
  document.querySelector("#entryPageSize").value = String(state.entryPageSize);
  renderPageButtons(totalPages);
  pagination.hidden = false;
}

function renderPageButtons(totalPages) {
  const container = document.querySelector("#entryPageButtons");
  container.replaceChildren();
  container.append(pageButton("‹", state.entryPage - 1, state.entryPage === 1, "上一页", "page-arrow"));

  pageSequence(state.entryPage, totalPages).forEach((page) => {
    if (page === "…") {
      container.append(createElement("span", "page-ellipsis", "…"));
      return;
    }
    const button = pageButton(String(page), page, false, `第 ${page} 页`, "page-number");
    if (page === state.entryPage) {
      button.classList.add("is-active");
      button.setAttribute("aria-current", "page");
    }
    container.append(button);
  });

  container.append(pageButton("›", state.entryPage + 1, state.entryPage === totalPages, "下一页", "page-arrow"));
}

function openEntryDialog() {
  state.editingEntryId = null;
  entryForm.reset();
  accountCustomFields.replaceChildren();
  setAccountTemplateVisibility();
  clearFormError(entryForm);
  populateCategoryOptions(document.querySelector("#entryCategory"), "__other__");
  entryDialog.showModal();
  window.setTimeout(() => entryForm.elements.id.focus(), 50);
}

async function openEntryEditor(entryId) {
  const entry = state.snapshot?.entries.find((item) => item.id === entryId);
  const parts = entry && accountTemplateParts(entry);
  if (!entry || !parts) {
    toast("暂不支持编辑", "只有账号模板条目可以从这里编辑。", "error");
    return;
  }
  state.editingEntryId = entryId;
  entryForm.reset();
  accountCustomFields.replaceChildren();
  clearFormError(entryForm);
  populateCategoryOptions(document.querySelector("#entryCategory"), categoryIdForEntry(entry));
  entryTemplate.value = "account";
  setAccountTemplateVisibility();
  entryForm.elements.id.value = entry.id;
  entryForm.elements.description.value = entry.description === "账号模板" ? "" : entry.description;
  entryForm.elements.tags.value = (entry.tags || []).join(", ");
  try {
    const values = await Promise.all([
      requestSecretValue(parts.account.name),
      requestSecretValue(parts.password.name),
      parts.twoFactor ? requestSecretValue(parts.twoFactor.name) : Promise.resolve(null),
    ]);
    entryForm.elements.account.value = values[0].value;
    entryForm.elements.account_password.value = values[1].value;
    entryForm.elements.account_2fa.value = values[2]?.value || "";
    values.forEach((value) => { if (value) value.value = ""; });
    entryDialog.showModal();
  } catch (error) {
    state.editingEntryId = null;
    toast("打开编辑失败", error.message, "error");
  }
}

entryForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearFormError(entryForm);
  if (!entryForm.reportValidity()) return;
  const button = entryForm.querySelector("button[type='submit']");
  setLoading(button, true);
  const entryId = state.editingEntryId || entryForm.elements.id.value.trim();
  const template = entryTemplate.value;
  let templateSecrets;
  try {
    if (!state.editingEntryId && state.snapshot?.entries.some((entry) => entry.id === entryId)) {
      throw new Error(`已有名为“${entryId}”的条目，请换个名称。`);
    }
    templateSecrets = collectAccountTemplateSecrets(entryId);
    await api("/api/entries", {
      method: "POST",
      body: JSON.stringify({
        id: entryId,
        description: entryForm.elements.description.value.trim() || (template === "account" ? "账号模板" : ""),
        category: entryForm.elements.category.value === "__other__" ? "" : entryForm.elements.category.value,
        tags: normalizeTags(entryForm.elements.tags.value),
      }),
    });
    for (const secret of templateSecrets) {
      await api("/api/secrets", {
        method: "POST",
        body: JSON.stringify({
          name: secret.name,
          value: secret.value,
          entry: entryId,
          tags: [],
          note: secret.note,
        }),
      });
    }
    closeDialog(entryDialog);
    await loadSnapshot();
    toast(state.editingEntryId ? "条目已更新" : "条目创建成功", state.editingEntryId ? "账号信息已保存。" : templateSecrets.length ? `账号模板已保存 ${templateSecrets.length} 个加密变量。` : "现在可以在详情里添加变量。");
    state.editingEntryId = null;
    window.setTimeout(() => openDetail(entryId), 220);
  } catch (error) {
    showFormError(entryForm, error.message);
  } finally {
    setLoading(button, false);
  }
});

document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => closeDialog(button.closest("dialog")));
});

[entryDialog, secretDialog].forEach((dialog) => {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) closeDialog(dialog);
  });
});

document.querySelectorAll("[data-open-entry]").forEach((button) => button.addEventListener("click", openEntryDialog));
document.querySelector("#newEntryButton").addEventListener("click", openEntryDialog);

document.querySelector("#entryPageSize").addEventListener("change", (event) => {
  state.entryPageSize = Number(event.currentTarget.value);
  state.entryPage = 1;
  renderPaginatedEntries(filteredEntries());
});
