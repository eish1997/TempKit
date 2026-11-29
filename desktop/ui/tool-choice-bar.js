'use strict';
// Render verified package data using local elements. The package supplies no executable markup.
window.quickgenChoiceBar = function mountChoiceBar(row, options, choose, signal) {
  const buttons = [];
  const keys = new Map();
  let widthControl = null, dragging = false, savedWidth = 3;
  const paintWidth = value => {
    widthControl.input.value = String(value);
    widthControl.input.setAttribute('aria-valuetext', value + ' 像素');
    widthControl.element.title = '线宽 ' + value + ' · 滚轮调整';
    widthControl.element.style.setProperty('--width-fraction', String((value - 1) / 31));
  };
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
      if (!widthControl) {
        const element = document.createElement('label');
        element.className = 'tool-width-slider';
        const track = document.createElement('span');
        track.className = 'tool-width-wedge';
        track.setAttribute('aria-hidden', 'true');
        const input = document.createElement('input');
        input.type = 'range'; input.min = '1'; input.max = '32'; input.step = '1';
        input.setAttribute('aria-label', '画笔线宽');
        element.append(track, input);
        widthControl = {element, input};
        paintWidth(savedWidth);
        const pointWidth = event => {
          const rect = input.getBoundingClientRect();
          if (rect.width > 10) paintWidth(Math.round(1 + 31 * Math.max(0, Math.min(1, (event.clientX - rect.left - 5) / (rect.width - 10)))));
        };
        input.addEventListener('pointerdown', event => {
          if (event.button !== 0) return;
          event.preventDefault(); input.focus(); dragging = true;
          input.setPointerCapture?.(event.pointerId); pointWidth(event);
        }, {signal});
        input.addEventListener('pointermove', event => { if (dragging) pointWidth(event); }, {signal});
        input.addEventListener('input', () => paintWidth(Number(input.value)), {signal});
        input.addEventListener('change', () => {
          dragging = false;
          choose({field:'width', value:Number(input.value), label:'线宽'});
        }, {signal});
        input.addEventListener('pointerup', event => {
          if (!dragging) return;
          pointWidth(event); dragging = false;
          if (input.hasPointerCapture?.(event.pointerId)) input.releasePointerCapture(event.pointerId);
          choose({field:'width', value:Number(input.value), label:'线宽'});
        }, {signal});
        input.addEventListener('lostpointercapture', () => { if (dragging) { dragging = false; paintWidth(savedWidth); } }, {signal});
        input.addEventListener('pointercancel', () => { dragging = false; paintWidth(savedWidth); }, {signal});
        input.addEventListener('blur', () => { dragging = false; paintWidth(savedWidth); }, {signal});
      }
      continue;
    } else {
      throw Error('工具选项格式无效');
    }
    button.dataset[field] = String(value);
    button.setAttribute('aria-label', button.title);
    button.addEventListener('click', () => choose(option), {signal});
    buttons.push({button, field, value});
  }
  row.replaceChildren(...buttons.map(item => item.button), ...(widthControl ? [widthControl.element] : []));
  signal.addEventListener('abort', () => { row.replaceChildren(); row.hidden = true; }, {once:true});
  return {
    select(values) {
      for (const {button, field, value} of buttons) button.setAttribute('aria-pressed', String(values[field] === value));
      if (widthControl) { savedWidth = values.width; if (!dragging) paintWidth(savedWidth); }
    },
    key(key) { const option = keys.get(key); if (!signal.aborted && option) choose(option); }
  };
};
