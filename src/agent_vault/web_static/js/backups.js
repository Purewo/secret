"use strict";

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
