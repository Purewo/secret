"use strict";

const state = {
  csrfToken: "",
  snapshot: null,
  section: "overview",
  personalTab: "account",
  query: "",
  activeEntryId: null,
  entryPage: 1,
  entryPageSize: 12,
  activeCategory: "__all__",
  apiKeys: [],
  services: [],
  serviceChecks: {},
  editingServiceId: null,
  editingService: null,
  skills: [],
  skillCategories: [],
  memoryBackups: [],
  backupSpaces: [],
  activeBackupSpace: "__all__",
  activeBackupPartition: "memory",
  backupSpaceSaveCount: 0,
  activeSkillCategory: "__all__",
  activeSkillId: null,
  uploadSkillId: null,
  uploadMemoryBackupId: null,
  backupUploadPartition: null,
  backupUploadFiles: {},
  backupUploadResults: {},
  backupUploadMetadata: null,
  backupUploadBusy: false,
  backupUploadOwnerLocked: false,
  activeMemoryBackupId: null,
  activePermissionKeyId: null,
  pendingApiKeyAction: null,
  accountPreviewTimer: null,
  accountEntryTimers: [],
  editingEntryId: null,
};

const labels = {
  overview: "总览",
  entries: "资源条目",
  secrets: "变量检索",
  skills: "Skill 仓库",
  memory: "Agent 备份",
  settings: "个人中心",
  services: "服务中心",
};

const loginView = document.querySelector("#loginView");
const appView = document.querySelector("#appView");
const loginForm = document.querySelector("#loginForm");
const loginError = document.querySelector("#loginError");
const entryDialog = document.querySelector("#entryDialog");
const secretDialog = document.querySelector("#secretDialog");
const detailDialog = document.querySelector("#detailDialog");
const categoryDialog = document.querySelector("#categoryDialog");
const apiKeyDialog = document.querySelector("#apiKeyDialog");
const serviceDialog = document.querySelector("#serviceDialog");
const serviceForm = document.querySelector("#serviceForm");
const apiKeyRevealDialog = document.querySelector("#apiKeyRevealDialog");
const apiKeyPermissionDialog = document.querySelector("#apiKeyPermissionDialog");
const apiKeyActionDialog = document.querySelector("#apiKeyActionDialog");
const skillCategoryDialog = document.querySelector("#skillCategoryDialog");
const skillUploadDialog = document.querySelector("#skillUploadDialog");
const skillDetailDialog = document.querySelector("#skillDetailDialog");
const memoryUploadDialog = document.querySelector("#memoryUploadDialog");
const memoryDetailDialog = document.querySelector("#memoryDetailDialog");
const backupSpaceEditorDialog = document.querySelector("#backupSpaceEditorDialog");
const skillCategoryForm = document.querySelector("#skillCategoryForm");
const skillUploadForm = document.querySelector("#skillUploadForm");
const memoryUploadForm = document.querySelector("#memoryUploadForm");
const entryForm = document.querySelector("#entryForm");
const secretForm = document.querySelector("#secretForm");
const categoryCreateForm = document.querySelector("#categoryCreateForm");
const categoryAssignForm = document.querySelector("#categoryAssignForm");
const apiKeyForm = document.querySelector("#apiKeyForm");
const apiKeyPermissionForm = document.querySelector("#apiKeyPermissionForm");
const passwordForm = document.querySelector("#passwordForm");
const secretEntrySelect = document.querySelector("#secretEntry");
const secretValue = document.querySelector("#secretValue");
const entryTemplate = document.querySelector("#entryTemplate");
const entryIdField = document.querySelector("#entryIdField");
const entryDescriptionField = document.querySelector("#entryDescriptionField");
const entryTemplateField = document.querySelector("#entryTemplateField");
const accountTemplateFields = document.querySelector("#accountTemplateFields");
const accountCustomFields = document.querySelector("#accountCustomFields");
const addAccountFieldButton = document.querySelector("#addAccountField");
const searchInput = document.querySelector("#searchInput");
const variableSearchInput = document.querySelector("#variableSearchInput");

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function normalizeTags(value) {
  return String(value || "")
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  if (state.csrfToken && options.method && options.method !== "GET") {
    headers.set("X-CSRF-Token", state.csrfToken);
  }
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && path !== "/api/login") showLogin();
    throw new Error(payload.error || `请求失败（${response.status}）`);
  }
  return payload;
}

function setLoading(button, loading) {
  if (!button) return;
  button.disabled = loading;
  if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
  if (loading) {
    button.textContent = "正在处理…";
  } else {
    button.innerHTML = button.dataset.originalHtml;
  }
}

function showLogin() {
  state.csrfToken = "";
  state.snapshot = null;
  state.apiKeys = [];
  state.skills = [];
  state.skillCategories = [];
  state.memoryBackups = [];
  state.backupSpaces = [];
  state.activeBackupSpace = "__all__";
  state.activeBackupPartition = "memory";
  resetPasswordForm();
  loginForm.elements.password.value = "";
  loginError.textContent = "";
  document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close());
  document.querySelector("#detailVariableList").replaceChildren();
  document.querySelector("#apiKeyList").replaceChildren();
  document.querySelector("#memoryBackupList").replaceChildren();
  document.querySelector("#backupSpaceEditorBody").replaceChildren();
  document.querySelector("#secretList").replaceChildren();
  appView.hidden = true;
  loginView.hidden = false;
  document.body.classList.remove("is-app");
  window.setTimeout(() => document.querySelector("#username")?.focus(), 40);
}

function showApp(session) {
  state.csrfToken = session.csrf_token;
  loginView.hidden = true;
  appView.hidden = false;
  document.body.classList.add("is-app");
}

function setToday() {
  const today = new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "long",
  }).format(new Date());
  document.querySelector("#todayLabel").textContent = today;
}

async function loadSnapshot() {
  const [snapshot, apiKeyPayload, skillPayload, skillCategories, memoryPayload, servicePayload] = await Promise.all([
    api("/api/snapshot"),
    api("/api/api-keys"),
    api("/api/skills"),
    api("/api/skills/categories"),
    api("/api/agent-backups"),
    api("/api/services"),
  ]);
  state.snapshot = snapshot;
  state.services = servicePayload.services || [];
  renderServices();
  state.apiKeys = apiKeyPayload.api_keys || [];
  state.skills = skillPayload.skills || [];
  state.skillCategories = skillCategories.categories || [];
  state.memoryBackups = memoryPayload.backups || [];
  state.backupSpaces = memoryPayload.spaces || [];
  renderSnapshot();
  if (!snapshot.status.ready) {
    toast("保险柜需要检查", "本地密钥或密文库状态异常。", "error");
  }
}

function renderSnapshot() {
  if (!state.snapshot) return;
  clearAccountEntryTimers();
  const { metrics } = state.snapshot;
  document.querySelector("#entryMetric").textContent = metrics.entries;
  document.querySelector("#secretMetric").textContent = metrics.secrets;
  document.querySelector("#unassignedMetric").textContent = metrics.unassigned;
  document.querySelector("#navEntryCount").textContent = metrics.entries;
  document.querySelector("#navSecretCount").textContent = metrics.unassigned;
  document.querySelector("#navApiKeyCount").textContent = state.apiKeys.length;
  document.querySelector("#navSkillCount").textContent = state.skills.length;
  document.querySelector("#navMemoryCount").textContent = agentBackupSpaces().length;
  document.querySelector("#lookupTotal").textContent = metrics.secrets;
  populateCategoryOptions(document.querySelector("#entryCategory"));
  populateCategoryOptions(document.querySelector("#detailCategorySelect"));
  populateCategoryOptions(document.querySelector("#categoryAssignTarget"));
  renderCategoryStrip();
  const entries = filteredEntries();
  const recentEntries = [...filteredEntries(false)].sort((left, right) => {
    const leftTime = Date.parse(left.updated_at || "") || 0;
    const rightTime = Date.parse(right.updated_at || "") || 0;
    return rightTime - leftTime || left.id.localeCompare(right.id);
  });
  renderEntries(document.querySelector("#recentEntries"), recentEntries.slice(0, 3), true);
  renderPaginatedEntries(entries);
  renderSecrets();
  renderApiKeys();
  renderSkills();
  renderMemoryBackups();
  populateEntrySelect();
}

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
      const card = createElement("article", "entry-card entry-card--account");
      const title = createElement("h3");
      const account = createElement("button", "entry-card__email", "正在读取账号…");
      account.type = "button";
      account.title = "点击复制账号";
      title.append(account);
      card.append(title);
      if (entry.description && entry.description !== "账号模板") card.append(createElement("p", "", entry.description));
      container.append(card);
      hydrateAccountEntryCard(card, template, account);
      const details = createElement("button", "entry-card__details", "查看详情 →");
      details.type = "button";
      details.addEventListener("click", () => openDetail(entry.id));
      card.append(details);
      return;
    }
    const card = createElement("button", "entry-card");
    card.type = "button";
    const top = createElement("div", "entry-card__top");
    const icon = createElement("span", "entry-card__icon", entry.id.slice(0, 2));
    const count = createElement("span", "entry-card__count", `${entry.secret_count} 个变量`);
    top.append(icon, count);

    const title = createElement("h3", "", entry.id);
    title.title = entry.id;
    const description = createElement("p", "", entry.description);
    const category = categoryForEntry(entry);
    const categoryLabel = createElement("span", `entry-card__category entry-card__category--${category.color}`);
    categoryLabel.append(createElement("i"), document.createTextNode(category.name));
    const tags = createElement("div", "tag-row");
    appendTags(tags, entry.tags);
    const openHint = createElement("span", "entry-card__open", "查看详情  →");
    card.append(top, title, description, categoryLabel, tags);
    card.append(openHint);
    card.addEventListener("click", () => openDetail(entry.id));
    container.append(card);
  });
}

function clearAccountEntryTimers() {
  state.accountEntryTimers.forEach((timer) => window.clearInterval(timer));
  state.accountEntryTimers = [];
}

function addCopyBehavior(element, valueGetter) {
  element.setAttribute("role", "button");
  element.tabIndex = 0;
  const copy = async (event) => {
    event.preventDefault();
    event.stopPropagation();
    try {
      const value = await valueGetter();
      if (!value) return;
      await navigator.clipboard.writeText(value);
      toast("已复制", "内容已复制到剪贴板。");
    } catch (error) {
      toast("复制失败", error.message, "error");
    }
  };
  element.addEventListener("click", copy);
  element.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") copy(event);
  });
}

