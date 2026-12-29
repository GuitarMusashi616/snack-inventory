// History: who changed what, with undo and redo.
import { app } from './api.js';
import { h } from './dom.js';
import { closeButton, openPanel, sheet, step } from './panels.js';

const time = at => new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function openHistory() {
  openPanel(() => {
    const { history, canUndo, canRedo } = app.state;
    const button = (name, text, label) => h('button', {
      type: 'button', class: 'btn', 'data-key': `${name}-here`, disabled: !label, 'aria-label': label ? `${text}: ${label}` : text, onclick: () => step(name),
    }, text);
    return sheet('panel', 'History', history.length
      ? h('ul', { class: 'lines' }, history.map(entry => h('li', { class: entry.undone && 'undone' },
        h('span', {}, entry.label), h('span', {}, `${entry.undone ? 'Undone' : entry.who === 'claude' ? 'Claude' : 'You'}`, h('small', {}, time(entry.at))))))
      : h('p', {}, 'Nothing has happened yet. Changes by you and Claude will show here.'),
    [h('div', { class: 'two' }, button('undo', 'Undo last', canUndo), button('redo', 'Redo', canRedo)), closeButton()]);
  });
}
