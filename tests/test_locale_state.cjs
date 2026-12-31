const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(process.env.ASTRA_APP_JS || path.join(root, 'public/app.js'), 'utf8');
const translations = Object.fromEntries(['zh', 'en'].map(code =>
  [code, JSON.parse(fs.readFileSync(path.join(root, 'public/i18n', code + '.json'), 'utf8'))]));

// Inert source-level adapters: no browser, network, real storage, or media loading.
function harness({ query = '', saved = null, navigatorLanguage = 'en', storageThrows = false, catalogResponse } = {}) {
  const selectors = new Map();
  class Element {
    constructor(tag = 'div') { this.tagName = tag.toUpperCase(); this.children = []; this.attributes = {}; this.dataset = {}; this.value = ''; this.disabled = false; }
    set id(value) { this._id = value; selectors.set('#' + value, this); }
    get id() { return this._id; }
    set textContent(value) { this.children = []; this.text = String(value); }
    get textContent() { return (this.text || '') + this.children.map(child => child.textContent).join(''); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.text = ''; this.children = children; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    addEventListener() {}
    querySelector(tag) { return this.querySelectorAll(tag)[0] || null; }
    querySelectorAll(tag) { return this.children.flatMap(child => [child, ...child.querySelectorAll(tag)]).filter(child => child.tagName === tag.toUpperCase()); }
    focus() { document.activeElement = this; }
    showModal() { this.open = true; }
    close() { this.open = false; }
  }
  const allSelectors = ['#lang-toggle', '#github-link', '#submit-link', '#search', '#live-filter', '#live-count', '#cost-filter', '#reset', '#categories', '#featured-section', '#featured', '#results-title', '#result-grid', '#more', '#close-detail', '#detail', '#detail-body', '#total', 'meta[name="description"]', '.edition', '.eyebrow', '.intro h1', '.intro p', '.catalog-number > span', '.search-region', '.quick > span', '#featured-section .section-heading h2', '#featured-section .section-heading .quiet', '.results .section-heading .quiet', '.dialog-top > span'];
  allSelectors.forEach(selector => selectors.set(selector, new Element(selector === '#lang-toggle' ? 'button' : 'div')));
  const reading = Object.keys(translations.en).filter(key => key.startsWith('reading')).map(key => {
    const element = new Element(); element.dataset.reading = key; return element;
  });
  const footer = [new Element(), new Element(), new Element()];
  const document = {
    documentElement: { lang: 'zh-CN' }, title: '', activeElement: { tagName: 'BODY' },
    querySelector: selector => selectors.get(selector) || null,
    querySelectorAll: selector => selector === '[data-reading]' ? reading : selector === 'footer > span' ? footer : [],
    createElement: tag => new Element(tag),
    createTextNode: text => { const node = new Element('#text'); node.textContent = text; return node; },
    addEventListener() {},
  };
  let current = new URL('https://example.test/astra-gallery/' + query);
  const location = { get href() { return current.href; }, get search() { return current.search; } };
  const writes = [], requests = [], pending = [], errors = [];
  let deferTranslations = false;
  const response = data => ({ ok: true, json: async () => data });
  const entries = [{ id: 'macos-27-simulator', category: 'coding-agent', title: { en: 'Synthetic English title', zh: '合成中文标题' }, description: { en: 'Synthetic description', zh: '合成中文说明' }, author: 'Synthetic author', source_url: 'https://example.test/source' }];
  const sandbox = {
    URL, URLSearchParams, document, location, navigator: { language: navigatorLanguage },
    localStorage: {
      getItem() { if (storageThrows) throw new Error('Synthetic unavailable storage'); return saved; },
      setItem(key, value) { if (storageThrows) throw new Error('Synthetic unavailable storage'); saved = value; },
    },
    history: { replaceState(state, title, url) { current = new URL(url); writes.push(current.href); } },
    console: { error: error => errors.push(String(error)) },
    fetch: async url => {
      requests.push(url);
      if (url === './entries.json') return catalogResponse ? catalogResponse(entries) : response({ entries });
      const match = /^\.\/i18n\/(zh|en)\.json$/.exec(url);
      assert.ok(match, 'Unexpected request: ' + url);
      if (!deferTranslations) return response(translations[match[1]]);
      return new Promise((resolve, reject) => pending.push({ code: match[1], resolve: () => resolve(response(translations[match[1]])), reject, httpError: () => resolve({ ok: false, status: 503 }), badJson: () => resolve({ ok: true, json: async () => { throw new Error('Synthetic JSON error'); } }) }));
    },
  };
  const context = vm.createContext(sandbox);
  const ready = vm.runInContext(source, context, { timeout: 1000, filename: 'public/app.js' });
  function state() {
    return {
      url: current.href, saved, lang: document.documentElement.lang, title: document.title,
      description: selectors.get('meta[name="description"]').attributes.content,
      toggle: selectors.get('#lang-toggle').textContent,
      search: selectors.get('#search').placeholder,
      reading: reading.map(element => element.textContent),
      cards: selectors.get('#result-grid').textContent,
      featured: selectors.get('#featured').textContent,
    };
  }
  return { ready, state, requests, pending, errors, writes, selectors, context,
    defer() { deferTranslations = true; },
    click() { return selectors.get('#lang-toggle').onclick(); },
  };
}

function assertLocale(app, code, { stored = true } = {}) {
  const state = app.state(), expected = translations[code];
  assert.equal(new URL(state.url).searchParams.get('lang'), code);
  if (stored) assert.equal(state.saved, code);
  assert.equal(state.lang, code === 'zh' ? 'zh-CN' : 'en');
  assert.equal(state.title, expected.documentTitle);
  assert.equal(state.description, expected.metaDescription);
  assert.equal(state.toggle, expected.langToggle);
  assert.equal(state.search, expected.searchPlaceholder);
  assert.deepEqual(state.reading, Object.keys(translations.en).filter(key => key.startsWith('reading')).map(key => expected[key]));
  const title = code === 'en' ? 'Synthetic English title' : '合成中文标题';
  assert.ok(state.cards.includes(title));
  assert.ok(state.featured.includes(title));
}

test('initial URL, saved preference, and browser fallback select a consistent locale', async () => {
  const cases = [
    [{ query: '?lang=en&source=test#reading-notes', saved: 'zh', navigatorLanguage: 'zh-CN' }, 'en'],
    [{ query: '?lang=zh&source=test#reading-notes', saved: 'en' }, 'zh'],
    [{ saved: 'en', navigatorLanguage: 'zh-CN' }, 'en'],
    [{ saved: 'zh', navigatorLanguage: 'en' }, 'zh'],
    [{ navigatorLanguage: 'zh-CN' }, 'zh'], [{ navigatorLanguage: 'fr-FR' }, 'en'],
    [{ query: '?lang=invalid', saved: 'zh' }, 'zh'],
    [{ query: '?lang=EN-us', saved: 'zh' }, 'en'],
    [{ query: '?lang=zh-CN', saved: 'en' }, 'zh'],
    [{ query: '?lang=en', navigatorLanguage: 'zh-CN', storageThrows: true }, 'en'],
    [{ navigatorLanguage: 'zh-CN', storageThrows: true }, 'zh'],
  ];
  for (const [options, code] of cases) {
    const app = harness(options); await app.ready;
    assertLocale(app, code, { stored: !options.storageThrows });
    assert.equal(app.requests.length, 2);
    assert.equal(app.errors.length, 0);
    if (options.query?.includes('source=')) {
      assert.equal(new URL(app.state().url).searchParams.get('source'), 'test');
      assert.equal(new URL(app.state().url).hash, '#reading-notes');
    }
  }
});

test('sequential switches and reload/share URLs retain the selected locale', async () => {
  const app = harness({ query: '?lang=zh&source=test#reading-notes' }); await app.ready;
  for (const code of ['en', 'zh', 'en']) { await app.click(); assertLocale(app, code); }
  const u = new URL(app.state().url);
  assert.equal(u.searchParams.get('source'), 'test'); assert.equal(u.hash, '#reading-notes');
  const shared = harness({ query: u.search + u.hash, saved: 'zh', navigatorLanguage: 'zh-CN' });
  await shared.ready; assertLocale(shared, 'en');
  const saved = harness({ saved: app.state().saved, navigatorLanguage: 'zh-CN' });
  await saved.ready; assertLocale(saved, 'en');
});

test('a pending language request leaves the current locale intact and ignores repeat clicks', async () => {
  const app = harness({ query: '?lang=zh' }); await app.ready; app.defer();
  const before = app.state(), first = app.click();
  assert.deepEqual(app.state(), before);
  assert.equal(app.selectors.get('#lang-toggle').disabled, true);
  await app.click();
  assert.equal(app.pending.length, 1);
  app.pending[0].resolve(); await first;
  assertLocale(app, 'en'); assert.equal(app.selectors.get('#lang-toggle').disabled, false);
});

test('repeated clicks cannot leave late translations paired with another locale', async () => {
  const app = harness({ query: '?lang=zh' }); await app.ready; app.defer();
  const first = app.click(), second = app.click();
  // Unchanged code creates two requests. Resolve the latest first to expose the race.
  if (app.pending[1]) { app.pending[1].resolve(); await second; }
  app.pending[0].resolve(); await Promise.all([first, second]);
  assertLocale(app, new URL(app.state().url).searchParams.get('lang'));
});

for (const failure of ['reject', 'httpError', 'badJson']) {
  test('failed translation ' + failure + ' preserves state and permits a successful retry', async () => {
    const app = harness({ query: '?lang=zh' }); await app.ready; app.defer();
    const before = app.state(), first = app.click();
    if (failure === 'reject') app.pending[0].reject(new Error('Synthetic offline'));
    else app.pending[0][failure]();
    const error = await first.then(() => null, error => error);
    assert.deepEqual(app.state(), before); assert.equal(error, null);
    assert.equal(app.errors.length, 1);
    assert.equal(app.selectors.get('#lang-toggle').disabled, false);
    const retry = app.click(); app.pending[1].resolve(); await retry;
    assertLocale(app, 'en');
  });
}

module.exports = { harness, assertLocale };

test('activating a category keeps its button in the keyboard navigation order', async () => {
  for (const code of ['en', 'zh']) {
    const app = harness({ query: '?lang=' + code });
    await app.ready;
    const nav = app.selectors.get('#categories');
    const before = nav.querySelectorAll('button');
    assert.equal(before.length, 2);
    const [all, category] = before;

    category.onclick();
    const after = nav.querySelectorAll('button');
    assert.equal(after[0], all);
    assert.equal(after[1], category);
    assert.equal(all.attributes['aria-pressed'], 'false');
    assert.equal(category.attributes['aria-pressed'], 'true');

    all.onclick();
    assert.equal(nav.querySelectorAll('button')[0], all);
    assert.equal(all.attributes['aria-pressed'], 'true');
    assert.equal(category.attributes['aria-pressed'], 'false');
  }
});

for (const code of ['en', 'zh']) {
  test('cards and details distinguish reported zeros from unavailable counts (' + code + ')', async () => {
    const app = harness({ query: '?lang=' + code });
    await app.ready;
    const tr = translations[code];
    const date = tr.sigRecordedAt.replace('{date}', '2026-10-01');
    const views = n => n + ' ' + tr.sigViews;
    const likes = n => n + ' ' + tr.sigLikes;
    for (const [metrics, parts] of [
      [{ impressions: 18, likes: 0 }, [views(18), likes(0)]],
      [{ impressions: 0 }, [views(0)]],
      [{ impressions: null, likes: 0 }, [likes(0)]],
      [{ impressions: 0, likes: 0 }, [views(0), likes(0)]],
      [{ impressions: 18 }, [views(18)]],
      [{ likes: 3 }, [likes(3)]],
      [{}, []],
      [{ impressions: null, likes: -1 }, []],
    ]) {
      app.context.sampleMetrics = metrics;
      vm.runInContext("entries[0].attention = { metrics: sampleMetrics, fetched_at: '2026-10-01T00:00:00Z' }; featured(); render();", app.context);
      app.selectors.get('#result-grid').querySelector('button').onclick();
      const expected = parts.length ? [[...parts, date].join(' · ')] : [];
      for (const selector of ['#featured', '#result-grid', '#detail-body']) {
        const lines = app.selectors.get(selector).querySelectorAll('p')
          .filter(p => p.className === 'attention-line').map(p => p.textContent);
        assert.deepEqual(lines, expected, selector + ': ' + JSON.stringify(metrics));
      }
      app.selectors.get('#detail').close();
    }
  });
}

test('pending catalog stays loading during filtering and then displays the real result', async () => {
  let began, finish;
  const requested = new Promise(resolve => { began = resolve; });
  const app = harness({ query: '?lang=en', catalogResponse: entries => new Promise(resolve => {
    finish = () => resolve({ ok: true, json: async () => ({ entries }) });
    began();
  }) });
  await requested;
  const el = name => app.selectors.get(name);
  el('#search').value = 'Synthetic'; el('#search').oninput();
  assert.equal(el('#result-grid').textContent, translations.en.loading);
  assert.equal(el('#featured-section').hidden, true);
  assert.ok(!el('#results-title').textContent.includes('0 items'));
  await app.click();
  assert.equal(el('#result-grid').textContent, translations.zh.loading);
  el('#reset').onclick();
  assert.equal(el('#featured-section').hidden, true);
  finish(); await app.ready;
  assert.ok(el('#result-grid').textContent.includes('合成中文标题'));
  assert.equal(el('#featured-section').hidden, false);
});

for (const [name, catalogResponse, detail] of [
  ['HTTP', () => ({ ok: false, status: 503 }), tr => tr.loadRequestFailed.replace('{status}', '503')],
  ['bad shape', () => ({ ok: true, json: async () => ({}) }), tr => tr.loadBadFormat],
  ['offline', () => { throw new Error('Synthetic offline'); }, () => 'Synthetic offline'],
]) {
  test('catalog ' + name + ' failure survives filters, reset and a locale switch', async () => {
    const app = harness({ query: '?lang=en', catalogResponse }); await app.ready;
    const el = name => app.selectors.get(name);
    const check = tr => {
      assert.equal(el('#result-grid').textContent, tr.loadFailed.replace('{error}', detail(tr)));
      assert.equal(el('#featured-section').hidden, true);
      assert.ok(!el('#results-title').textContent.includes(tr.resultsCount.replace('{n}', '0')));
    };
    check(translations.en);
    el('#search').value = 'unseen'; el('#search').oninput(); check(translations.en);
    el('#live-filter').onclick(); check(translations.en);
    el('#cost-filter').onclick(); check(translations.en);
    el('#reset').onclick(); check(translations.en);
    await app.click(); check(translations.zh);
    assert.equal(app.requests.filter(url => url === './entries.json').length, 1);
  });
}

test('a successfully loaded empty catalog still reports zero results', async () => {
  const app = harness({ query: '?lang=en', catalogResponse: () => ({ ok: true, json: async () => ({ entries: [] }) }) });
  await app.ready;
  assert.equal(app.selectors.get('#result-grid').textContent, translations.en.empty);
  assert.ok(app.selectors.get('#results-title').textContent.includes('0 items'));
});

test('live count, badges, filter and detail links agree on usable demo addresses', async () => {
  const examples = [
    [null, null], ['   ', null], ['https://', null], ['mailto:demo@example.test', null],
    [true, null], [{}, null],
    ['https://example.test/demo', 'https://example.test/demo'],
    ['./demo', 'https://example.test/astra-gallery/demo'],
  ];
  for (const code of ['en', 'zh']) {
    const app = harness({ query: '?lang=' + code, catalogResponse: ([base]) => ({
      ok: true, json: async () => ({ entries: examples.map(([live_url], i) => ({
        ...base, id: 'case-' + i, title: 'Case ' + i, live_url,
      })) }),
    }) });
    await app.ready;
    const el = selector => app.selectors.get(selector);
    const cards = () => el('#result-grid').querySelectorAll('button');
    const expected = examples.filter(([, href]) => href);
    assert.equal(el('#total').textContent, String(examples.length));
    assert.equal(el('#live-count').textContent, String(expected.length));
    for (const [i, card] of cards().entries()) {
      const wanted = examples[i][1];
      assert.equal(card.querySelectorAll('span').some(span => span.className === 'badge-live'), Boolean(wanted));
      card.onclick();
      const liveLink = el('#detail-body').querySelectorAll('a').find(link => link.textContent === translations[code].openLive);
      assert.equal(liveLink?.href ?? null, wanted);
      el('#detail').close();
    }
    el('#live-filter').onclick();
    assert.deepEqual(cards().map(card => card.querySelector('h3').textContent),
      examples.flatMap(([, href], i) => href ? ['Case ' + i] : []));
    el('#reset').onclick();
    assert.equal(cards().length, examples.length);
  }
});

test('showing more cases moves focus to the first newly revealed card, including the final batch', async () => {
  for (const code of ['en', 'zh']) {
    for (const count of [13, 24, 25]) {
      const app = harness({ query: '?lang=' + code, catalogResponse: ([base]) => ({
        ok: true, json: async () => ({ entries: Array.from({ length: count }, (_, i) => ({
          ...base, id: 'case-' + i, title: 'Case ' + (i + 1),
        })) }),
      }) });
      await app.ready;
      const grid = app.selectors.get('#result-grid');
      const more = app.selectors.get('#more');
      const cards = () => grid.querySelectorAll('button');
      assert.equal(cards().length, 12);

      while (!more.hidden) {
        const previousCount = cards().length;
        more.focus();
        more.onclick();
        const revealed = cards();
        assert.equal(revealed.length, Math.min(previousCount + 12, count));
        assert.equal(app.context.document.activeElement, revealed[previousCount]);
        assert.equal(revealed[previousCount].querySelector('h3').textContent,
          'Case ' + (previousCount + 1));
        assert.equal(more.hidden, revealed.length === count);
      }
      assert.equal(cards().length, count);
    }
  }
});