function hydrateAccountEntryCard(card, parts, accountValue) {
  const meta = createElement("div", "entry-card__account-meta");
  addCopyBehavior(accountValue, async () => {
    const result = await requestSecretValue(parts.account.name);
    return result.value;
  });

  const passwordRow = createElement("button", "entry-card__account-row");
  passwordRow.type = "button";
  passwordRow.setAttribute("aria-label", "复制密码");
  passwordRow.append(createElement("span", "entry-card__account-label", "密码"));
  const passwordValue = createElement("span", "entry-card__password-value", "••••••••••••");
  const passwordCopy = createElement("span", "entry-card__copy-hint", "复制");
  passwordRow.append(passwordValue, passwordCopy);
  addCopyBehavior(passwordRow, async () => {
    const result = await requestSecretValue(parts.password.name);
    return result.value;
  });

  const totpRow = createElement("button", "entry-card__account-row entry-card__totp-row");
  totpRow.type = "button";
  totpRow.setAttribute("aria-label", "复制双重验证码");
  totpRow.append(createElement("span", "entry-card__account-label", "2FA"));
  const totpValue = createElement("strong", "entry-card__totp-value", "------");
  const totpExpiry = createElement("small", "entry-card__totp-expiry", "读取中");
  totpRow.append(totpValue, totpExpiry);
  let secret = "";
  let timer = null;
  const refreshTotp = async () => {
    if (!card.isConnected) {
      secret = "";
      window.clearInterval(timer);
      state.accountEntryTimers = state.accountEntryTimers.filter((item) => item !== timer);
      return;
    }
    try {
      if (!secret) secret = (await requestSecretValue(parts.twoFactor.name)).value;
      const result = await generateTotp(secret);
      if (!card.isConnected) return;
      totpValue.textContent = result.code;
      totpExpiry.textContent = `${result.remaining} 秒后过期`;
    } catch (error) {
      totpValue.textContent = "不可用";
      totpExpiry.textContent = "检查密钥";
    }
  };
  if (parts.twoFactor) {
    addCopyBehavior(totpRow, async () => {
      if (!secret) secret = (await requestSecretValue(parts.twoFactor.name)).value;
      return generateTotp(secret).then((result) => result.code);
    });
    refreshTotp();
    timer = window.setInterval(refreshTotp, 1000);
    state.accountEntryTimers.push(timer);
  } else {
    totpRow.disabled = true;
    totpValue.textContent = "未设置";
    totpExpiry.textContent = "";
  }
  meta.append(passwordRow, totpRow);
  card.append(meta);
  requestSecretValue(parts.account.name).then((result) => {
    if (accountValue.isConnected) accountValue.textContent = result.value;
  }).catch(() => { accountValue.textContent = "读取失败"; });
}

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
  container.append(pageButton("←", state.entryPage - 1, state.entryPage === 1, "上一页", "page-arrow"));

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

  container.append(pageButton("→", state.entryPage + 1, state.entryPage === totalPages, "下一页", "page-arrow"));
}

function pageSequence(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);
  const selected = new Set([1, total, current - 1, current, current + 1]);
  const pages = [...selected].filter((page) => page >= 1 && page <= total).sort((a, b) => a - b);
  const sequence = [];
  pages.forEach((page, index) => {
    if (index && page - pages[index - 1] > 1) sequence.push("…");
    sequence.push(page);
  });
  return sequence;
}

