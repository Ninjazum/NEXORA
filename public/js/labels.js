// Every field gets a name for screen readers, and a click on its caption focuses it. The screens write
// <div class="field"><label>…</label><input></div>, so the caption is linked here in one place.
const CONTROL = "input:not([type=hidden]), select, textarea";
let next = 0;

function link(root) {
  for (const control of root.querySelectorAll(CONTROL)) {
    if (control.hasAttribute("aria-label") || [...(control.labels || [])].some((l) => l.textContent.trim())) continue;
    if (control.type === "checkbox") {
      // a switch in the corner of a card or a table row is named after the card or the row
      const name = control.closest("tr")?.cells[0]?.textContent || control.closest(".panel, .item, header")?.querySelector("h2, h3, b")?.textContent;
      if (name?.trim()) control.setAttribute("aria-label", name.trim().slice(0, 120));
      continue;
    }
    const caption = control.closest(".field")?.querySelector("label:not([for])");
    if (caption && !caption.contains(control) && caption.textContent.trim()) {
      control.id ||= `field-${++next}`;
      caption.htmlFor = control.id;
    } else {
      const name = control.placeholder || control.title || control.previousElementSibling?.textContent.trim();
      if (name) control.setAttribute("aria-label", name.slice(0, 120));
    }
  }
}

export function labelFields(root) {
  link(root);
  let waiting = false;
  new MutationObserver(() => {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(() => { waiting = false; link(root); });
  }).observe(root, { childList: true, subtree: true });
}
