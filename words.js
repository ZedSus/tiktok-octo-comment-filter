'use strict';

(() => {
  const input = document.getElementById('word-input');
  const addButton = document.getElementById('add');
  const list = document.getElementById('word-list');
  const count = document.getElementById('count');
  const status = document.getElementById('status');
  const closeButton = document.getElementById('close');

  let words = [];
  let ready = false;

  function setStatus(message, isError) {
    status.textContent = message;
    status.classList.toggle('error', Boolean(isError));
  }

  function normalize(value) {
    return String(value == null ? '' : value).normalize('NFC').trim();
  }

  function render() {
    list.replaceChildren();
    count.textContent = String(words.length);

    if (!words.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = 'Список пуст. Добавьте первое слово выше.';
      list.appendChild(empty);
      return;
    }

    for (const word of words) {
      const chip = document.createElement('div');
      chip.className = 'word-chip';

      const text = document.createElement('span');
      text.className = 'word-chip-text';
      text.textContent = word;

      const remove = document.createElement('button');
      remove.className = 'remove-button';
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', 'Удалить слово: ' + word);
      remove.addEventListener('click', () => {
        window.octoPanel.postMessage({ type: 'remove-word', word });
        setStatus('Сохраняем изменения…', false);
      });

      chip.append(text, remove);
      list.appendChild(chip);
    }
  }

  function addCurrentWord() {
    if (!ready) return;
    const word = normalize(input.value);
    if (!word) {
      input.focus();
      return;
    }
    window.octoPanel.postMessage({ type: 'add-word', word });
    input.value = '';
    input.focus();
    setStatus('Сохраняем изменения…', false);
  }

  addButton.addEventListener('click', addCurrentWord);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addCurrentWord();
    }
  });
  closeButton.addEventListener('click', () => window.octoPanel.window.close());

  window.octoPanel.onMessage((data) => {
    if (!data || typeof data !== 'object') return;
    if (data.type === 'state' && Array.isArray(data.words)) {
      words = data.words.map(normalize).filter(Boolean);
      ready = true;
      input.disabled = false;
      addButton.disabled = false;
      render();
      setStatus('Список обновлён', false);
    }
  });

  window.octoPanel.postMessage({ type: 'ready' });
})();