function pageButton(text, page, disabled, label, className) {
  const button = createElement("button", className, text);
  button.type = "button";
  button.disabled = disabled;
  button.setAttribute("aria-label", label);
  button.addEventListener("click", () => {
    state.entryPage = page;
    renderPaginatedEntries(filteredEntries());
    document.querySelector("#entriesSection").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  return button;
}

function appendTags(container, tags) {
  const visible = (tags || []).slice(0, 4);
  if (!visible.length) {
    container.append(createElement("span", "tag tag--empty", "无标签"));
    return;
  }
  visible.forEach((tag) => container.append(createElement("span", "tag", tag)));
}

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

function renderApiKeys() {
  const container = document.querySelector("#apiKeyList");
  if (!container) return;
  container.replaceChildren();
  if (!state.apiKeys.length) {
    container.append(emptyState("还没有 API Key", "给受信任的 Agent 创建一把可撤销的访问钥匙。", false, true));
    return;
  }
  state.apiKeys.forEach((record) => {
    const row = createElement("article", "api-key-row");
    const identity = createElement("div", "api-key-identity");
    identity.append(createElement("span", "api-key-identity__icon", "⌁"));
    const identityText = createElement("div");
    identityText.append(createElement("strong", "", record.name), createElement("small", "", record.note || "没有公开备注"));
    identityText.append(createElement("small", "api-key-permission-summary", permissionLabel(record.permissions)));
    identity.append(identityText);

    const token = createElement("div", "api-key-token");
    const tokenValue = createElement("code", "", `${record.prefix}••••••••••••`);
    tokenValue.dataset.keyId = record.id;
    token.append(tokenValue);

    const status = createElement("span", `api-key-status ${record.status === "revoked" ? "api-key-status--revoked" : ""}`.trim(), record.status === "revoked" ? "已撤销" : "已启用");
    const actions = createElement("div", "api-key-actions");
    const reveal = createElement("button", "api-key-action", "显示");
    reveal.type = "button";
    reveal.title = "显示 API Key";
    reveal.setAttribute("aria-label", `显示 ${record.name} 的 API Key`);
    reveal.disabled = record.status === "revoked";
    reveal.addEventListener("click", () => revealApiKey(record, tokenValue, reveal));
    const permission = createElement("button", "api-key-action", "权限");
    permission.type = "button";
    permission.disabled = record.status === "revoked";
    permission.addEventListener("click", () => openApiKeyPermissionDialog(record));
    const statusAction = createElement("button", `api-key-action ${record.status === "revoked" ? "api-key-action--restore" : "api-key-action--revoke"}`, record.status === "revoked" ? "启用" : "撤销");
    statusAction.type = "button";
    statusAction.addEventListener("click", () => toggleApiKeyStatus(record, statusAction));
    const remove = createElement("button", "api-key-action api-key-action--delete", "删除");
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
    servicesContainer.replaceChildren(createElement("p", "permission-lead", "尚未挂载任何 MCP 服务，请先在“服务中心”挂载后再授权。"));
  } else {
    servicesContainer.replaceChildren(...state.services.map((service) => {
      const reconnectRequired = service.status === "reconnect_required";
      const label = createElement("label", `permission-delete${reconnectRequired ? " permission-delete--disabled" : ""}`);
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
  const block = createElement("div", "permission-inactive-services");
  block.append(
    createElement("p", "permission-inactive-services__title", "已停用的旧服务授权（不能调用）"),
    createElement("p", "permission-lead", "服务地址变更或升级后旧授权会自动停用，不会预先勾选。如需恢复，请先确保服务已重新连接，再在上方重新勾选；普通保存会保留停用记录，勾选下方选项可清除记录。"),
  );
  inactiveIds.forEach((id) => {
    const existing = state.services.find((service) => service.id === id);
    const label = createElement("label", "permission-delete permission-delete--inactive");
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

function formatSize(bytes) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDateTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).format(date);
}

function memoryDownloadUrl(backupId, version) {
  return `/api/agent-backups/${encodeURIComponent(backupId)}/versions/${encodeURIComponent(version)}/download`;
}

const backupPartitions = {
  memory: { name: "记忆", icon: "▤", description: "长期记忆、会话与偏好" },
  skills: { name: "Skill", icon: "◈", description: "此 Agent 私有的技能压缩包" },
  other: { name: "其他", icon: "⌂", description: "工作空间、配置与其他文件" },
};

function backupOwnerName(ownerKeyId) {
  return state.backupSpaces.find((space) => space.owner_key_id === ownerKeyId)?.name || ownerKeyId || "待绑定的旧备份";
}

function agentBackupSpaces() {
  const spaces = new Map(state.backupSpaces.map((space) => [space.owner_key_id, { ...space, backups: [] }]));
  state.memoryBackups.forEach((backup) => {
    const owner = backup.owner_key_id || "__unbound__";
    if (!spaces.has(owner)) spaces.set(owner, { owner_key_id: owner, name: owner === "__unbound__" ? "待绑定的旧备份" : "未命名 Agent", status: owner === "__unbound__" ? "unbound" : "unknown", backups: [] });
    spaces.get(owner).backups.push(backup);
  });
  return [...spaces.values()].map((space) => ({
    ...space,
    partitions: Object.fromEntries(Object.keys(backupPartitions).map((partition) => [partition, space.backups.filter((backup) => backup.partition === partition).length])),
    bytes: space.backups.reduce((sum, backup) => sum + (backup.latest?.size_bytes || 0), 0),
    updated_at: space.backups.map((backup) => backup.updated_at).filter(Boolean).sort().at(-1) || null,
  }));
}

function renderMemoryBackups() {
  const list = document.querySelector("#memoryBackupList");
  if (!list) return;
  list.replaceChildren();
  const spaces = agentBackupSpaces();
  const query = (state.query || "").trim().toLocaleLowerCase();
  const visible = spaces.filter((space) => !query || [space.name, ...space.backups.flatMap((backup) => [backup.name, backup.description])].join(" ").toLocaleLowerCase().includes(query));
  document.querySelector("#backupAgentSummary").textContent = `${spaces.filter((space) => space.status !== "unbound").length} 位 Agent · ${state.memoryBackups.length} 个压缩包备份`;
  if (!visible.length) {
    const empty = createElement("div", "memory-empty glass");
    empty.append(
      createElement("span", "memory-empty__icon", "✦"),
      createElement("strong", "", query ? "没有匹配的 Agent" : "还没有 Agent 备份空间"),
      createElement("p", "", query ? "试试 Agent 名称、备份名称或备注。" : "为 Agent 创建一个 Key，即可拥有独立的备份卡片。"),
    );
    const button = createElement("button", "secondary-button", "＋ 上传备份");
    button.type = "button";
    button.addEventListener("click", () => openMemoryUpload());
    empty.append(button);
    list.append(empty);
    return;
  }

  visible.forEach((space) => {
    const card = createElement("button", "entry-card backup-agent-card");
    card.type = "button";
    card.setAttribute("aria-label", `编辑 ${space.name} 的 Agent 备份`);
    const top = createElement("div", "entry-card__top");
    top.append(createElement("span", "entry-card__icon", space.name.slice(0, 2)), createElement("span", "entry-card__count", space.status === "revoked" ? "Key 已停用" : space.status === "unbound" ? "待绑定" : "专属备份"));
    const title = createElement("h3", "", space.name);
    title.title = space.name;
    const description = createElement("p", "", space.backups.length ? `${space.backups.length} 个压缩包 · ${formatSize(space.bytes)}` : "尚未上传，点击为此 Agent 添加备份。");
    const partitions = createElement("div", "backup-agent-card__partitions");
    Object.entries(backupPartitions).forEach(([partition, info]) => {
      const item = createElement("span");
      item.append(createElement("small", "", `${info.icon} ${info.name}`), createElement("strong", "", String(space.partitions[partition])));
      partitions.append(item);
    });
    const foot = createElement("div", "backup-agent-card__foot");
    foot.append(createElement("small", "", space.updated_at ? `更新 ${formatDateTime(space.updated_at)}` : "记忆 · Skill · 工作空间"), createElement("span", "", "编辑备份 →"));
    card.append(top, title, description, partitions, foot);
    card.addEventListener("click", () => openBackupSpaceEditor(space.owner_key_id));
    list.append(card);
  });
}

function updateBackupSpaceControls() {
  const busy = state.backupSpaceSaveCount > 0;
  const active = backupSpaceEditorDialog.dataset.allowUpload === "true";
  backupSpaceEditorDialog.querySelectorAll("input, textarea, button").forEach((control) => {
    control.disabled = busy || (control.hasAttribute("data-requires-active-key") && !active)
      || (control.hasAttribute("data-backup-save") && control.dataset.dirty !== "true");
  });
}

function closeBackupSpaceEditor() {
  if (state.backupSpaceSaveCount) return;
  backupSpaceEditorDialog.close();
}

function uploadToBackupSpace(ownerKeyId, partition = null) {
  if (state.backupSpaceSaveCount) return;
  closeBackupSpaceEditor();
  openMemoryUpload(null, { ownerKeyId, lockOwner: true, focusPartition: partition });
}

function backupArchiveEditor(backup, space) {
  const form = createElement("form", "backup-archive-editor");
  if (!backup.owner_key_id) {
    form.append(createElement("strong", "", backup.name), createElement("p", "", "此旧备份仅管理员可见，先绑定所属 Key 后即可继续管理。"));
  } else {
    for (const [field, labelText] of [["name", "备份名称"], ["description", "备注"]]) {
      const label = createElement("label", "field");
      const input = createElement(field === "name" ? "input" : "textarea");
      input.name = field;
      input.value = backup[field] || "";
      input.maxLength = field === "name" ? 120 : 500;
      input.required = field === "name";
      if (field === "description") input.rows = 1;
      label.append(createElement("span", "", labelText), input);
      form.append(label);
    }
  }
  const latest = backup.latest || {};
  const info = createElement("small", "backup-archive-editor__info", `v${backup.latest_version || "—"} · ${latest.archive_format || "archive"} · ${formatSize(latest.size_bytes || 0)}`);
  const actions = createElement("div", "backup-archive-editor__actions");
  const versions = createElement("button", "ghost-button", backup.owner_key_id ? "版本与下载" : "查看并绑定");
  versions.type = "button";
  versions.addEventListener("click", () => { if (!state.backupSpaceSaveCount) { closeBackupSpaceEditor(); openMemoryDetail(backup.id); } });
  actions.append(versions);
  if (backup.owner_key_id) {
    const append = createElement("button", "ghost-button", "追加版本");
    append.type = "button";
    append.setAttribute("data-requires-active-key", "");
    append.addEventListener("click", () => { if (!state.backupSpaceSaveCount && space.status === "active") { closeBackupSpaceEditor(); openMemoryUpload(backup); } });
    const save = createElement("button", "secondary-button", "保存修改");
    save.type = "submit";
    save.setAttribute("data-backup-save", "");
    save.dataset.dirty = "false";
    save.disabled = true;
    const status = createElement("p", "backup-archive-editor__status");
    status.setAttribute("role", "status");
    form.addEventListener("input", () => {
      save.dataset.dirty = String(form.elements.name.value.trim() !== backup.name || form.elements.description.value.trim() !== (backup.description || ""));
      status.textContent = "";
      updateBackupSpaceControls();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (state.backupSpaceSaveCount || !form.reportValidity() || save.dataset.dirty !== "true") return;
      const name = form.elements.name.value.trim();
      if (!name) { status.textContent = "请填写备份名称。"; return; }
      state.backupSpaceSaveCount += 1;
      updateBackupSpaceControls();
      status.textContent = "正在保存…";
      try {
        const { backup: saved } = await api(`/api/agent-backups/${encodeURIComponent(backup.id)}/metadata`, {
          method: "POST", body: JSON.stringify({ name, description: form.elements.description.value.trim() }),
        });
        backup.name = saved.name;
        backup.description = saved.description;
        form.elements.name.value = saved.name;
        form.elements.description.value = saved.description;
        save.dataset.dirty = "false";
        status.textContent = "修改已保存";
        try { await loadSnapshot(); }
        catch { status.textContent = "修改已保存，列表暂未刷新，请稍后刷新。"; }
      } catch (error) { status.textContent = error.message; }
      finally { state.backupSpaceSaveCount -= 1; updateBackupSpaceControls(); }
    });
    actions.append(append, save);
    form.append(status);
  }
  const foot = createElement("div", "backup-archive-editor__foot");
  foot.append(info, actions);
  form.append(foot);
  return form;
}

function openBackupSpaceEditor(ownerKeyId) {
  if (state.backupSpaceSaveCount) return;
  const space = agentBackupSpaces().find((item) => item.owner_key_id === ownerKeyId);
  if (!space) return;
  state.activeBackupSpace = ownerKeyId;
  backupSpaceEditorDialog.dataset.allowUpload = String(space.status === "active");
  document.querySelector("#backupSpaceEditorTitle").textContent = space.name;
  document.querySelector("#backupSpaceEditorSummary").textContent = space.status === "unbound"
    ? "旧备份尚未绑定 Key，仅管理员可见。请通过“查看并绑定”指定归属。"
    : `${space.backups.length} 个压缩包备份 · 仅所属 Key 可访问${space.status === "revoked" ? " · Key 已停用，原文件继续保留" : ""}`;
  const body = document.querySelector("#backupSpaceEditorBody");
  body.replaceChildren();
  Object.entries(backupPartitions).forEach(([partition, details]) => {
    const section = createElement("section", "backup-space-partition");
    const header = createElement("div", "backup-space-partition__head");
    const title = createElement("h3", "", `${details.icon} ${details.name}`);
    header.append(title, createElement("span", "", `${space.partitions[partition]} 个备份`));
    section.append(header);
    const archives = space.backups.filter((backup) => backup.partition === partition);
    archives.forEach((backup) => section.append(backupArchiveEditor(backup, space)));
    if (!archives.length) section.append(createElement("p", "backup-space-partition__empty", `还没有${details.name}备份`));
    if (space.status === "active") {
      const add = createElement("button", "text-button", `＋ 添加${details.name}压缩包`);
      add.type = "button";
      add.addEventListener("click", () => uploadToBackupSpace(ownerKeyId, partition));
      section.append(add);
    }
    body.append(section);
  });
  const upload = document.querySelector("#backupSpaceUpload");
  upload.setAttribute("data-requires-active-key", "");
  updateBackupSpaceControls();
  backupSpaceEditorDialog.showModal();
}

function openMemoryUpload(backup = null, context = {}) {
  if (state.backupUploadBusy) return;
  if (backup && !backup.owner_key_id) {
    openMemoryDetail(backup.id);
    return;
  }
  const activeSpaces = state.backupSpaces.filter((space) => space.status === "active");
  if (context.ownerKeyId && !activeSpaces.some((space) => space.owner_key_id === context.ownerKeyId)) {
    toast("此 Key 无法上传", "所属 Key 已停用或不存在，请先在个人中心检查。", "error");
    return;
  }
  if (!activeSpaces.length) {
    toast("请先创建 API Key", "在个人中心创建一个 Key，再为此 Agent 上传备份。", "error");
    navigate("settings");
    return;
  }
  state.uploadMemoryBackupId = backup?.id || null;
  state.backupUploadPartition = backup?.partition || null;
  state.backupUploadFiles = {};
  state.backupUploadResults = {};
  state.backupUploadMetadata = null;
  state.backupUploadOwnerLocked = Boolean(context.lockOwner);
  memoryUploadForm.reset();
  clearFormError(memoryUploadForm);
  const ownerSelect = memoryUploadForm.elements.owner_key_id;
  ownerSelect.replaceChildren(new Option("选择此 Agent 专属的 Key", ""));
  activeSpaces.forEach((space) => ownerSelect.append(new Option(space.name, space.owner_key_id)));
  ownerSelect.value = backup?.owner_key_id || context.ownerKeyId || (state.activeBackupSpace === "__all__" ? "" : state.activeBackupSpace);
  ownerSelect.disabled = Boolean(backup) || state.backupUploadOwnerLocked;
  memoryUploadForm.elements.name.required = !backup;
  memoryUploadForm.elements.name.maxLength = backup ? 120 : 110;
  document.querySelector("#memoryUploadTitle").textContent = backup ? "追加备份版本" : "上传 Agent 备份";
  document.querySelector("#memoryUploadKicker").textContent = backup ? "APPEND BACKUP VERSION" : "NEW AGENT BACKUP";
  if (backup) {
    memoryUploadForm.elements.name.value = backup.name || "";
    memoryUploadForm.elements.description.value = backup.description || "";
    memoryUploadForm.elements.version.value = "";
  } else {
    if (context.ownerKeyId) memoryUploadForm.elements.name.value = `${backupOwnerName(context.ownerKeyId)} 备份`;
    memoryUploadForm.elements.version.value = new Date().toISOString().slice(0, 10).replaceAll("-", ".");
  }
  updateMemoryFileZone();
  memoryUploadDialog.showModal();
  window.setTimeout(() => (memoryUploadForm.elements[`package_${context.focusPartition}`] || memoryUploadForm.elements.version).focus(), 50);
}

function closeMemoryUpload() {
  if (state.backupUploadBusy) return;
  state.uploadMemoryBackupId = null;
  state.backupUploadPartition = null;
  state.backupUploadFiles = {};
  state.backupUploadResults = {};
  state.backupUploadMetadata = null;
  state.backupUploadOwnerLocked = false;
  memoryUploadForm.reset();
  updateMemoryFileZone();
  if (memoryUploadDialog.open) memoryUploadDialog.close();
}

function updateMemoryFileZone() {
  const selected = Object.keys(state.backupUploadFiles);
  const completed = selected.filter((partition) => state.backupUploadResults[partition]?.status === "success");
  const failed = selected.filter((partition) => state.backupUploadResults[partition]?.status === "failed");
  const invalid = Object.values(state.backupUploadResults).some((result) => result.status === "invalid");
  const locked = state.backupUploadBusy || Boolean(state.backupUploadMetadata);
  for (const name of ["name", "version", "description"]) memoryUploadForm.elements[name].disabled = locked;
  memoryUploadForm.elements.owner_key_id.disabled = locked || Boolean(state.uploadMemoryBackupId) || state.backupUploadOwnerLocked;
  document.querySelectorAll("[data-backup-upload-partition]").forEach((card) => {
    const partition = card.dataset.backupUploadPartition;
    const file = state.backupUploadFiles[partition];
    const result = state.backupUploadResults[partition];
    const inactive = Boolean(state.backupUploadPartition && state.backupUploadPartition !== partition);
    const disabled = inactive || state.backupUploadBusy || result?.status === "success";
    const input = card.querySelector("input[type='file']");
    input.disabled = disabled;
    card.classList.toggle("is-inactive", inactive);
    card.classList.toggle("is-selected", Boolean(file));
    card.classList.toggle("is-uploaded", result?.status === "success");
    card.classList.toggle("has-error", ["invalid", "failed"].includes(result?.status));
    card.querySelector("[data-backup-dropzone]").setAttribute("aria-disabled", String(disabled));
    const remove = card.querySelector("[data-backup-file-remove]");
    remove.hidden = result?.status === "success" || (!file && result?.status !== "invalid");
    remove.disabled = disabled;
    card.querySelector("[data-backup-file-name]").textContent = file?.name || "拖放压缩包至此";
    card.querySelector("[data-backup-file-name]").title = file?.name || "";
    card.querySelector("[data-backup-file-size]").textContent = file ? formatSize(file.size) : "ZIP / TAR / 7z / RAR";
    card.querySelector("[data-backup-file-action]").textContent = inactive ? "本次不修改"
      : result?.status === "success" ? "已保存"
      : state.backupUploadBusy ? (file ? "上传中…" : "稍后添加")
      : file ? "更换文件" : "或点击选择";
    card.querySelector("[data-backup-file-status]").textContent = inactive ? "追加版本仅更新原分区"
      : result?.status === "success" ? "✓ 上传成功"
      : result?.status === "uploading" ? "正在上传…"
      : result?.error || (file ? "已就绪 · 等待上传" : "未选择 · 可选");
  });
  document.querySelector("#backupUploadHint").textContent = state.backupUploadPartition
    ? `当前备份属于“${backupPartitions[state.backupUploadPartition].name}”，追加版本仅更新此分区，所属 Key 保持不变。`
    : "可同时上传三个分区，也可只选其中几个。名称会按分区区分，版本号与备注共用。";
  document.querySelector("#backupUploadSummary").textContent = state.backupUploadBusy
    ? `已完成 ${completed.length} / ${selected.length} 项，请等待上传结束。`
    : invalid ? "有文件不符合要求，请更换或移除后再提交。"
    : completed.length && completed.length === selected.length ? `${completed.length} 个分区已上传，压缩包与历史版本已保存。`
    : failed.length ? `${completed.length} 项成功，${failed.length} 项失败。重试只上传未成功的分区。`
    : selected.length ? `已选择 ${selected.length} 个分区 · 共 ${formatSize(selected.reduce((sum, partition) => sum + state.backupUploadFiles[partition].size, 0))}`
    : "至少选择一个分区，每个分区一个压缩包。";
  const button = memoryUploadForm.querySelector("button[type='submit']");
  button.disabled = state.backupUploadBusy;
  button.setAttribute("aria-busy", String(state.backupUploadBusy));
  document.querySelector("#backupUploadSubmitLabel").textContent = state.backupUploadBusy ? "正在上传…"
    : invalid ? "检查压缩包后上传"
    : completed.length && completed.length === selected.length ? "完成"
    : completed.length ? `重试未完成 ${selected.length - completed.length} 项`
    : selected.length ? `上传已选 ${selected.length} 个分区` : "上传已选分区";
  document.querySelectorAll("[data-close-memory-upload]").forEach((button) => { button.disabled = state.backupUploadBusy; });
  document.querySelector("#backupUploadCancel").textContent = completed.length ? "关闭" : "取消";
}

function selectBackupArchive(partition, files) {
  if (state.backupUploadBusy || state.backupUploadResults[partition]?.status === "success"
    || (state.backupUploadPartition && state.backupUploadPartition !== partition)) return;
  if (!files.length) return;
  const file = files[0];
  let error = "";
  if (files.length !== 1) error = "每个分区只接收一个压缩包，请分别拖入。";
  else if (file.size <= 0 || file.size > 100 * 1024 * 1024) error = "请选择 1 B 到 100 MB 的压缩包。";
  else if (!/\.(zip|tar|tar\.gz|tgz|tar\.bz2|tbz2|tar\.xz|txz|7z|rar)$/i.test(file.name)) error = "请使用 ZIP、TAR、7z 或 RAR 压缩包。";
  if (error) {
    delete state.backupUploadFiles[partition];
    state.backupUploadResults[partition] = { status: "invalid", error };
  } else {
    state.backupUploadFiles[partition] = file;
    delete state.backupUploadResults[partition];
  }
  clearFormError(memoryUploadForm);
  updateMemoryFileZone();
}

async function uploadMemoryBackup(event) {
  event.preventDefault();
  if (state.backupUploadBusy) return;
  clearFormError(memoryUploadForm);
  const selected = Object.keys(state.backupUploadFiles);
  const pending = selected.filter((partition) => state.backupUploadResults[partition]?.status !== "success");
  const invalid = Object.values(state.backupUploadResults).some((result) => result.status === "invalid");
  if (selected.length && !pending.length && !invalid) {
    closeMemoryUpload();
    return;
  }
  if (!memoryUploadForm.reportValidity()) return;
  if (invalid) {
    showFormError(memoryUploadForm, "请更换或移除不符合要求的压缩包。");
    return;
  }
  if (!pending.length) {
    showFormError(memoryUploadForm, "请至少向一个分区添加压缩包。");
    return;
  }
  const metadata = state.backupUploadMetadata || {
    name: memoryUploadForm.elements.name.value.trim(),
    description: memoryUploadForm.elements.description.value.trim(),
    version: memoryUploadForm.elements.version.value.trim(),
    owner_key_id: memoryUploadForm.elements.owner_key_id.value,
    backup_id: state.uploadMemoryBackupId,
  };
  if ((!metadata.name && !metadata.backup_id) || !metadata.version) {
    showFormError(memoryUploadForm, "请填写备份名称和版本号。");
    return;
  }
  state.backupUploadBusy = true;
  updateMemoryFileZone();
  try {
    const outcomes = await Promise.allSettled(pending.map(async (partition) => {
      const file = state.backupUploadFiles[partition];
      state.backupUploadResults[partition] = { status: "uploading" };
      updateMemoryFileZone();
      try {
        const query = new URLSearchParams({
          name: metadata.backup_id ? metadata.name : `${metadata.name} · ${backupPartitions[partition].name}`,
          description: metadata.description, version: metadata.version,
          filename: file.name, owner_key_id: metadata.owner_key_id, partition,
        });
        if (metadata.backup_id) query.set("backup_id", metadata.backup_id);
        const response = await fetch(`/api/agent-backups/upload?${query.toString()}`, {
          method: "POST", credentials: "same-origin",
          headers: { "Content-Type": "application/octet-stream", "X-CSRF-Token": state.csrfToken },
          body: file,
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || `上传失败（${response.status}）`);
        if (!payload.backup?.id) throw new Error("上传结果未确认，请先核对备份列表。");
        state.backupUploadMetadata = metadata;
        state.backupUploadResults[partition] = { status: "success", backup: payload.backup };
        return payload.backup;
      } catch (error) {
        state.backupUploadResults[partition] = { status: "failed", error: error.message || "上传失败，请重试。" };
        throw error;
      } finally { updateMemoryFileZone(); }
    }));
    const uploaded = outcomes.filter((result) => result.status === "fulfilled").map((result) => result.value);
    if (uploaded.length) {
      state.activeBackupSpace = metadata.owner_key_id;
      state.activeBackupPartition = uploaded[0].partition;
      try { await loadSnapshot(); }
      catch { showFormError(memoryUploadForm, "压缩包已上传，但列表刷新失败。请稍后刷新，已成功的分区无需重传。"); }
    }
    if (outcomes.some((result) => result.status === "rejected")) {
      showFormError(memoryUploadForm, "部分分区未上传成功，请查看各区域的结果。重试不会重复上传已成功的分区。");
    }
  } catch (error) {
    showFormError(memoryUploadForm, error.message);
  } finally {
    state.backupUploadBusy = false;
    updateMemoryFileZone();
  }
}

async function openMemoryDetail(id) {
  try {
    const { backup } = await api(`/api/agent-backups/${encodeURIComponent(id)}`);
    state.activeMemoryBackupId = id;
    document.querySelector("#memoryDetailName").textContent = backup.name;
    const body = document.querySelector("#memoryDetailBody");
    body.replaceChildren();
    body.append(createElement("p", "memory-detail-copy", backup.description || "无备注"));
    const summary = createElement("div", "memory-detail-summary");
    summary.append(
      createElement("span", "", `所属空间 ${backupOwnerName(backup.owner_key_id)}`),
      createElement("span", "", `分区 ${backupPartitions[backup.partition].name}`),
      createElement("span", "", `创建 ${formatDateTime(backup.created_at)}`),
      createElement("span", "", `最新版本 ${backup.latest_version || "—"}`),
      createElement("span", "", `${backup.versions.length} 个版本`),
    );
    body.append(summary);
    document.querySelector("#memoryAppendButton").hidden = !backup.owner_key_id;
    if (!backup.owner_key_id) {
      const form = createElement("form", "backup-bind-form");
      const label = createElement("label", "field");
      label.append(createElement("span", "", "为旧备份绑定所属 Key（绑定后不能更换）"));
      const select = createElement("select");
      select.id = "backupBindOwner";
      select.required = true;
      select.append(new Option("选择所属 Key", ""));
      state.backupSpaces.filter((space) => space.status === "active").forEach((space) => select.append(new Option(space.name, space.owner_key_id)));
      label.append(select);
      const button = createElement("button", "secondary-button", "绑定空间");
      button.type = "submit";
      form.append(label, button);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        setLoading(button, true);
        try {
          await api(`/api/agent-backups/${encodeURIComponent(id)}/bind`, { method: "POST", body: JSON.stringify({ owner_key_id: select.value }) });
          await loadSnapshot();
          await openMemoryDetail(id);
          toast("归属已绑定", "仅此 Key 可以通过 Agent API 访问该备份。");
        } catch (error) {
          toast("绑定失败", error.message, "error");
        } finally { setLoading(button, false); }
      });
      body.append(form);
    }
    const versions = createElement("div", "memory-version-list");
    backup.versions.forEach((version) => {
      const row = createElement("div", "memory-version-row");
      const info = createElement("div");
      info.append(createElement("strong", "", `v${version.version}`), createElement("small", "", `${version.archive_format} · ${formatSize(version.size_bytes)} · 上传 ${formatDateTime(version.uploaded_at)} · 下载 ${version.download_count} 次`));
      const hash = createElement("code", "memory-version-hash", `SHA-256 ${version.sha256}`);
      hash.title = version.sha256;
      info.append(hash);
      const download = createElement("a", "memory-download", "下载");
      download.href = memoryDownloadUrl(backup.id, version.version);
      download.download = version.original_filename;
      row.append(info, download);
      versions.append(row);
    });
    body.append(versions);
    memoryDetailDialog.showModal();
  } catch (error) {
    toast("获取 Agent 备份失败", error.message, "error");
  }
}

function closeMemoryDetail() {
  state.activeMemoryBackupId = null;
  if (memoryDetailDialog.open) memoryDetailDialog.close();
}

async function deleteMemoryBackup() {
  if (!state.activeMemoryBackupId) return;
  const backup = state.memoryBackups.find((item) => item.id === state.activeMemoryBackupId);
  if (!backup || !window.confirm(`确定删除“${backup.name}”及全部版本吗？`)) return;
  const button = document.querySelector("#memoryDeleteButton");
  setLoading(button, true);
  try {
    await api(`/api/agent-backups/${encodeURIComponent(state.activeMemoryBackupId)}`, { method: "DELETE" });
    closeMemoryDetail();
    await loadSnapshot();
    toast("Agent 备份已删除", "全部版本和压缩包文件已同步清理。");
  } catch (error) {
    toast("删除失败", error.message, "error");
  } finally {
    setLoading(button, false);
  }
}

function renderSkills() {
  const strip = document.querySelector("#skillCategoryStrip");
  const list = document.querySelector("#skillList");
  strip.replaceChildren();
  list.replaceChildren();
  const categories = [{ id: "__all__", name: "全部", skill_count: state.skills.length }, ...state.skillCategories];
  categories.forEach((category) => {
    const button = createElement("button", `category-pill ${state.activeSkillCategory === category.id ? "is-active" : ""}`);
    button.type = "button";
    button.append(createElement("span", "", category.name), createElement("b", "", String(category.skill_count)));
    button.setAttribute("aria-pressed", String(state.activeSkillCategory === category.id));
    button.addEventListener("click", () => { state.activeSkillCategory = category.id; renderSkills(); });
    strip.append(button);
  });
  const visible = state.skills.filter((skill) => state.activeSkillCategory === "__all__" || skill.category === state.activeSkillCategory);
  if (!visible.length) {
    const empty = createElement("div", "skill-empty glass");
    empty.append(createElement("span", "", "✦"), createElement("strong", "", "这个分类还没有 Skill"), createElement("p", "", "上传一个 ZIP 包，让你的能力开始流动。"));
    list.append(empty);
    return;
  }
  visible.forEach((skill) => {
    const card = createElement("button", "skill-card glass");
    card.type = "button";
    const top = createElement("div", "skill-card__top");
    top.append(createElement("span", "skill-card__glyph", "✦"), createElement("span", "skill-card__version", `v${skill.latest_version}`));
    const name = createElement("h2", "", skill.name);
    const description = createElement("p", "", skill.description);
    const foot = createElement("div", "skill-card__foot");
    const category = state.skillCategories.find((item) => item.id === skill.category)?.name || "其他";
    foot.append(createElement("span", "", category), createElement("span", "", formatSize(skill.size_bytes)));
    card.append(top, name, description, foot);
    card.addEventListener("click", () => openSkillDetail(skill.id));
    list.append(card);
  });
}

function populateSkillCategorySelect() {
  const select = document.querySelector("#skillUploadCategory");
  select.replaceChildren();
  state.skillCategories.forEach((category) => select.append(new Option(category.name, category.id)));
  select.value = state.activeSkillCategory === "__all__" ? "__other__" : state.activeSkillCategory;
}

function openSkillUpload(skill = null) {
  skillUploadForm.reset();
  clearFormError(skillUploadForm);
  updateSkillFileZone();
  state.uploadSkillId = skill?.id || null;
  populateSkillCategorySelect();
  if (skill) {
    skillUploadForm.elements.name.value = skill.name;
    skillUploadForm.elements.description.value = skill.description;
    skillUploadForm.elements.category.value = skill.category;
    skillUploadForm.elements.version.value = "";
    skillDetailDialog.close();
  }
  skillUploadDialog.showModal();
}

function updateSkillFileZone() {
  const file = skillUploadForm.elements.package.files[0];
  const zone = document.querySelector("#skillFileDropzone");
  zone.classList.toggle("is-selected", Boolean(file));
  document.querySelector("#skillFileTitle").textContent = file ? file.name : "把 Skill 包拖到这里";
  document.querySelector("#skillFileSubtitle").textContent = file ? `${formatSize(file.size)} · 已选择 ZIP 包` : "或点击选择 ZIP 文件";
  document.querySelector("#skillFileAction").innerHTML = file ? "更换文件 <span>↗</span>" : "选择文件 <span>↗</span>";
}

async function openSkillDetail(id) {
  try {
    const { skill } = await api(`/api/skills/${encodeURIComponent(id)}`);
    state.activeSkillId = id;
    document.querySelector("#skillDetailName").textContent = skill.name;
    const body = document.querySelector("#skillDetailBody");
    body.replaceChildren();
    body.append(createElement("p", "skill-detail-copy", skill.description));
    skill.versions.forEach((version) => {
      const row = createElement("div", "skill-version-row");
      const info = createElement("div");
      info.append(createElement("strong", "", `v${version.version}`), createElement("small", "", `上传 ${formatDate(version.uploaded_at)} · ${formatSize(version.size_bytes)} · 下载 ${version.download_count} 次`));
      info.append(createElement("small", "", version.requires_environment ? `需要额外环境${version.environment_note ? `：${version.environment_note}` : ""}` : "开箱即用"));
      const hash = createElement("small", "skill-version-hash", `SHA-256 ${version.sha256}`);
      hash.title = version.sha256;
      info.append(hash);
      const download = createElement("a", "skill-download", "下载 ZIP ↓");
      download.href = version.download_url;
      download.download = `${skill.name}-${version.version}.zip`;
      const actions = createElement("div", "skill-version-actions");
      const preview = createElement("button", "skill-preview-button");
      preview.type = "button";
      preview.title = `预览 v${version.version} 的 SKILL.md（只读）`;
      preview.setAttribute("aria-label", preview.title);
      preview.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"></path><circle cx="12" cy="12" r="2.5"></circle></svg>';
      preview.addEventListener("click", () => openSkillPreview(skill, version.version));
      actions.append(preview, download);
      row.append(info, actions);
      body.append(row);
    });
    skillDetailDialog.showModal();
  } catch (error) {
    toast("获取 Skill 详情失败", error.message, "error");
  }
}

let skillPreviewRequest = 0;
const skillPreviewDialog = document.querySelector("#skillPreviewDialog");

function escapeMarkdownHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderMarkdownInline(value) {
  const tokens = [];
  const token = (html) => {
    const marker = `\u0000${tokens.length}\u0000`;
    tokens.push(html);
    return marker;
  };
  let html = escapeMarkdownHtml(value);
  html = html.replace(/`([^`\n]+)`/g, (_, code) => token(`<code>${code}</code>`));
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    if (!/^(?:https?:\/\/|mailto:)/i.test(url)) return label;
    return token(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  });
  html = html.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  html = html.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
  html = html.replace(/_([^_\n]+)_/g, "<em>$1</em>");
  return html.replace(/\u0000(\d+)\u0000/g, (_, index) => tokens[Number(index)]);
}

function renderMarkdown(markdown) {
  const lines = String(markdown || "").replace(/\r\n?/g, "\n").split("\n");
  const output = [];
  let paragraph = [];
  let listType = null;
  let inCode = false;
  let codeLines = [];

  if (lines[0]?.trim() === "---") {
    const closing = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
    if (closing > 0) {
      const metadata = lines.slice(1, closing)
        .map((line) => line.match(/^\s*([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)\s*$/))
        .filter(Boolean);
      if (metadata.length) {
        output.push('<section class="skill-frontmatter" aria-label="Skill 元数据">');
        metadata.forEach(([, key, value]) => {
          const isDescription = key.toLowerCase() === "description";
          output.push(`<div class="skill-frontmatter__item${isDescription ? " skill-frontmatter__item--description" : ""}"><span>${escapeMarkdownHtml(key)}</span>${isDescription ? `<p>${renderMarkdownInline(value)}</p>` : `<strong>${renderMarkdownInline(value)}</strong>`}</div>`);
        });
        output.push("</section>");
        lines.splice(0, closing + 1);
      }
    }
  }

  const flushParagraph = () => {
    if (paragraph.length) {
      output.push(`<p>${paragraph.map(renderMarkdownInline).join("<br>")}</p>`);
      paragraph = [];
    }
  };
  const closeList = () => {
    if (listType) {
      output.push(`</${listType}>`);
      listType = null;
    }
  };
  const flushBlocks = () => {
    flushParagraph();
    closeList();
  };

  for (const line of lines) {
    const fence = line.match(/^\s*```(?:[^`]*)$/);
    if (fence) {
      if (inCode) {
        output.push(`<pre><code>${escapeMarkdownHtml(codeLines.join("\n"))}</code></pre>`);
        codeLines = [];
        inCode = false;
      } else {
        flushBlocks();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    if (!line.trim()) {
      flushBlocks();
      continue;
    }
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      flushBlocks();
      const level = heading[1].length;
      output.push(`<h${level}>${renderMarkdownInline(heading[2])}</h${level}>`);
      continue;
    }
    if (/^\s{0,3}(?:\*\s*){3,}$/.test(line) || /^\s{0,3}(?:-\s*){3,}$/.test(line)) {
      flushBlocks();
      output.push("<hr>");
      continue;
    }
    const unordered = line.match(/^\s*[-*+]\s+(.+)$/);
    const ordered = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (unordered || ordered) {
      flushParagraph();
      const nextType = ordered ? "ol" : "ul";
      if (listType !== nextType) {
        closeList();
        listType = nextType;
        output.push(`<${listType}>`);
      }
      output.push(`<li>${renderMarkdownInline((ordered || unordered)[1])}</li>`);
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      flushBlocks();
      output.push(`<blockquote>${renderMarkdownInline(quote[1])}</blockquote>`);
      continue;
    }
    closeList();
    paragraph.push(line);
  }
  if (inCode) output.push(`<pre><code>${escapeMarkdownHtml(codeLines.join("\n"))}</code></pre>`);
  flushBlocks();
  return output.join("");
}

skillPreviewDialog.addEventListener("close", () => {
  skillPreviewRequest += 1;
  document.querySelector("#skillPreviewContent").textContent = "";
});

async function openSkillPreview(skill, version) {
  const request = ++skillPreviewRequest;
  const content = document.querySelector("#skillPreviewContent");
  const status = document.querySelector("#skillPreviewStatus");
  document.querySelector("#skillPreviewInfo").textContent = `${skill.name} · v${version}`;
  content.textContent = "";
  status.textContent = "正在读取 SKILL.md…";
  skillPreviewDialog.showModal();
  try {
    const result = await api(`/api/skills/${encodeURIComponent(skill.id)}/versions/${encodeURIComponent(version)}/preview`);
    if (request !== skillPreviewRequest || !skillPreviewDialog.open) return;
    document.querySelector("#skillPreviewInfo").textContent = `${skill.name} · v${version} · ${result.path}`;
    content.innerHTML = renderMarkdown(result.content);
    status.textContent = "";
  } catch (error) {
    if (request === skillPreviewRequest && skillPreviewDialog.open) status.textContent = error.message;
  }
}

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
      copy = createElement("button", "api-key-action api-key-copy", "复制");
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
  document.querySelector("#apiKeyActionKicker").textContent = destructive ? "IRREVERSIBLE ACTION" : "CONFIRM ACTION";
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
  confirm.className = destructive ? "danger-button" : "primary-button api-key-confirm-button";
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

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return value;
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", year: "numeric" }).format(date);
}

function emptyState(title, copy, showButton, secret = false) {
  const card = createElement("div", "empty-card");
  const inner = createElement("div", "empty-card__inner");
  const icon = createElement("span", "empty-card__icon", secret ? "◆" : "✦");
  inner.append(icon, createElement("strong", "", title), createElement("p", "", copy));
  if (showButton) {
    const button = createElement("button", "secondary-button", secret ? "＋ 添加秘密" : "＋ 创建条目");
    button.type = "button";
    button.addEventListener("click", () => secret ? openSecretDialog() : openEntryDialog());
    inner.append(button);
  }
  card.append(inner);
  return card;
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

function serviceBase() {
  const local = ["localhost", "[::1]"].includes(location.hostname) || /^127(?:\.\d+){3}$/.test(location.hostname);
  return local ? "http://127.0.0.1:2006/mcp" : new URL("/mcp", location.origin).href;
}

function renderServices() {
  const container = document.querySelector("#mountedServices");
  if (!state.services.length) {
    const empty = createElement("article", "service-card service-card--empty");
    const actions = createElement("div", "service-actions");
    const mountButton = createElement("button", "secondary-button", "＋ 挂载 MCP 服务");
    mountButton.type = "button";
    mountButton.addEventListener("click", () => openServiceDialog());
    actions.append(mountButton);
    empty.append(
      createElement("h2", "", "尚未挂载 MCP 服务"),
      createElement("p", "", "挂载上游 Streamable HTTP MCP 服务后，可在此检测连接、查看动态发现的工具列表，并在 API 密钥权限中按需授权。"),
      actions,
    );
    container.replaceChildren(empty);
    return;
  }
  container.replaceChildren(...state.services.map((service) => {
    const reconnectRequired = service.status === "reconnect_required";
    const check = reconnectRequired ? {} : (state.serviceChecks[service.id] || {});
    const card = createElement("article", `service-card${reconnectRequired ? " service-card--reconnect" : ""}`);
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
    row("单服务入口", createElement("code", "", `${serviceBase()}/${service.id}`));
    row("总入口工具前缀", createElement("code", "", `${service.id}.`));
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
      const extraClass = text === "删除" ? "api-key-action--delete" : (text === "重新连接" ? "api-key-action--reconnect" : "");
      const button = createElement("button", `api-key-action ${extraClass}`.trim(), text);
      button.type = "button";
      button.disabled = text === "重新检测" && Boolean(check.pending);
      button.setAttribute("aria-label", `${text} ${service.name}`);
      button.addEventListener("click", action);
      actions.append(button);
    });
    card.append(createElement("h2", "", service.name), status, details, actions);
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

function navigate(section) {
  if (!labels[section]) return;
  if (section === "services") {
    document.querySelector("#centerEndpoint").textContent = serviceBase();
    state.services
      .filter((service) => service.status !== "reconnect_required" && !state.serviceChecks[service.id])
      .forEach((service) => checkService(service.id));
  }
  if (state.section === "settings" && section !== "settings") resetPasswordForm();
  if (state.section === "secrets" && section !== "secrets" && state.snapshot) renderSecrets();
  state.section = section;
  document.querySelectorAll(".page-section").forEach((element) => element.classList.remove("is-active"));
  document.querySelector(`#${section}Section`).classList.add("is-active");
  document.querySelectorAll(".nav-item").forEach((item) => {
    item.classList.toggle("is-active", item.dataset.section === section);
  });
  document.querySelector("#currentSection").textContent = labels[section];
  appView.classList.remove("sidebar-open");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function setPersonalTab(tab) {
  state.personalTab = tab;
  const account = tab === "account";
  document.querySelector("#personalAccountPanel").hidden = !account;
  document.querySelector("#personalApiPanel").hidden = account;
  document.querySelectorAll("[data-personal-tab]").forEach((button) => {
    const active = button.dataset.personalTab === tab;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
  });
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

function accountEntryId(value) {
  const normalized = String(value || "").trim().toLocaleLowerCase("en-US").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return `account_${normalized || "entry"}`.slice(0, 80);
}

function setAccountTemplateVisibility() {
  const enabled = entryTemplate.value === "account";
  accountTemplateFields.hidden = !enabled;
  entryIdField.hidden = enabled;
  entryForm.elements.id.disabled = enabled;
  entryForm.elements.id.required = !enabled;
  entryDescriptionField.querySelector("[data-entry-description-required]").hidden = enabled;
  entryForm.elements.description.required = !enabled;
  if (enabled) {
    entryForm.elements.id.value = accountEntryId(entryForm.elements.account.value);
    entryDescriptionField.before(entryTemplateField);
    entryDescriptionField.before(accountTemplateFields);
  } else {
    document.querySelector("#entryTagsField").after(entryTemplateField);
    entryTemplateField.after(accountTemplateFields);
  }
  [entryForm.elements.account, entryForm.elements.account_password, entryForm.elements.account_2fa]
    .forEach((input) => { input.disabled = !enabled; });
  entryForm.elements.account.required = enabled;
  entryForm.elements.account_password.required = enabled;
  accountCustomFields.querySelectorAll("input").forEach((input) => { input.disabled = !enabled; });
}

function addAccountCustomField() {
  const row = createElement("div", "template-custom-field");
  const keyLabel = createElement("label", "field");
  keyLabel.append(createElement("span", "", "其他信息名称"));
  const keyWrap = createElement("span", "input-wrap");
  const keyInput = createElement("input");
  keyInput.type = "text";
  keyInput.name = "template_field_name";
  keyInput.dataset.templateFieldKey = "true";
  keyInput.placeholder = "例如 recovery_code";
  keyInput.pattern = "[A-Za-z_][A-Za-z0-9_]*";
  keyInput.maxLength = 80;
  keyInput.required = true;
  keyWrap.append(keyInput);
  keyLabel.append(keyWrap);

  const valueLabel = createElement("label", "field");
  valueLabel.append(createElement("span", "", "信息内容"));
  const valueWrap = createElement("span", "input-wrap");
  const valueInput = createElement("input");
  valueInput.type = "password";
  valueInput.name = "template_field_value";
  valueInput.autocomplete = "off";
  valueInput.dataset.templateFieldValue = "true";
  valueInput.placeholder = "输入要加密保存的内容";
  valueInput.required = true;
  valueWrap.append(valueInput);
  valueLabel.append(valueWrap);

  const remove = createElement("button", "template-remove-field", "删除");
  remove.type = "button";
  remove.addEventListener("click", () => row.remove());
  row.append(keyLabel, valueLabel, remove);
  accountCustomFields.append(row);
  setAccountTemplateVisibility();
  keyInput.focus();
}

function templateVariableName(entryId, key) {
  return `${entryId.replace(/-/g, "_")}_${key}`;
}

function collectAccountTemplateSecrets(entryId) {
  if (entryTemplate.value !== "account") return [];
  const fields = [
    { key: "account", value: entryForm.elements.account.value, note: "账号" },
    { key: "password", value: entryForm.elements.account_password.value, note: "密码" },
  ];
  if (entryForm.elements.account_2fa.value.trim()) {
    fields.push({ key: "2fa", value: entryForm.elements.account_2fa.value, note: "2FA" });
  }
  accountCustomFields.querySelectorAll(".template-custom-field").forEach((row) => {
    const key = row.querySelector("[data-template-field-key]").value.trim();
    const value = row.querySelector("[data-template-field-value]").value;
    fields.push({ key, value, note: key });
  });
  const names = new Set();
  const secrets = fields.map((field) => {
    const name = templateVariableName(entryId, field.key);
    if (field.key !== "2fa" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(field.key)) {
      throw new Error("其他信息名称只能使用字母、数字和下划线，并且不能以数字开头。");
    }
    const normalizedName = name.toLocaleLowerCase("en-US");
    if (names.has(normalizedName)) throw new Error(`模板字段“${field.key}”重复，请修改后再试。`);
    names.add(normalizedName);
    if (!field.value) throw new Error(`请填写“${field.note}”。`);
    return { name, value: field.value, note: field.note };
  });
  return secrets;
}

function openSecretDialog(entryId = "") {
  secretForm.reset();
  clearFormError(secretForm);
  secretValue.classList.add("is-masked");
  populateEntrySelect(entryId);
  secretDialog.showModal();
  window.setTimeout(() => secretForm.elements.name.focus(), 50);
}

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

function accountTemplateParts(entry) {
  const variables = entry.variables || [];
  const find = (suffix) => variables.find((record) => !record.field_name && record.name.endsWith(`_${suffix}`));
  const account = find("account");
  const password = find("password");
  const twoFactor = find("2fa");
  if (!account || !password) return null;
  return { account, password, twoFactor, custom: variables.filter((record) => ![account, password, twoFactor].includes(record)) };
}

function base32Bytes(value) {
  const normalized = value.toUpperCase().replace(/[-=\s]/g, "");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of normalized) {
    const index = alphabet.indexOf(char);
    if (index < 0) throw new Error("2FA 密钥格式无效");
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes = [];
  for (let offset = 0; offset + 8 <= bits.length; offset += 8) bytes.push(parseInt(bits.slice(offset, offset + 8), 2));
  return new Uint8Array(bytes);
}

function parseTotpSecret(value) {
  const text = String(value || "").trim();
  if (text.toLowerCase().startsWith("otpauth://")) {
    const url = new URL(text);
    return { secret: url.searchParams.get("secret") || "", period: Number(url.searchParams.get("period")) || 30 };
  }
  return { secret: text, period: 30 };
}

async function generateTotp(value, timestamp = Date.now()) {
  const { secret, period } = parseTotpSecret(value);
  const key = await crypto.subtle.importKey("raw", base32Bytes(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const counter = Math.floor(timestamp / 1000 / period);
  const data = new ArrayBuffer(8);
  const view = new DataView(data);
  view.setUint32(0, Math.floor(counter / 0x100000000));
  view.setUint32(4, counter >>> 0);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24) | (digest[offset + 1] << 16) | (digest[offset + 2] << 8) | digest[offset + 3];
  return { code: String(binary % 1000000).padStart(6, "0"), remaining: period - (Math.floor(timestamp / 1000) % period), period };
}

function clearAccountPreviewTimer() {
  if (state.accountPreviewTimer) window.clearInterval(state.accountPreviewTimer);
  state.accountPreviewTimer = null;
}

function accountValueRow(name, label, masked = true) {
  const row = createElement("div", "account-preview__row");
  row.append(createElement("span", "account-preview__label", label));
  const value = createElement("code", `account-preview__value${masked ? " is-masked" : ""}`, masked ? "••••••••••••••••" : "读取中");
  const action = createElement("button", "value-action", masked ? "显示" : "复制");
  action.type = "button";
  action.addEventListener("click", () => masked ? toggleSecretValue(name, value, action) : copySecretValue(name, action));
  row.append(value, action);
  return row;
}

async function renderAccountTemplateCard(parts) {
  clearAccountPreviewTimer();
  const container = document.querySelector("#detailVariableList");
  const card = createElement("section", "account-preview-card");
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
    const item = createElement("section", "detail-variable");
    item.dataset.position = String(index + 1);

    const heading = createElement("div", "detail-variable__heading");
    const icon = createElement("span", "detail-variable__icon", "◆");
    const identity = createElement("div", "detail-variable__identity");
    const name = createElement("strong", "", record.field_name || record.name);
    name.title = record.name;
    const note = createElement("small", "", record.note || "没有公开备注");
    identity.append(name, note);
    if (record.field_name && record.field_name !== record.name) {
      identity.append(createElement("small", "", `脚本引用：${record.name}`));
    }
    heading.append(icon, identity);

    const valueRow = createElement("div", "detail-value-row");
    const value = createElement("code", "detail-value is-masked", "••••••••••••••••");
    value.setAttribute("aria-label", `${record.name} 当前为隐藏状态`);
    const actions = createElement("div", "detail-variable__actions");
    const reveal = createElement("button", "value-action", "显示");
    reveal.type = "button";
    reveal.setAttribute("aria-label", `显示 ${record.name}`);
    reveal.addEventListener("click", () => toggleSecretValue(record.name, value, reveal));
    const copy = createElement("button", "value-action value-action--copy", "复制");
    copy.type = "button";
    copy.setAttribute("aria-label", `复制 ${record.name}`);
    copy.addEventListener("click", () => copySecretValue(record.name, copy));
    actions.append(reveal, copy);
    const edit = createElement("button", "value-action", "修改");
    edit.type = "button";
    edit.addEventListener("click", () => addFieldRow(record));
    const remove = createElement("button", "value-action", "删除");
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

function closeDetail() {
  state.activeEntryId = null;
  clearAccountPreviewTimer();
  document.querySelector("#detailVariableList").replaceChildren();
  if (detailDialog.open) detailDialog.close();
}

function closeDialog(dialog) {
  if (dialog === secretDialog) {
    secretForm.reset();
    secretValue.value = "";
    secretValue.classList.add("is-masked");
  }
  dialog.close();
}

function showFormError(form, message) {
  const region = form.querySelector("[data-form-error]");
  if (region) region.textContent = message;
}

function clearFormError(form) {
  showFormError(form, "");
}

function toast(title, copy, type = "success") {
  const region = document.querySelector("#toastRegion");
  const item = createElement("div", `toast ${type === "error" ? "toast--error" : ""}`.trim());
  const icon = createElement("span", "toast__icon", type === "error" ? "!" : "✓");
  const text = createElement("div");
  text.append(createElement("strong", "", title), createElement("small", "", copy));
  item.append(icon, text);
  region.append(item);
  window.setTimeout(() => {
    item.classList.add("is-leaving");
    window.setTimeout(() => item.remove(), 300);
  }, 3600);
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.textContent = "";
  if (!loginForm.reportValidity()) return;
  const button = document.querySelector("#loginButton");
  setLoading(button, true);
  try {
    const session = await api("/api/login", {
      method: "POST",
      body: JSON.stringify({
        username: loginForm.elements.username.value,
        password: loginForm.elements.password.value,
      }),
    });
    loginForm.elements.password.value = "";
    showApp(session);
    await loadSnapshot();
    toast("欢迎回来", "保险柜已经为你打开。");
  } catch (error) {
    loginError.textContent = error.message;
  } finally {
    setLoading(button, false);
  }
});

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
  if (discardedInactive.length) {
    permissions.discard_inactive_service_ids = discardedInactive;
  }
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

document.querySelector("#skillUploadOpen").addEventListener("click", () => openSkillUpload());
document.querySelector("#memoryUploadOpen").addEventListener("click", () => openMemoryUpload());
document.querySelectorAll("[data-close-backup-space]").forEach((button) => button.addEventListener("click", closeBackupSpaceEditor));
document.querySelector("#backupSpaceUpload").addEventListener("click", () => uploadToBackupSpace(state.activeBackupSpace));
backupSpaceEditorDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeBackupSpaceEditor();
});
backupSpaceEditorDialog.addEventListener("click", (event) => {
  if (event.target === backupSpaceEditorDialog) closeBackupSpaceEditor();
});
document.querySelector("#memoryRefreshButton").addEventListener("click", async (event) => {
  setLoading(event.currentTarget, true);
  try {
    await loadSnapshot();
    toast("Agent 备份已刷新", "已同步最新的版本列表。");
  } catch (error) {
    toast("刷新失败", error.message, "error");
  } finally {
    setLoading(event.currentTarget, false);
  }
});
memoryUploadForm.addEventListener("submit", uploadMemoryBackup);
document.querySelectorAll("[data-backup-upload-partition]").forEach((card) => {
  const partition = card.dataset.backupUploadPartition;
  const input = card.querySelector("input[type='file']");
  const zone = card.querySelector("[data-backup-dropzone]");
  input.addEventListener("change", () => {
    const files = Array.from(input.files || []);
    input.value = "";
    selectBackupArchive(partition, files);
  });
  for (const eventName of ["dragenter", "dragover"]) {
    zone.addEventListener(eventName, (event) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = input.disabled ? "none" : "copy";
      if (!input.disabled) zone.classList.add("is-dragover");
    });
  }
  zone.addEventListener("dragleave", (event) => {
    if (!zone.contains(event.relatedTarget)) zone.classList.remove("is-dragover");
  });
  zone.addEventListener("drop", (event) => {
    event.preventDefault();
    event.stopPropagation();
    zone.classList.remove("is-dragover");
    selectBackupArchive(partition, Array.from(event.dataTransfer?.files || []));
  });
  card.querySelector("[data-backup-file-remove]").addEventListener("click", () => {
    if (input.disabled) return;
    delete state.backupUploadFiles[partition];
    delete state.backupUploadResults[partition];
    clearFormError(memoryUploadForm);
    updateMemoryFileZone();
  });
});
memoryUploadDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeMemoryUpload();
});
memoryUploadDialog.addEventListener("dragover", (event) => { event.preventDefault(); });
memoryUploadDialog.addEventListener("drop", (event) => {
  event.preventDefault();
  if (!state.backupUploadBusy) showFormError(memoryUploadForm, "请把压缩包拖入记忆、Skill 或其他的对应区域。");
});
document.querySelectorAll("[data-close-memory-upload]").forEach((button) => button.addEventListener("click", closeMemoryUpload));
document.querySelectorAll("[data-close-memory-detail]").forEach((button) => button.addEventListener("click", closeMemoryDetail));
memoryUploadDialog.addEventListener("click", (event) => {
  if (event.target === memoryUploadDialog) closeMemoryUpload();
});
memoryDetailDialog.addEventListener("click", (event) => {
  if (event.target === memoryDetailDialog) closeMemoryDetail();
});
document.querySelector("#memoryAppendButton").addEventListener("click", () => {
  const backup = state.memoryBackups.find((item) => item.id === state.activeMemoryBackupId);
  closeMemoryDetail();
  if (backup) openMemoryUpload(backup);
});
document.querySelector("#memoryDeleteButton").addEventListener("click", deleteMemoryBackup);
const skillPackageInput = document.querySelector("#skillPackageInput");
const skillFileDropzone = document.querySelector("#skillFileDropzone");
skillPackageInput.addEventListener("change", () => {
  const file = skillPackageInput.files[0];
  if (file && (!file.name.toLowerCase().endsWith(".zip") || file.size > 25 * 1024 * 1024)) {
    skillPackageInput.value = "";
    showFormError(skillUploadForm, "请选择不超过 25 MB 的 ZIP 文件。");
  } else {
    clearFormError(skillUploadForm);
  }
  updateSkillFileZone();
});
skillFileDropzone.addEventListener("dragover", (event) => {
  event.preventDefault();
  skillFileDropzone.classList.add("is-dragover");
});
skillFileDropzone.addEventListener("dragleave", (event) => {
  if (!skillFileDropzone.contains(event.relatedTarget)) skillFileDropzone.classList.remove("is-dragover");
});
skillFileDropzone.addEventListener("drop", (event) => {
  event.preventDefault();
  skillFileDropzone.classList.remove("is-dragover");
  const file = event.dataTransfer?.files?.[0];
  if (!file) return;
  const transfer = new DataTransfer();
  transfer.items.add(file);
  skillPackageInput.files = transfer.files;
  skillPackageInput.dispatchEvent(new Event("change", { bubbles: true }));
});
document.querySelector("#skillCategoryOpen").addEventListener("click", () => {
  skillCategoryForm.reset();
  skillCategoryForm.elements.id.value = `category_${Math.random().toString(36).slice(2, 10)}`;
  clearFormError(skillCategoryForm);
  skillCategoryDialog.showModal();
});
document.querySelector("#skillUploadVersion").addEventListener("click", async () => {
  if (!state.activeSkillId) return;
  try {
    const { skill } = await api(`/api/skills/${encodeURIComponent(state.activeSkillId)}`);
    openSkillUpload(skill);
  } catch (error) { toast("打开上传失败", error.message, "error"); }
});
document.querySelectorAll("[data-close-skill-dialog]").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));

skillCategoryForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearFormError(skillCategoryForm);
  if (!skillCategoryForm.reportValidity()) return;
  const button = skillCategoryForm.querySelector("button[type='submit']");
  setLoading(button, true);
  try {
    const { category } = await api("/api/skills/categories", { method: "POST", body: JSON.stringify({
      id: skillCategoryForm.elements.id.value.trim(), name: skillCategoryForm.elements.name.value.trim(),
    }) });
    skillCategoryDialog.close();
    state.activeSkillCategory = category.id;
    await loadSnapshot();
    toast("分类已创建", category.name);
  } catch (error) { showFormError(skillCategoryForm, error.message); }
  finally { setLoading(button, false); }
});

skillUploadForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearFormError(skillUploadForm);
  if (!skillUploadForm.reportValidity()) return;
  const file = skillUploadForm.elements.package.files[0];
  if (!file || !file.name.toLowerCase().endsWith(".zip") || file.size > 25 * 1024 * 1024) {
    showFormError(skillUploadForm, "请选择不超过 25 MB 的 ZIP 文件。");
    return;
  }
  const button = skillUploadForm.querySelector("button[type='submit']");
  setLoading(button, true);
  const query = new URLSearchParams({
    name: skillUploadForm.elements.name.value.trim(),
    description: skillUploadForm.elements.description.value.trim(),
    version: skillUploadForm.elements.version.value.trim(),
    category: skillUploadForm.elements.category.value,
    environment: skillUploadForm.elements.environment.value,
    environment_note: skillUploadForm.elements.environment_note.value.trim(),
  });
  if (state.uploadSkillId) query.set("skill_id", state.uploadSkillId);
  try {
    const response = await fetch(`/api/skills/upload?${query}`, {
      method: "POST", credentials: "same-origin", body: file,
      headers: { "Content-Type": "application/zip", "X-CSRF-Token": state.csrfToken },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `上传失败（${response.status}）`);
    skillUploadDialog.close();
    state.uploadSkillId = null;
    await loadSnapshot();
    toast("Skill 已入库", `${payload.skill.name} · v${payload.skill.latest_version}`);
  } catch (error) { showFormError(skillUploadForm, error.message); }
  finally { setLoading(button, false); }
});

function resetPasswordForm() {
  passwordForm.reset();
  passwordForm.querySelectorAll("input").forEach((input) => { input.type = "password"; });
  passwordForm.querySelectorAll("[data-toggle-password]").forEach((button) => {
    button.setAttribute("aria-label", button.getAttribute("aria-label").replace("隐藏", "显示"));
    button.setAttribute("aria-pressed", "false");
  });
  document.querySelector("[data-password-error]").textContent = "";
}

passwordForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const errorRegion = document.querySelector("[data-password-error]");
  errorRegion.textContent = "";
  if (!passwordForm.reportValidity()) return;
  const newPassword = passwordForm.elements.new_password.value;
  if (newPassword !== passwordForm.elements.confirm_password.value) {
    errorRegion.textContent = "两次输入的新密码不一致。";
    return;
  }
  const button = passwordForm.querySelector("button[type='submit']");
  setLoading(button, true);
  try {
    await api("/api/settings/password", {
      method: "POST",
      body: JSON.stringify({
        current_password: passwordForm.elements.current_password.value,
        new_password: newPassword,
        confirm_password: passwordForm.elements.confirm_password.value,
      }),
    });
    passwordForm.reset();
    showLogin();
    loginError.textContent = "密码已修改，请使用新密码重新登录。";
  } catch (error) {
    errorRegion.textContent = error.message;
  } finally {
    setLoading(button, false);
  }
});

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

