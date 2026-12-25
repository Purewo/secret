"use strict";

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
  document.querySelector("#navSecretCount").textContent = metrics.secrets;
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

function navigate(section) {
  if (!labels[section]) return;
  if (section === "services") {
    const base = serviceBase();
    document.querySelector("#serviceEndpoint").textContent = base + "/cyberstream";
    document.querySelector("#centerEndpoint").textContent = base;
    state.services.filter((service) => !state.serviceChecks[service.id]).forEach((service) => checkService(service.id));
  }
  if (state.section === "settings" && section !== "settings") resetPasswordForm();
  if (state.section === "secrets" && section !== "secrets" && state.snapshot) renderSecrets();
  state.section = section;
  appView.dataset.section = section;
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

document.querySelectorAll("[data-toggle-password]").forEach((button) => {
  button.addEventListener("click", () => {
    const input = document.querySelector(`#${button.dataset.togglePassword}`);
    const reveal = input.type === "password";
    input.type = reveal ? "text" : "password";
    button.setAttribute("aria-label", button.getAttribute("aria-label").replace(reveal ? "显示" : "隐藏", reveal ? "隐藏" : "显示"));
    button.setAttribute("aria-pressed", String(reveal));
  });
});

document.querySelectorAll("[data-section]").forEach((button) => {
  button.addEventListener("click", (event) => {
    event.preventDefault();
    navigate(button.dataset.section);
  });
});

document.querySelectorAll("[data-personal-tab]").forEach((button) => {
  button.addEventListener("click", () => setPersonalTab(button.dataset.personalTab));
});

function updateSearch(value, source) {
  state.query = value.trim();
  if (source !== searchInput) searchInput.value = value;
  if (source !== variableSearchInput) variableSearchInput.value = value;
  state.entryPage = 1;
  renderSnapshot();
}

searchInput.addEventListener("input", () => {
  updateSearch(searchInput.value, searchInput);
  // These pages have nothing to filter, so show the matching entries instead.
  if (state.query && ["overview", "services", "settings"].includes(state.section)) navigate("entries");
});
variableSearchInput.addEventListener("input", () => updateSearch(variableSearchInput.value, variableSearchInput));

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
  if (/Mac|iPhone|iPad/.test(navigator.platform)) document.querySelectorAll("[data-shortcut]").forEach((key) => { key.textContent = "⌘ K"; });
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
