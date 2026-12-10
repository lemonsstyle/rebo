const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function section(start, end) {
  const source = fs.readFileSync(require.resolve('../content.js'), 'utf8');
  return source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
}

function harness() {
  const context = vm.createContext({
    URL,
    window: { location: { origin: 'https://weibo.com', href: 'https://weibo.com/' } },
    getVideoMedia: () => null
  });
  vm.runInContext(
    [
      section('  function getPictureUrl(', '  function getPictureUrls('),
      section('  function getSafeLinkHref(', '  function getFirstSafeLinkHref('),
      section('  function getArticleMedia(', '  function formatCount(')
    ].join('\n'),
    context
  );
  return context;
}

function makeCard(hasCover) {
  return {
    querySelector: (selector) => (hasCover && selector === '.weibo-grid-reader__article-cover' ? {} : null),
    append() {}
  };
}

function mediaHarness({ video = null, pictures = null, article = null, external = null } = {}) {
  const context = vm.createContext({
    URL,
    window: { location: { origin: 'https://weibo.com', href: 'https://weibo.com/' } },
    getPictureUrls: () => [],
    createVideoMedia: () => video,
    createDetailPictures: () => pictures || { media: null, rail: null, isImage: false },
    createArticleMedia: () => article,
    createExternalLinkMedia: () => external,
    document: { createElement: () => ({ className: '', append() {} }) }
  });
  vm.runInContext(section('  function createDetailMedia(', '  function createDetailAuthorHeader('), context);
  return context;
}

// 2026-12 从微博 friendstimeline 真实抓取（id 5374689943750151）：
// page_info.type 是数字码 "24"，类型在 object_type/source_type；
// page_url 是 sinaweibo:// 深链，真实 https 地址在 url 参数里；
// page_title 是作者名，真正的标题在 content1。
const realArticleStatus = {
  idstr: '5374689943750151',
  page_info: {
    type: '24',
    page_id: '2309405374689941258750',
    object_type: 'article',
    page_desc: '',
    oid: 1648894531,
    page_title: '@ 馮偉文 ',
    page_pic: 'https://wx2.sinaimg.cn/large/62482243gy1ijvr4cstwcj20zi0k075y.jpg',
    page_url: 'sinaweibo://articlebrowser?object_id=1022%3A2309405374689941258750&url=https%3A%2F%2Fweibo.com%2Fttarticle%2Fx%2Fm%2Fshow%23%2Fid%3D2309405374689941258750%26_wb_client_%3D1&extparam=lmid--5374689943750151',
    object_id: '1022:2309405374689941258750',
    content1: '小米手表 6 体验：不是奢华腕表，而是生态腕表',
    content2: '',
    content3: '馮偉文',
    source_type: 'article',
    pic_info: {
      pic_big: {
        height: '333',
        url: 'https://wx2.sinaimg.cn/large/62482243gy1ijvr4cstwcj20zi0k075y.jpg',
        width: '592'
      }
    }
  }
};

test('real article page_info renders a card with content1 title and unwrapped https url', () => {
  const h = harness();
  const article = h.getArticleMedia(realArticleStatus);
  assert.ok(article, '应当识别出文章卡片');
  assert.equal(article.title, '小米手表 6 体验：不是奢华腕表，而是生态腕表');
  assert.ok(article.url.startsWith('https://weibo.com/ttarticle'), `应解包为 https 地址，得到 ${article.url}`);
  assert.ok(article.url.includes('2309405374689941258750'));
  assert.equal(article.cover, 'https://wx2.sinaimg.cn/large/62482243gy1ijvr4cstwcj20zi0k075y.jpg');
});

test('legacy article shape with https page_url and page_title keeps working', () => {
  const h = harness();
  const article = h.getArticleMedia({
    page_info: {
      type: '1208',
      object_type: 'article',
      page_url: 'https://weibo.com/ttarticle/p/show?id=123',
      page_title: '旧版标题',
      page_pic: 'https://wx2.sinaimg.cn/large/old.jpg'
    }
  });
  assert.ok(article);
  assert.equal(article.title, '旧版标题');
  assert.equal(article.url, 'https://weibo.com/ttarticle/p/show?id=123');
  assert.equal(article.cover, 'https://wx2.sinaimg.cn/large/old.jpg');
});

test('object_type alone identifies articles even when type is a numeric code', () => {
  const h = harness();
  const article = h.getArticleMedia({
    page_info: {
      type: '24',
      object_type: 'article',
      page_url: 'sinaweibo://articlebrowser?url=' + encodeURIComponent('https://weibo.com/ttarticle/p/show?id=9'),
      content1: '标题'
    }
  });
  assert.ok(article);
  assert.equal(article.title, '标题');
});

test('non-article page_info produces no article card', () => {
  const h = harness();
  assert.equal(h.getArticleMedia({}), null);
  assert.equal(h.getArticleMedia({ page_info: { type: '1208', page_url: 'https://weibo.com/somepage', page_title: 'X' } }), null);
  assert.equal(h.getArticleMedia({ page_info: { object_type: 'article' } }), null, '无可用链接时不产出卡片');
});

test('sinaweibo deep links unwrap for external link cards too', () => {
  const h = harness();
  const external = h.getExternalLinkMedia({
    page_info: {
      type: '24',
      object_type: 'webpage',
      page_url: 'sinaweibo://browser?url=' + encodeURIComponent('https://example.com/page'),
      page_title: '外部页面',
      page_pic: 'https://wx2.sinaimg.cn/large/pic.jpg'
    }
  });
  assert.ok(external);
  assert.equal(external.url, 'https://example.com/page');
  assert.equal(external.label, '网页链接');
  assert.equal(external.title, '外部页面');
});

test('detail media marks covered article cards as hero media', () => {
  const article = makeCard(true);
  const result = mediaHarness({ article }).createDetailMedia({});
  assert.equal(result.media, article);
  assert.equal(result.isHero, true);
  assert.equal(result.isImage, false);
});

test('detail media never drops a standalone external link card', () => {
  const external = makeCard(true);
  const result = mediaHarness({ external }).createDetailMedia({});
  assert.equal(result.media, external);
  assert.equal(result.isHero, true);
});

test('article cards without a cover stay compact (no hero)', () => {
  const article = makeCard(false);
  const result = mediaHarness({ article }).createDetailMedia({});
  assert.equal(result.media, article);
  assert.equal(result.isHero, false);
});

test('multi-item media stacks keep the compact card layout', () => {
  const article = makeCard(true);
  const result = mediaHarness({ video: {}, article }).createDetailMedia({});
  assert.equal(result.isHero, undefined);
  assert.ok(result.media);
  assert.equal(result.media.className, 'weibo-grid-reader__detail-media-stack');
});