document.querySelectorAll("[data-toggle-password]").forEach((button) => {
  button.addEventListener("click", () => {
    const input = document.querySelector(`#${button.dataset.togglePassword}`);
    const reveal = input.type === "password";
    input.type = reveal ? "text" : "password";
    button.setAttribute("aria-label", button.getAttribute("aria-label").replace(reveal ? "显示" : "隐藏", reveal ? "隐藏" : "显示"));
    button.setAttribute("aria-pressed", String(reveal));
  });
});

entryTemplate.addEventListener("change", setAccountTemplateVisibility);
entryForm.elements.account.addEventListener("input", () => {
  if (entryTemplate.value === "account" && !state.editingEntryId) entryForm.elements.id.value = accountEntryId(entryForm.elements.account.value);
});
addAccountFieldButton.addEventListener("click", addAccountCustomField);

document.querySelector("[data-toggle-secret]").addEventListener("click", (event) => {
  const reveal = secretValue.classList.toggle("is-masked") === false;
  event.currentTarget.setAttribute("aria-label", reveal ? "隐藏秘密值" : "显示秘密值");
});

document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => closeDialog(button.closest("dialog")));
});

[entryDialog, secretDialog].forEach((dialog) => {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) closeDialog(dialog);
  });
});

document.querySelectorAll("[data-close-category]").forEach((button) => {
  button.addEventListener("click", closeCategoryDialog);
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

categoryDialog.addEventListener("click", (event) => {
  if (event.target === categoryDialog) closeCategoryDialog();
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
  row.innerHTML = `<label class="field">字段名<input name="name" required maxlength="128" pattern="[A-Za-z_][A-Za-z0-9_]*" placeholder="例如 token"></label>
    <label class="field">秘密值<textarea name="value" class="is-masked" required rows="2" spellcheck="false"></textarea></label>
    <label class="field">公开备注<input name="note" maxlength="240"></label>
    <label class="field">标签<input name="tags" placeholder="多个标签用逗号分隔"></label>
    <button type="button" class="ghost-button">移除此行</button>`;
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

document.querySelectorAll("[data-section]").forEach((button) => {
  button.addEventListener("click", (event) => {
    event.preventDefault();
    navigate(button.dataset.section);
  });
});

document.querySelector("#serviceApiKeys").addEventListener("click", () => {
  navigate("settings");
  setPersonalTab("apiKeys");
});

document.querySelectorAll("[data-personal-tab]").forEach((button) => {
  button.addEventListener("click", () => setPersonalTab(button.dataset.personalTab));
});

document.querySelectorAll("[data-open-entry]").forEach((button) => button.addEventListener("click", openEntryDialog));
document.querySelector("#newEntryButton").addEventListener("click", openEntryDialog);
document.querySelector("#manageCategoriesButton").addEventListener("click", openCategoryDialog);
document.querySelectorAll("[data-open-api-key]").forEach((button) => button.addEventListener("click", openApiKeyDialog));
document.querySelector("#categorySelectAll").addEventListener("change", (event) => {
  document.querySelectorAll("#categoryEntryList input[type='checkbox']").forEach((checkbox) => {
    checkbox.checked = event.currentTarget.checked;
  });
  updateCategorySelection();
});
document.querySelector("#unassignedCard").addEventListener("click", () => {
  updateSearch("", null);
  navigate("secrets");
});

function updateSearch(value, source) {
  state.query = value.trim();
  if (source !== searchInput) searchInput.value = value;
  if (source !== variableSearchInput) variableSearchInput.value = value;
  state.entryPage = 1;
  renderSnapshot();
}

searchInput.addEventListener("input", () => updateSearch(searchInput.value, searchInput));
variableSearchInput.addEventListener("input", () => updateSearch(variableSearchInput.value, variableSearchInput));

document.querySelector("#entryPageSize").addEventListener("change", (event) => {
  state.entryPageSize = Number(event.currentTarget.value);
  state.entryPage = 1;
  renderPaginatedEntries(filteredEntries());
});

document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !appView.hidden) {
    event.preventDefault();
    (state.section === "secrets" ? variableSearchInput : searchInput).focus();
  }
});

document.querySelector("#mobileMenu").addEventListener("click", () => appView.classList.add("sidebar-open"));
document.querySelector("#mobileClose").addEventListener("click", () => appView.classList.remove("sidebar-open"));
document.querySelector("#sidebarBackdrop").addEventListener("click", () => appView.classList.remove("sidebar-open"));

document.querySelector("#tipDismiss").addEventListener("click", (event) => {
  event.currentTarget.closest(".tip-banner").remove();
});

document.querySelector("#logoutButton").addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST", body: "{}" });
  } catch (error) {
    toast("退出遇到问题", error.message, "error");
  } finally {
    showLogin();
  }
});

async function bootstrap() {
  setToday();
  secretValue.classList.add("is-masked");
  try {
    const session = await api("/api/session");
    if (!session.authenticated) {
      showLogin();
      return;
    }
    showApp(session);
    await loadSnapshot();
  } catch (_error) {
    showLogin();
  }
}

bootstrap();
