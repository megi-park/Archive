// Sticky quick memo: saving sends the memo to Archive (빠른 메모). Closing with text saves it too.
const title = document.getElementById("title");
const body = document.getElementById("body");
const status = document.getElementById("status");
let saved = false;

async function saveAndClose() {
  const memo = { title: title.value.trim(), body: body.value.trim() };
  if (!saved && (memo.title || memo.body)) {
    saved = await window.sticky.save(memo);
    if (!saved) {
      status.textContent = "저장하지 못했습니다. Archive가 실행 중인지 확인하세요.";
      return;
    }
  }
  window.sticky.close();
}

document.getElementById("save").addEventListener("click", saveAndClose);
document.getElementById("close").addEventListener("click", saveAndClose);
document.getElementById("list").addEventListener("click", async () => {
  await saveAndClose();
  window.sticky.openList();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") { event.preventDefault(); saveAndClose(); }
  else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); saveAndClose(); }
  else if (event.key === "Enter" && event.target === title) { event.preventDefault(); body.focus(); }
});
title.focus();
