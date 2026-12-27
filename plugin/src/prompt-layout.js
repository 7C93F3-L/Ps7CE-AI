"use strict";

function minimumHeight(height) {
  return height >= 1000 ? 156 : height >= 800 ? 124 : height >= 690 ? 100 : 78;
}

// A Spectrum widget may expose only its outer height. Measure ordinary text
// beside it and keep a fallback for hosts which don't lay out clipped children.
function textHeight(probe, text, width, font) {
  const line = Math.ceil(font * 1.25);
  const measured = probe.offsetHeight || probe.scrollHeight || 0;
  const lines = text.split(/\r\n?|\n/);
  // Some older hosts report a single line even when text should wrap.
  if (measured >= lines.length * font && !(probe.scrollWidth > width + 2)
      && (measured > line || text.length * font <= width)) return measured;
  let count = 0;
  for (const paragraph of lines) {
    let used = 0;
    count++;
    for (const char of paragraph) {
      const advance = char === "\t" ? 2 : char.charCodeAt(0) > 255 ? 1 : 0.6;
      if ((used + advance) * font > width) { count++; used = 0; }
      used += advance;
    }
  }
  return Math.max(measured, count * line);
}

// Windows UXP can clip the bottom of a native editor when its top scrolls
// outside the panel. Leave room for the prompt header, actions and any
// collapsed groups below them, even at the end of the outer scroll range.
function heightLimit(panel, field, host, height, min) {
  const view = panel.getBoundingClientRect && panel.getBoundingClientRect();
  const viewport = panel.clientHeight || (view && view.bottom - view.top) || height - 92;
  const fieldRect = field.getBoundingClientRect && field.getBoundingClientRect();
  const hostRect = host && host.getBoundingClientRect && host.getBoundingClientRect();
  const below = fieldRect && hostRect && hostRect.bottom - fieldRect.bottom;
  // 42px action row + up to two 40px headings if the host isn't laid out yet.
  const tail = below > 0 ? below : 122;
  // Header + gap (44), nav margin and panel padding (20).
  return Math.max(min, Math.floor(viewport - tail - 64));
}

function revealField(panel, field, target, font) {
  if (!panel.getBoundingClientRect || !field.getBoundingClientRect) return;
  const view = panel.getBoundingClientRect();
  const top = field.getBoundingClientRect().top;
  const room = top - view.top - 8;
  const overflow = top + target + 8 - view.bottom;
  // Follow the control, never an off-screen line inside the native editor.
  const delta = overflow > 0 ? Math.min(room, overflow + 3 * Math.ceil(font * 1.25)) : Math.min(room, 0);
  if (delta) panel.scrollTop = Math.max(0, panel.scrollTop + delta);
}

function createPromptLayout(field, panel, full, nextFrame) {
  let revision = 0;
  let pending;
  function scheduleMeasure(callback) {
    if (!pending) nextFrame(() => {
      const measure = pending;
      pending = null;
      measure();
    });
    pending = callback;
  }
  return function fit(height, font, reveal = false, host, recheck = true) {
    const id = ++revision;
    if (!height || !field.style) return;
    const value = field.value || "";
    const min = minimumHeight(height);
    // Keep the final blank line measurable, including immediately after Enter.
    const text = value + "\u200b";
    if (full.textContent !== text) full.textContent = text;
    if (!value) {
      field.style.height = min + "px";
      field.scrollTop = 0;
      return;
    }
    // Let UXP lay out the new text and any relocated tool first. Never collapse
    // the focused native control to measure it (this can shift the panel).
    scheduleMeasure(() => {
      if (id !== revision || field.value !== value) return;
      const outerWidth = field.clientWidth || panel.clientWidth - 24;
      if (!(outerWidth > 0)) return;
      const width = Math.max(1, outerWidth - 22);
      const content = textHeight(full, value, width, font);
      const overflow = field.scrollHeight > field.clientHeight + 2 ? field.scrollHeight + 4 : 0;
      const limit = heightLimit(panel, field, host, height, min);
      let target = Math.min(limit, Math.ceil(Math.max(min, content + 18, overflow)));
      if (field.style.height !== target + "px") field.style.height = target + "px";
      function finish() {
        if (id !== revision || field.value !== value) return;
        if (target < limit && field.scrollTop > 0 && field.scrollHeight <= field.clientHeight + 2) field.scrollTop = 0;
        if (reveal) revealField(panel, field, target, font);
      }
      nextFrame(() => {
        if (id !== revision || field.value !== value) return;
        // An outer scrollbar can narrow the field and rewrap the text.
        if (recheck && field.clientWidth && field.clientWidth !== outerWidth) return fit(height, font, reveal, host, false);
        // Reconcile any extra native line wrapping after the new height settles.
        if (target < limit && field.scrollHeight > field.clientHeight + 2 && field.scrollHeight + 4 > target) {
          target = Math.min(limit, Math.ceil(field.scrollHeight + 4));
          field.style.height = target + "px";
          return nextFrame(finish);
        }
        finish();
      });
    });
  };
}

module.exports = { createPromptLayout };
