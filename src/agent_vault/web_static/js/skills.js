"use strict";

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

document.querySelector("#skillUploadOpen").addEventListener("click", () => openSkillUpload());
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
