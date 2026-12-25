"use strict";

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
  const passwordCopy = createElement("span", "entry-card__hint", "复制");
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
  const totpExpiry = createElement("small", "entry-card__hint", "读取中");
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

function accountEntryId(value) {
  const normalized = String(value || "").trim().toLocaleLowerCase("en-US").replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "");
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

  const remove = createElement("button", "btn btn--sm btn--danger-soft", "删除");
  remove.type = "button";
  remove.addEventListener("click", () => row.remove());
  row.append(keyLabel, valueLabel, remove);
  accountCustomFields.append(row);
  setAccountTemplateVisibility();
  keyInput.focus();
}

// Variable names become environment variables, so names in other scripts get a stable ASCII prefix.
function entryReferencePrefix(entryId) {
  if (/^[A-Za-z][A-Za-z0-9_-]*$/.test(entryId)) return entryId.replace(/-/g, "_");
  const readable = entryId.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  let hash = 0x811c9dc5;
  for (const char of entryId) hash = Math.imul(hash ^ char.codePointAt(0), 0x01000193) >>> 0;
  return ["entry", readable, hash.toString(16).padStart(8, "0")].filter(Boolean).join("_");
}

function templateVariableName(entryId, key) {
  return `${entryReferencePrefix(entryId)}_${key}`;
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
  const editing = state.snapshot?.entries.find((entry) => entry.id === state.editingEntryId);
  const stored = editing && accountTemplateParts(editing);
  const storedNames = stored
    ? { account: stored.account.name, password: stored.password.name, "2fa": stored.twoFactor?.name }
    : {};
  const names = new Set();
  const secrets = fields.map((field) => {
    const name = storedNames[field.key] || templateVariableName(entryId, field.key);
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

entryTemplate.addEventListener("change", setAccountTemplateVisibility);

entryForm.elements.account.addEventListener("input", () => {
  if (entryTemplate.value === "account" && !state.editingEntryId) entryForm.elements.id.value = accountEntryId(entryForm.elements.account.value);
});

addAccountFieldButton.addEventListener("click", addAccountCustomField);
