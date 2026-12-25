"use strict";

function categories() {
  return state.snapshot?.categories || [
    { id: "__other__", name: "其他", color: "neutral", entry_count: state.snapshot?.entries?.length || 0, built_in: true },
  ];
}

function categoryIdForEntry(entry) {
  return categories().some((category) => category.id === entry.category) ? entry.category : "__other__";
}

function categoryForEntry(entry) {
  const categoryId = categoryIdForEntry(entry);
  return categories().find((category) => category.id === categoryId)
    || { id: "__other__", name: "其他", color: "neutral", built_in: true };
}

function renderCategoryStrip() {
  const container = document.querySelector("#categoryStrip");
  container.replaceChildren();
  const allCategory = {
    id: "__all__",
    name: "全部",
    color: "all",
    entry_count: state.snapshot?.entries?.length || 0,
  };
  [allCategory, ...categories()].forEach((category) => {
    const button = createElement("button", `category-pill category-pill--${category.color}`);
    button.type = "button";
    button.dataset.category = category.id;
    button.setAttribute("aria-pressed", String(state.activeCategory === category.id));
    button.append(
      createElement("i"),
      createElement("span", "", category.name),
      createElement("b", "", String(category.entry_count)),
    );
    if (state.activeCategory === category.id) button.classList.add("is-active");
    button.addEventListener("click", () => {
      state.activeCategory = category.id;
      state.entryPage = 1;
      renderCategoryStrip();
      renderPaginatedEntries(filteredEntries());
    });
    container.append(button);
  });
}

function populateCategoryOptions(select, selectedId = select.value || "__other__") {
  if (!select || !state.snapshot) return;
  select.replaceChildren();
  const other = categories().find((category) => category.id === "__other__");
  select.append(new Option(`${other?.name || "其他"}（默认）`, "__other__"));
  categories().filter((category) => !category.built_in).forEach((category) => {
    select.append(new Option(category.name, category.id));
  });
  select.value = categories().some((category) => category.id === selectedId) ? selectedId : "__other__";
}

function categoryIdFromName(name) {
  let base = name
    .normalize("NFKD")
    .toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 56);
  if (!base || !/^[a-z]/.test(base)) base = `category_${Date.now().toString(36)}`;
  const existing = new Set(categories().map((category) => category.id));
  let candidate = base;
  let suffix = 2;
  while (existing.has(candidate)) {
    candidate = `${base.slice(0, 70)}_${suffix}`;
    suffix += 1;
  }
  return candidate;
}

function renderCategoryManager() {
  const categoryList = document.querySelector("#categoryManagerList");
  categoryList.replaceChildren();
  categories().forEach((category) => {
    const item = createElement("div", "category-manager-item");
    const identity = createElement("div", "category-manager-item__identity");
    identity.append(
      createElement("i", `category-color category-color--${category.color}`),
      createElement("strong", "", category.name),
    );
    item.append(identity, createElement("span", "", `${category.entry_count} 个资源`));
    categoryList.append(item);
  });

  populateCategoryOptions(document.querySelector("#categoryAssignTarget"));
  renderCategoryEntryPicker();
}

function renderCategoryEntryPicker() {
  const container = document.querySelector("#categoryEntryList");
  container.replaceChildren();
  (state.snapshot?.entries || []).forEach((entry) => {
    const category = categoryForEntry(entry);
    const label = createElement("label", "category-entry-item");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.name = "entries";
    checkbox.value = entry.id;
    checkbox.addEventListener("change", updateCategorySelection);
    const copy = createElement("span", "category-entry-item__copy");
    copy.append(createElement("strong", "", entry.id), createElement("small", "", category.name));
    label.append(checkbox, createElement("i", `category-color category-color--${category.color}`), copy);
    container.append(label);
  });
  document.querySelector("#categorySelectAll").checked = false;
  updateCategorySelection();
}

function updateCategorySelection() {
  const checkboxes = [...document.querySelectorAll("#categoryEntryList input[type='checkbox']")];
  const selected = checkboxes.filter((checkbox) => checkbox.checked).length;
  document.querySelector("#categorySelectedCount").textContent = `已选 ${selected} 个`;
  const selectAll = document.querySelector("#categorySelectAll");
  selectAll.checked = Boolean(checkboxes.length) && selected === checkboxes.length;
  selectAll.indeterminate = selected > 0 && selected < checkboxes.length;
}

function openCategoryDialog() {
  categoryCreateForm.reset();
  categoryCreateForm.elements.color.value = "mint";
  document.querySelector("[data-category-create-error]").textContent = "";
  document.querySelector("[data-category-assign-error]").textContent = "";
  renderCategoryManager();
  categoryDialog.showModal();
  window.setTimeout(() => categoryCreateForm.elements.name.focus(), 50);
}

function closeCategoryDialog() {
  if (categoryDialog.open) categoryDialog.close();
}

categoryCreateForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const errorRegion = document.querySelector("[data-category-create-error]");
  errorRegion.textContent = "";
  if (!categoryCreateForm.reportValidity()) return;
  const button = categoryCreateForm.querySelector("button[type='submit']");
  const name = categoryCreateForm.elements.name.value.trim();
  const categoryId = categoryIdFromName(name);
  setLoading(button, true);
  try {
    await api("/api/categories", {
      method: "POST",
      body: JSON.stringify({ id: categoryId, name, color: categoryCreateForm.elements.color.value }),
    });
    categoryCreateForm.reset();
    await loadSnapshot();
    renderCategoryManager();
    document.querySelector("#categoryAssignTarget").value = categoryId;
    toast("分类已创建", `${name} 已加入分类栏。`);
  } catch (error) {
    errorRegion.textContent = error.message;
  } finally {
    setLoading(button, false);
  }
});

categoryAssignForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const errorRegion = document.querySelector("[data-category-assign-error]");
  errorRegion.textContent = "";
  const selected = [...document.querySelectorAll("#categoryEntryList input[type='checkbox']:checked")]
    .map((checkbox) => checkbox.value);
  if (!selected.length) {
    errorRegion.textContent = "请至少选择一个资源。";
    return;
  }
  const button = categoryAssignForm.querySelector("button[type='submit']");
  const categoryId = categoryAssignForm.elements.category.value;
  const categoryName = categories().find((category) => category.id === categoryId)?.name || "其他";
  setLoading(button, true);
  try {
    await api("/api/categories/assign", {
      method: "POST",
      body: JSON.stringify({ category: categoryId, entries: selected }),
    });
    await loadSnapshot();
    renderCategoryManager();
    toast("资源已移动", `${selected.length} 个资源已归入“${categoryName}”。`);
  } catch (error) {
    errorRegion.textContent = error.message;
  } finally {
    setLoading(button, false);
  }
});

document.querySelectorAll("[data-close-category]").forEach((button) => {
  button.addEventListener("click", closeCategoryDialog);
});

categoryDialog.addEventListener("click", (event) => {
  if (event.target === categoryDialog) closeCategoryDialog();
});

document.querySelector("#manageCategoriesButton").addEventListener("click", openCategoryDialog);

document.querySelector("#categorySelectAll").addEventListener("change", (event) => {
  document.querySelectorAll("#categoryEntryList input[type='checkbox']").forEach((checkbox) => {
    checkbox.checked = event.currentTarget.checked;
  });
  updateCategorySelection();
});
