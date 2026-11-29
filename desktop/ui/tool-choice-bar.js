'use strict';
// Render verified package data using local elements. The package supplies no executable markup.
window.quickgenChoiceBar = function mountChoiceBar(row, options, choose, signal) {
  const buttons = [];
  const keys = new Map();
  for (const option of options) {
    const {field, value, label, key} = option;
    if (typeof label !== 'string' || !label.length || label.length > 40) throw Error('工具选项名称无效');
    const button = document.createElement('button');
    button.type = 'button';
    if (field === 'color' && /^#[0-9a-f]{6}$/i.test(value) && /^[0-9]$/.test(key) && !keys.has(key)) {
      button.className = 'ink-swatch';
      button.style.setProperty('--swatch', value);
      const number = document.createElement('span');
      number.textContent = key;
      button.append(number);
      button.title = label + ' · ' + key;
      keys.set(key, option);
    } else if (field === 'width' && Number.isInteger(value) && value > 0 && value <= 16) {
      const line = document.createElement('i');
      line.style.height = value + 'px';
      button.append(line);
      button.title = label;
    } else {
      throw Error('工具选项格式无效');
    }
    button.dataset[field] = String(value);
    button.setAttribute('aria-label', button.title);
    button.addEventListener('click', () => choose(option), {signal});
    buttons.push({button, field, value});
  }
  row.replaceChildren(...buttons.map(item => item.button));
  signal.addEventListener('abort', () => { row.replaceChildren(); row.hidden = true; }, {once:true});
  return {
    select(values) {
      for (const {button, field, value} of buttons) button.setAttribute('aria-pressed', String(values[field] === value));
    },
    key(key) { const option = keys.get(key); if (!signal.aborted && option) choose(option); }
  };
};
