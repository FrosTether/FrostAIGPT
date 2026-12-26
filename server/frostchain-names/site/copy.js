for (const button of document.querySelectorAll('[data-copy]')) {
  const label = button.textContent;
  button.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(document.getElementById(button.dataset.copy).textContent); button.textContent = 'Copied'; }
    catch { button.textContent = 'Press and hold the text to copy it'; }
    setTimeout(() => { button.textContent = label; }, 2500);
  });
}
