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

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function iconTile(name, modifiers = "") {
  const tile = createElement("span", `tile ${modifiers}`.trim());
  tile.append(icon(name));
  return tile;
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

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return value;
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", year: "numeric" }).format(date);
}

function emptyState(title, copy, showButton, secret = false) {
  const card = createElement("div", "empty-state");
  card.append(iconTile(secret ? "key" : "folder"), createElement("strong", "", title), createElement("p", "", copy));
  if (showButton) {
    const button = createElement("button", "btn btn--primary", secret ? "添加变量" : "创建条目");
    button.prepend(icon("plus"));
    button.type = "button";
    button.addEventListener("click", () => secret ? openSecretDialog() : openEntryDialog());
    card.append(button);
  }
  return card;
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
  const text = createElement("div");
  text.append(createElement("strong", "", title), createElement("small", "", copy));
  item.append(iconTile(type === "error" ? "alert" : "check", "tile--sm"), text);
  region.append(item);
  window.setTimeout(() => {
    item.classList.add("is-leaving");
    window.setTimeout(() => item.remove(), 300);
  }, 3600);
}
