"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const webStaticDir = path.join(__dirname, "../src/agent_vault/web_static");
const readAll = (kind) => fs.readdirSync(path.join(webStaticDir, kind)).map((name) => fs.readFileSync(path.join(webStaticDir, kind, name), "utf8")).join("\n");
const readScript = (name) => fs.readFileSync(path.join(webStaticDir, "js", name), "utf8");
const appSource = readAll("js");
const permissionSource = readScript("api-keys.js");
const navigationSource = readScript("app.js");
const htmlSource = fs.readFileSync(path.join(webStaticDir, "index.html"), "utf8");
const cssSource = readAll("css");

const permissionCode = permissionSource.slice(
  permissionSource.indexOf("function permissionLabel("),
  permissionSource.indexOf("function openApiKeyPermissionDialog("),
);
const serviceCode = readScript("services.js") + "\n" + navigationSource.slice(
  navigationSource.indexOf("function navigate("),
  navigationSource.indexOf("function setPersonalTab("),
);

class Element {
  constructor(tag, className = "", textContent = "") {
    Object.assign(this, {
      tag: tag.toLowerCase(),
      className,
      textContent,
      children: [],
      attributes: {},
      events: {},
      dataset: {},
      style: {},
      hidden: false,
      disabled: false,
      checked: false,
      value: "",
      name: "",
      type: "",
      open: false,
    });
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, callback) {
    this.events[name] = this.events[name] || [];
    this.events[name].push(callback);
  }
  trigger(name, event = {}) {
    for (const cb of this.events[name] || []) cb(event);
  }
  querySelectorAll(selector) {
    const results = [];
    const walk = (node) => {
      if (!(node instanceof Element)) return;
      for (const child of node.children) {
        if (matches(child, selector)) results.push(child);
        walk(child);
      }
    };
    walk(this);
    return results;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  classList = {
    toggle: () => {},
    add: () => {},
    remove: () => {},
  };
  showModal() { this.open = true; }
  close() { this.open = false; }
  reset() {
    if (this.elements) {
      for (const el of Object.values(this.elements)) {
        if (el.type === "checkbox") el.checked = false;
        else el.value = "";
      }
    }
  }
  reportValidity() { return true; }
}

function matches(el, selector) {
  if (selector === "input[name='service_ids']:checked") {
    return el.tag === "input" && el.name === "service_ids" && el.checked;
  }
  if (selector === "input[name='discard_inactive_service_ids']:checked") {
    return el.tag === "input" && el.name === "discard_inactive_service_ids" && el.checked;
  }
  if (selector === "input[name='discard_inactive_service_ids']:not(:checked)") {
    return el.tag === "input" && el.name === "discard_inactive_service_ids" && !el.checked;
  }
  if (selector === "button[type='submit']") {
    return el.tag === "button" && el.type === "submit";
  }
  return false;
}

function textTree(node) {
  if (typeof node === "string") return node;
  if (!(node instanceof Element)) return "";
  return [node.textContent, ...node.children.map(textTree)].filter(Boolean).join(" ");
}

function createFixture(services = [], apiHandler = null) {
  const state = {
    section: "overview",
    services,
    serviceChecks: {},
    editingServiceId: null,
    editingService: null,
    snapshot: null,
  };
  const elements = {
    "#mountedServices": new Element("div"),
    "#centerEndpoint": new Element("code"),
    "#serviceDialogTitle": new Element("h2"),
    "#serviceTokenHint": new Element("small"),
    "#serviceClearToken": new Element("label"),
    "#serviceReconnectNotice": new Element("p"),
    "#serviceUrlChangeNotice": new Element("p"),
    "#serviceMount": new Element("button"),
    "#serviceApiKeys": new Element("button"),
    "#apiPermissionServices": new Element("div"),
    "#apiPermissionInactiveServices": new Element("div"),
    "#permissionServiceSummary": new Element("strong"),
    "#permissionVaultSummary": new Element("strong"),
    "#permissionSkillSummary": new Element("strong"),
    "#permissionMemorySummary": new Element("strong"),
    "#apiPermissionDelete": Object.assign(new Element("input"), { type: "checkbox" }),
    "#apiPermissionMemoryRead": Object.assign(new Element("input"), { type: "checkbox" }),
    "#apiPermissionMemoryUpload": Object.assign(new Element("input"), { type: "checkbox" }),
    "#apiPermissionMemoryDelete": Object.assign(new Element("input"), { type: "checkbox" }),
    "#currentSection": new Element("span"),
    "#servicesSection": new Element("div"),
  };

  const serviceForm = new Element("form");
  const submitButton = Object.assign(new Element("button"), { type: "submit" });
  serviceForm.append(submitButton);
  serviceForm.elements = {
    name: Object.assign(new Element("input"), { name: "name" }),
    id: Object.assign(new Element("input"), { name: "id" }),
    url: Object.assign(new Element("input"), { name: "url" }),
    token: Object.assign(new Element("input"), { name: "token", type: "password" }),
    clear_token: Object.assign(new Element("input"), { name: "clear_token", type: "checkbox" }),
  };
  const serviceDialog = new Element("dialog");
  const apiKeyPermissionForm = new Element("form");

  const apiCalls = [];
  const formErrors = [];
  const toasts = [];
  let snapshotLoads = 0;

  const doc = {
    createElement: (tag) => new Element(tag),
    querySelector: (selector) => {
      if (elements[selector]) return elements[selector];
      return null;
    },
    querySelectorAll: (selector) => {
      if (selector === "#apiPermissionServices input[name='service_ids']:checked") {
        return elements["#apiPermissionServices"].querySelectorAll("input[name='service_ids']:checked");
      }
      if (selector === "#apiPermissionInactiveServices input[name='discard_inactive_service_ids']:checked") {
        return elements["#apiPermissionInactiveServices"].querySelectorAll("input[name='discard_inactive_service_ids']:checked");
      }
      if (selector === "#apiPermissionInactiveServices input[name='discard_inactive_service_ids']:not(:checked)") {
        return elements["#apiPermissionInactiveServices"].querySelectorAll("input[name='discard_inactive_service_ids']:not(:checked)");
      }
      return [];
    },
  };

  const context = vm.createContext({
    state,
    labels: { overview: "总览", services: "服务中心" },
    location: { hostname: "127.0.0.1", origin: "http://127.0.0.1:2005" },
    URL,
    document: doc,
    window: { confirm: () => true, scrollTo: () => {} },
    appView: new Element("div"),
    serviceDialog,
    serviceForm,
    apiKeyPermissionForm,
    createElement: (tag, cls, text) => new Element(tag, cls, text),
    iconTile: () => new Element("span"),
    clearFormError: () => { formErrors.length = 0; },
    showFormError: (_form, message) => { formErrors.push(message); },
    setLoading: () => {},
    toast: (title, detail, level = "info") => { toasts.push({ title, detail, level }); },
    resetPasswordForm: () => {},
    renderSecrets: () => {},
    loadSnapshot: async () => { snapshotLoads += 1; },
    api: async (url, options = {}) => {
      apiCalls.push({ url, options });
      if (apiHandler) return apiHandler(url, options);
      return { tools: [] };
    },
  });

  vm.runInContext(permissionCode + "\n" + serviceCode, context);
  return { state, elements, serviceDialog, serviceForm, apiCalls, formErrors, toasts, getSnapshotLoads: () => snapshotLoads, context };
}

test("web_static contains no project-specific names, legacy endpoints, or old permission fields", () => {
  const combined = `${htmlSource}\n${appSource}\n${cssSource}`;
  const forbidden = [
    /cyberstream/i,
    /musecenter/i,
    /serviceEndpoint/,
    /apiPermissionCyberStream/,
    /service_operations/,
    /字幕/,
    /片库/,
    /找片/,
    /剧集/,
  ];
  for (const pattern of forbidden) {
    assert.equal(pattern.test(combined), false, `Found forbidden pattern: ${pattern}`);
  }
  assert.equal(htmlSource.includes('id="centerEndpoint"'), true);
  assert.equal(htmlSource.includes('id="apiPermissionServices"'), true);
  assert.equal(htmlSource.includes('id="apiPermissionInactiveServices"'), true);
  assert.equal(htmlSource.includes('id="serviceUrlChangeNotice"'), true);
});

test("empty state renders mount guidance in services view and permission dialog", () => {
  const f = createFixture([]);
  f.context.renderServices();
  assert.equal(f.elements["#mountedServices"].children.length, 1);
  const emptyCard = f.elements["#mountedServices"].children[0];
  assert.ok(emptyCard.className.includes("service-card--empty"));
  assert.ok(textTree(emptyCard).includes("尚未挂载 MCP 服务"));

  f.context.renderServicePermissionOptions({ service_ids: [], inactive_service_ids: [] });
  assert.ok(textTree(f.elements["#apiPermissionServices"]).includes("尚未挂载任何 MCP 服务"));
  assert.deepEqual([...f.context.selectedServiceIds()], []);
  assert.equal(f.elements["#apiPermissionInactiveServices"].children.length, 0);
});

test("ready services show dynamic tools, token reference without echoing secrets, and upstream error feedback", async () => {
  const f = createFixture(
    [
      { id: "library", name: "Library", url: "http://127.0.0.1:9001/mcp", has_token: true, status: "ready", status_message: "" },
      { id: "weather", name: "Weather", url: "http://127.0.0.1:9002/mcp", has_token: false, status: "ready", status_message: "" },
    ],
    async (url) => {
      if (url.includes("/library/check")) {
        return { tools: [{ name: "search", description: "Find books" }] };
      }
      throw new Error("Weather：无法连接上游");
    },
  );

  f.context.navigate("services");
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(f.elements["#centerEndpoint"].textContent, "http://127.0.0.1:2006/mcp");
  assert.equal(f.apiCalls.length, 2);

  const cards = f.elements["#mountedServices"].children;
  assert.equal(cards.length, 2);

  const libraryText = textTree(cards[0]);
  assert.ok(libraryText.includes("连接正常 · 1 个工具"));
  assert.ok(libraryText.includes("已加密保存（不回显）"));
  assert.ok(libraryText.includes("http://127.0.0.1:2006/mcp/library"));
  assert.ok(libraryText.includes("library."));
  assert.ok(libraryText.includes("search"));
  assert.ok(libraryText.includes("Find books"));

  const weatherText = textTree(cards[1]);
  assert.ok(weatherText.includes("Weather：无法连接上游"));
  assert.ok(weatherText.includes("未设置"));
});

test("reconnect_required service is not auto-checked, shows reconnect button, and cannot be granted", async () => {
  const services = [
    {
      id: "legacy",
      name: "Legacy Docs",
      url: "https://docs.example.com/mcp",
      has_token: true,
      status: "reconnect_required",
      status_message: "连接已停用，请管理员在服务中心编辑并保存以重新连接，然后重新授权 API Key。",
    },
    {
      id: "active",
      name: "Active Hub",
      url: "http://127.0.0.1:9100/mcp",
      has_token: false,
      status: "ready",
      status_message: "",
    },
  ];
  const f = createFixture(services, async () => ({ tools: [] }));

  f.context.navigate("services");
  await new Promise((resolve) => setTimeout(resolve, 10));

  // Only the ready service is checked; reconnect_required is skipped.
  assert.equal(f.apiCalls.length, 1);
  assert.ok(f.apiCalls[0].url.includes("/active/check"));

  // Explicit checkService on reconnect_required is also ignored.
  await f.context.checkService("legacy");
  assert.equal(f.apiCalls.length, 1);

  const legacyCard = f.elements["#mountedServices"].children[0];
  assert.ok(legacyCard.className.includes("service-card--reconnect"));
  assert.ok(textTree(legacyCard).includes("连接已停用"));
  const buttons = legacyCard.children[3].children.map((btn) => btn.textContent);
  assert.deepEqual(buttons, ["重新连接", "删除"]);

  // Permission dialog disables reconnect_required checkbox and does not pre-check it.
  f.context.renderServicePermissionOptions({ service_ids: ["legacy"], inactive_service_ids: ["legacy"] });
  const checkboxes = f.elements["#apiPermissionServices"].children.map((label) => label.children[0]);
  assert.equal(checkboxes[0].value, "legacy");
  assert.equal(checkboxes[0].disabled, true);
  assert.equal(checkboxes[0].checked, false);
  assert.deepEqual([...f.context.selectedServiceIds()], []);
});

test("inactive_service_ids are displayed without pre-checking and support explicit discard", () => {
  const f = createFixture([
    { id: "library", name: "Library", url: "http://127.0.0.1:9001/mcp", has_token: true, status: "ready", status_message: "" },
  ]);

  const label = f.context.permissionLabel({
    read: false,
    add: false,
    delete: false,
    service_ids: [],
    inactive_service_ids: ["library", "removed-svc"],
  });
  assert.ok(label.includes("无内容权限"));
  assert.ok(label.includes("2 项服务待重新授权"));

  f.context.renderServicePermissionOptions({
    service_ids: [],
    inactive_service_ids: ["library", "removed-svc"],
  });

  // Ready service with inactive grant is NOT pre-checked.
  const serviceCheckbox = f.elements["#apiPermissionServices"].children[0].children[0];
  assert.equal(serviceCheckbox.value, "library");
  assert.equal(serviceCheckbox.checked, false);
  assert.equal(serviceCheckbox.disabled, false);

  // Inactive block renders both existing and deleted service IDs, unchecked by default.
  const inactiveBlock = f.elements["#apiPermissionInactiveServices"].children[0];
  assert.ok(textTree(inactiveBlock).includes("已停用的旧服务授权"));
  assert.ok(textTree(inactiveBlock).includes("Library (library)"));
  assert.ok(textTree(inactiveBlock).includes("removed-svc"));
  assert.deepEqual([...f.context.discardedInactiveServiceIds()], []);

  // Checking discard for removed-svc reports only removed-svc.
  const discardLabels = inactiveBlock.children.filter((el) => el.tag === "label");
  assert.equal(discardLabels.length, 2);
  discardLabels[1].children[0].checked = true;
  assert.deepEqual([...f.context.discardedInactiveServiceIds()], ["removed-svc"]);

  f.context.updatePermissionSummary();
  assert.equal(f.elements["#permissionServiceSummary"].textContent, "未开放（有待重新授权）");

  // Re-checking library turns summary to Library.
  serviceCheckbox.checked = true;
  f.context.updatePermissionSummary();
  assert.equal(f.elements["#permissionServiceSummary"].textContent, "Library");
});

test("editing service URL warns about token/grants, blocks missing token, and never echoes token", async () => {
  const existing = {
    id: "library",
    name: "Library",
    url: "https://old.example.com/mcp",
    has_token: true,
    status: "ready",
    status_message: "",
  };
  const f = createFixture([existing], async (url, options) => {
    if (url.endsWith("/check")) return { tools: [] };
    return { service: { ...existing, url: JSON.parse(options.body).url } };
  });

  f.context.openServiceDialog(existing);
  assert.equal(f.serviceDialog.open, true);
  assert.equal(f.serviceForm.elements.token.value, "");
  assert.equal(f.elements["#serviceUrlChangeNotice"].hidden, true);

  // Changing URL shows warning notice.
  f.serviceForm.elements.url.value = "https://new.example.com/mcp";
  f.serviceForm.elements.url.trigger("input");
  assert.equal(f.elements["#serviceUrlChangeNotice"].hidden, false);
  assert.ok(f.elements["#serviceUrlChangeNotice"].textContent.includes("重新填写 Bearer Token"));
  assert.ok(f.elements["#serviceUrlChangeNotice"].textContent.includes("授权会停用"));

  // Submitting without new token or clear_token is blocked client-side.
  await f.serviceForm.trigger("submit", { preventDefault() {} });
  assert.equal(f.apiCalls.length, 0);
  assert.ok(f.formErrors[0].includes("重新填写 Token"));

  // Submitting with a new token sends it and immediately clears token input.
  f.serviceForm.elements.token.value = "new-secret-token";
  for (const cb of f.serviceForm.events.submit) {
    await cb({ preventDefault() {} });
  }
  assert.equal(f.serviceForm.elements.token.value, "");
  assert.equal(f.serviceDialog.open, false);
  assert.equal(f.apiCalls[0].url, "/api/services/library");
  assert.equal(JSON.parse(f.apiCalls[0].options.body).token, "new-secret-token");
});
