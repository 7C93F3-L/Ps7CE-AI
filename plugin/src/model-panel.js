"use strict";
const labels = { unet: "主模型", clip: "编码器", vae: "VAE", seedUnet: "主模型", seedVae: "VAE" };

// Generate model-specific controls once. Opening a settings group never changes the active editor.
function createModelPanel(document, models, reset) {
  const list = document.getElementById("model-list"), menu = document.getElementById("editor-options");
  const picker = document.getElementById("editor-model");
  const rows = [], editors = models.filter(model => model.kind === "editor");
  function append(parent, tag, id, className, text) {
    const element = document.createElement(tag);
    if (id) element.id = id;
    if (className) element.className = className;
    if (text) element.textContent = text;
    parent.appendChild(element);
    return element;
  }
  const options = editors.map(model => append(menu, "sp-menu-item", "", "", model.name));
  function expand(model) {
    for (const row of rows) {
      const open = model === row.model;
      row.button.setAttribute("aria-expanded", String(open));
      row.arrow.textContent = open ? "▾" : "▸";
      row.fields.classList.toggle("hidden", !open);
    }
    panel.open = model;
  }
  for (const [kind, label] of [["editor", "编辑生成"], ["upscaler", "图像放大"]]) {
    const group = models.filter(m => m.kind === kind);
    if (!group.length) continue;
    append(list, "span", "", rows.length ? "model-category later" : "model-category", label);
    for (const model of group) {
      const button = append(list, "sp-action-button", "toggle-model-" + model.id, "model-toggle");
      button.setAttribute("quiet", "");
      button.setAttribute("aria-controls", "fields-" + model.id);
      const heading = append(button, "span", "", "tool-heading");
      const arrow = append(heading, "span", "", "tool-arrow");
      append(heading, "span", "", "", model.name);
      const fields = append(list, "div", "fields-" + model.id, "model-fields");
      for (const [key, id] of Object.entries(model.fields)) {
        const input = append(fields, "sp-textfield", id);
        const name = (model.labels && model.labels[key]) || labels[key] || key;
        const caption = document.createElement("sp-label");
        caption.setAttribute("slot", "label");
        caption.textContent = name;
        input.appendChild(caption);
        input.setAttribute("aria-label", model.name + " " + name);
      }
      const restore = append(fields, "sp-action-button", "reset-model-" + model.id, "secondary-action", "恢复默认设置");
      restore.setAttribute("quiet", "");
      restore.setAttribute("aria-label", "恢复 " + model.name + " 默认设置");
      restore.addEventListener("click", () => reset(model));
      button.addEventListener("click", () => expand(panel.open === model ? null : model));
      rows.push({ model, button, fields, arrow });
    }
  }
  const panel = {
    open: null,
    expand,
    editors,
    select(model) {
      const index = editors.indexOf(model);
      picker.setAttribute("placeholder", model.name);
      if (picker.selectedIndex === index) return;
      // Some UXP hosts expose the index only on the change event.
      try { picker.selectedIndex = index; } catch (_) { /* Sync through menu items below. */ }
      if (picker.selectedIndex !== index) {
        for (const option of options) option.removeAttribute("selected");
        options[index].setAttribute("selected", "");
      }
    }
  };
  expand(null);
  return panel;
}
module.exports = { createModelPanel };
