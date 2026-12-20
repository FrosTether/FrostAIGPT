"use strict";
const field = document.getElementById("contact");
const link = document.getElementById("open");
const draft = document.getElementById("draft");
const notice = document.getElementById("status");
function update() {
  const url = field.value.trim();
  const valid = /^https:\/\/signal\.me\/#eu\/[A-Za-z0-9_-]{32,128}$/.test(url);
  link.hidden = !valid;
  if (valid) link.href = url;
  else link.removeAttribute("href");
  notice.textContent = url && !valid ? "Check the Signal username link." : "";
}
if (location.hash) {
  field.value = "https://signal.me/" + location.hash;
  history.replaceState(null, "", "/amber");
}
update();
field.oninput = update;
draft.oninput = () => { notice.textContent = ""; };
document.getElementById("copy").onclick = async () => {
  if (!draft.value.trim()) return draft.focus();
  try {
    await navigator.clipboard.writeText(draft.value);
    notice.textContent = "Copied. Paste into Signal and review before sending.";
  } catch {
    draft.select();
    notice.textContent = "Copy the selected text manually.";
  }
};
document.getElementById("clear").onclick = () => {
  field.value = draft.value = "";
  update();
};
