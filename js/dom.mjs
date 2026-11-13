// The whole interface is built from these few helpers; there is no framework.
export const $ = id => document.getElementById(id);

// Plain keys are properties; `role` and hyphenated keys (aria-*) are attributes.
export function h(tag, {style = {}, dataset, ...props} = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'role' || key.includes('-')) node.setAttribute(key, value);
    else node[key] = value;
  }
  for (const [key, value] of Object.entries(style)) {
    if (key.startsWith('--')) node.style.setProperty(key, value);
    else node.style[key] = value;
  }
  Object.assign(node.dataset, dataset);
  node.append(...children);
  return node;
}

const SVG = 'http://www.w3.org/2000/svg';
export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg'), use = document.createElementNS(SVG, 'use');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

// A segmented control is a group of buttons carrying data-value.
export function press(group, value) {
  for (const button of group.children) button.setAttribute('aria-pressed', String(button.dataset.value === String(value)));
}
export function onChoose(group, choose) {
  group.onclick = event => {
    const button = event.target.closest('button');
    if (button) choose(button.dataset.value);
  };
}

// Tabs follow the ARIA pattern: one tab stop, arrows wrap, Home and End jump.
export function selectTab(list, selected) {
  for (const tab of list.children) {
    tab.setAttribute('aria-selected', String(tab === selected));
    tab.tabIndex = tab === selected ? 0 : -1;
  }
}
export function bindTabs(list, show) {
  const tabs = [...list.children];
  tabs.forEach((tab, i) => {
    tab.onclick = () => show(tab);
    tab.onkeydown = event => {
      const next = {ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: -1}[event.key];
      if (next === undefined) return;
      event.preventDefault();
      const target = tabs.at(next % tabs.length);
      target.click();
      target.focus();
    };
  });
}
