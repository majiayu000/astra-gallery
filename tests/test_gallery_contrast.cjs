const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const {resolve} = require('node:path');
const css = readFileSync(resolve(__dirname, '../public/style.css'), 'utf8');
const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
function prop(selector, key, fallback) {
  let value = fallback;
  for (const [, group, body] of blocks) {
    if (!group.split(',').some(s => s.trim() === selector)) continue;
    for (const decl of body.split(';')) {
      const i = decl.indexOf(':');
      if (decl.slice(0, i).trim() === key) value = decl.slice(i + 1).trim();
    }
  }
  return value;
}
function channels(value) {
  const v = /^var\((--[\w-]+)\)$/.exec(value);
  if (v) return channels(prop(':root', v[1]));
  assert.match(value, /^#[0-9a-f]{6}$/i);
  return [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16) / 255);
}
function light(rgb) {
  const lin = rgb.map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  return lin[0] * .2126 + lin[1] * .7152 + lin[2] * .0722;
}
const paper = prop('body', 'background');
const pressed = '.quick button[aria-pressed=true]';
const attention = '.attention-line';
for (const [name, selector, fg, bg] of [
  ['filter count', '.quick button span', prop('body','color'), paper],
  ['pressed filter count', '.quick button span', prop(pressed,'color'), prop(pressed,'background')],
  ['result attention', attention, prop('.resource p','color'), paper],
  ['hovered result attention', attention, prop('.resource p','color'), prop('.resource:hover','background')],
  ['secondary feature attention', attention, prop(attention,'color'), prop('.feature-card','background')],
]) test(name + ' has 4.5:1 normal text contrast', () => {
  const b = channels(bg), ink = channels(fg), a = Number(prop(selector, 'opacity', '1'));
  const f = ink.map((c, i) => a * c + (1 - a) * b[i]);
  const ratio = (light(b) + .05) / (light(f) + .05);
  assert.ok(ratio >= 4.5, name + ': ' + ratio.toFixed(3) + ':1');
});
