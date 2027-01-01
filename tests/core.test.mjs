import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyTtsCleanupRules,
  decodeTextBuffer,
  parseDocx,
  parseM4bMetadata,
  parseTextIntoChapters,
  splitIntoParagraphsAndSentences,
  buildChapterSpeechData
} from '../src/parser.js';
import { parseEpub } from '../src/epub.js';
import { buildBackupPayload, mergeBackupPayload } from '../src/sync.js';
import { encodePcmToWav, normalizeAudioBuffer } from '../src/audio-fx.js';

/** Helper: build a minimal valid uncompressed (method=0) ZIP ArrayBuffer */
function buildStoredZip(files) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [name, rawContent] of Object.entries(files)) {
    const nameBytes = enc.encode(name);
    const data = rawContent instanceof Uint8Array ? rawContent : enc.encode(rawContent);

    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true); // stored
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centralParts.length, true);
  ev.setUint16(10, centralParts.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out.buffer;
}

function makeBox(type, payload) {
  const bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  const out = new Uint8Array(8 + bytes.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, out.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(bytes, 8);
  return out;
}

function concatBytes(arr) {
  const total = arr.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arr) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

test('decodeTextBuffer handles UTF-8, BOM, UTF-16LE, and GB18030/GBK Chinese', () => {
  // UTF-8
  const utf8 = new TextEncoder().encode('你好世界 UTF-8');
  assert.equal(decodeTextBuffer(utf8), '你好世界 UTF-8');

  // UTF-8 BOM
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]);
  assert.equal(decodeTextBuffer(bom), '你好世界 UTF-8');

  // UTF-16 LE BOM ("中")
  const utf16le = new Uint8Array([0xff, 0xfe, 0x2d, 0x4e, 0x87, 0x65]);
  assert.equal(decodeTextBuffer(utf16le), '中文');

  // GBK/GB18030 for "中文" = C4 E3 -> 你, BA C3 -> 好
  const gbk = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]);
  assert.equal(decodeTextBuffer(gbk), '你好');
});

test('parseTextIntoChapters and splitIntoParagraphsAndSentences work cleanly', () => {
  const chapters = parseTextIntoChapters('第一章 开始\n第一句。第二句！\n第二章 结束\n第三句。', '默认');
  assert.equal(chapters.length, 2);
  assert.equal(chapters[0].title, '第一章 开始');
  assert.equal(chapters[1].title, '第二章 结束');

  const { allSentences, structured } = splitIntoParagraphsAndSentences('第一句。第二句！\n第三句？');
  assert.equal(allSentences.length, 3);
  assert.equal(structured.length, 2);
  assert.equal(allSentences[0], '第一句。');
});

test('buildChapterSpeechData prepends chapter title once and deduplicates existing heading', () => {
  const added = buildChapterSpeechData({
    title: '第一章 · 道可道',
    content: '道可道，非常道。名可名，非常名。'
  });
  assert.equal(added.hasTitleSentence, true);
  assert.equal(added.allSentences[0], '第一章 · 道可道');
  assert.equal(added.allSentences[1], '道可道，非常道。');
  assert.equal(added.structured[0].indices[0], 1);

  const deduped = buildChapterSpeechData({
    title: '第一章 · 道可道',
    content: '第一章 道可道\n道可道，非常道。'
  });
  assert.equal(deduped.hasTitleSentence, false);
  assert.equal(deduped.allSentences[0], '第一章 道可道');
  assert.equal(deduped.structured[0].indices[0], 0);
});

test('applyTtsCleanupRules filters noise, applies custom rules, and ignores bad regex', () => {
  const cleaned = applyTtsCleanupRules(
    '详情见 https://example.com/a?b=1 [12] === 银行（注1）行长说好。',
    {
      skipUrls: true,
      skipFootnotes: true,
      skipDecorators: true,
      rules: [
        { enabled: true, pattern: '行长', replacement: '航长', isRegex: false },
        { enabled: true, pattern: '[unclosed(', replacement: 'X', isRegex: true }
      ]
    }
  );
  assert.ok(!cleaned.includes('https://'));
  assert.ok(!cleaned.includes('[12]'));
  assert.ok(!cleaned.includes('==='));
  assert.ok(!cleaned.includes('注1'));
  assert.ok(cleaned.includes('航长说好。'));
});

test('parseDocx extracts chapters using Heading styles', async () => {
  const docXml = `<?xml version="1.0" encoding="UTF-8"?>
  <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 总纲</w:t></w:r></w:p>
      <w:p><w:r><w:t>道可道，非常道。&amp;名可名。</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第二章 实践</w:t></w:r></w:p>
      <w:p><w:r><w:t>上善若水。</w:t></w:r></w:p>
    </w:body>
  </w:document>`;
  const zip = buildStoredZip({ 'word/document.xml': docXml });
  const parsed = await parseDocx(zip, '测试文档');
  assert.equal(parsed.chapters.length, 2);
  assert.equal(parsed.chapters[0].title, '第一章 总纲');
  assert.ok(parsed.chapters[0].content.includes('&名可名。'));
  assert.equal(parsed.chapters[1].title, '第二章 实践');
});

test('parseEpub reads EPUB 2 toc.ncx, EPUB 3 nav.xhtml, and cover image', async () => {
  const coverBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const epubZip = buildStoredZip({
    'META-INF/container.xml': `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
    'OEBPS/content.opf': `<?xml version="1.0"?>
      <package>
        <metadata>
          <dc:title>墨韵测试书</dc:title>
          <dc:creator>测试作者</dc:creator>
          <meta name="cover" content="cover-img"/>
        </metadata>
        <manifest>
          <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
          <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
          <item id="cover-img" href="cover.png" media-type="image/png" properties="cover-image"/>
          <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
          <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
        </manifest>
        <spine toc="ncx">
          <itemref idref="ch1"/>
          <itemref idref="ch2"/>
        </spine>
      </package>`,
    'OEBPS/nav.xhtml': `<nav epub:type="toc"><ol><li><a href="ch1.xhtml">真实目录第一章</a></li></ol></nav>`,
    'OEBPS/toc.ncx': `<ncx><navMap><navPoint><navLabel><text>NCX第二章</text></navLabel><content src="ch2.xhtml"/></navPoint></navMap></ncx>`,
    'OEBPS/cover.png': coverBytes,
    'OEBPS/ch1.xhtml': `<html><body><p>这是第一章的正文内容，足够超过二十个字符以便被正确提取出来。</p></body></html>`,
    'OEBPS/ch2.xhtml': `<html><body><p>这是第二章的正文内容，同样足够超过二十个字符以便被正确提取出来。</p></body></html>`
  });

  const parsed = await parseEpub({ name: 'test.epub', arrayBuffer: async () => epubZip });
  assert.equal(parsed.title, '墨韵测试书');
  assert.equal(parsed.author, '测试作者');
  assert.ok(parsed.coverDataUrl.startsWith('data:image/png;base64,'));
  assert.equal(parsed.chapters.length, 2);
  assert.equal(parsed.chapters[0].title, '真实目录第一章');
  assert.equal(parsed.chapters[1].title, 'NCX第二章');
});

test('parseM4bMetadata extracts Nero chpl chapters and ilst metadata', () => {
  const enc = new TextEncoder();
  // chpl v0: version(1)+flags(3)+count(1)+entry1(8B ts + 1B len + text)
  const title1 = enc.encode('序幕');
  const title2 = enc.encode('第一章');
  const chplPayload = new Uint8Array(5 + 9 + title1.length + 9 + title2.length);
  const cv = new DataView(chplPayload.buffer);
  chplPayload[4] = 2; // count
  let p = 5;
  cv.setUint32(p, 0, false);
  cv.setUint32(p + 4, 0, false); // 0s
  chplPayload[p + 8] = title1.length;
  p += 9;
  chplPayload.set(title1, p);
  p += title1.length;
  const ts10s = 10 * 10_000_000;
  cv.setUint32(p, 0, false);
  cv.setUint32(p + 4, ts10s, false); // 10s
  chplPayload[p + 8] = title2.length;
  p += 9;
  chplPayload.set(title2, p);

  const namData = concatBytes([new Uint8Array([0, 0, 0, 1, 0, 0, 0, 0]), enc.encode('有声测试')]);
  const ilst = makeBox('ilst', makeBox('\u00a9nam', makeBox('data', namData)));
  const meta = makeBox('meta', concatBytes([new Uint8Array(4), ilst]));
  const moov = makeBox('moov', makeBox('udta', concatBytes([makeBox('chpl', chplPayload), meta])));

  const parsed = parseM4bMetadata(moov.buffer);
  assert.equal(parsed.title, '有声测试');
  assert.equal(parsed.chapters.length, 2);
  assert.equal(parsed.chapters[0].title, '序幕');
  assert.equal(parsed.chapters[0].startTime, 0);
  assert.equal(parsed.chapters[1].title, '第一章');
  assert.equal(parsed.chapters[1].startTime, 10);
});

test('buildBackupPayload strips secrets and mergeBackupPayload merges progress/bookmarks', () => {
  const backup = buildBackupPayload(
    [{ id: 'b1', title: 'Book 1', type: 'tts', progress: { chapterIndex: 1, sentenceIndex: 5, updatedAt: 200 }, bookmarks: [{ chapterIndex: 1, sentenceIndex: 5, snippet: 'remote' }], chapters: [{ title: 'c1', content: 'hi' }] }],
    { theme: 'dark', fishApiKey: 'secret-fish', geminiApiKey: 'secret-gem', appAccessToken: 'tok', webdavPassword: 'pwd' }
  );
  assert.equal(backup.settings.fishApiKey, undefined);
  assert.equal(backup.settings.geminiApiKey, undefined);
  assert.equal(backup.settings.appAccessToken, undefined);
  assert.equal(backup.settings.webdavPassword, undefined);
  assert.equal(backup.settings.theme, 'dark');

  const merged = mergeBackupPayload(
    [
      { id: 'b1', title: 'Book 1', type: 'tts', progress: { chapterIndex: 0, sentenceIndex: 1, updatedAt: 100 }, bookmarks: [{ chapterIndex: 0, sentenceIndex: 1, snippet: 'local' }], chapters: [{ title: 'c1', content: 'hi' }] },
      { id: 'b2', title: 'Local Only', type: 'tts', progress: { chapterIndex: 0, updatedAt: 50 }, bookmarks: [], chapters: [] }
    ],
    backup
  );
  assert.equal(merged.books.length, 2);
  const b1 = merged.books.find((b) => b.id === 'b1');
  assert.equal(b1.progress.sentenceIndex, 5);
  assert.equal(b1.bookmarks.length, 2);
});

test('encodePcmToWav produces valid RIFF WAVE header and expected byte size', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1.0]);
  const wav = encodePcmToWav([samples], 24000);
  assert.equal(wav.byteLength, 44 + 4 * 2);
  const dv = new DataView(wav);
  assert.equal(String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)), 'RIFF');
  assert.equal(String.fromCharCode(dv.getUint8(8), dv.getUint8(9), dv.getUint8(10), dv.getUint8(11)), 'WAVE');
  assert.equal(dv.getUint32(24, true), 24000);
  assert.equal(dv.getUint16(34, true), 16);
});

test('normalizeAudioBuffer lifts quiet audio (-27.5 dBFS) toward target without clipping', () => {
  const len = 4000;
  const quiet = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    quiet[i] = 0.06 * Math.sin((2 * Math.PI * 440 * i) / 24000); // RMS ~0.0424 (-27.45 dBFS)
  }
  const fakeBuffer = {
    numberOfChannels: 1,
    getChannelData: () => quiet
  };
  const gain = normalizeAudioBuffer(fakeBuffer, 0.15, 4.5);
  assert.ok(gain > 3.0 && gain <= 4.5, `expected gain 3..4.5, got ${gain}`);
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < len; i++) {
    sumSq += quiet[i] * quiet[i];
    peak = Math.max(peak, Math.abs(quiet[i]));
  }
  const newRms = Math.sqrt(sumSq / len);
  assert.ok(newRms > 0.13 && newRms < 0.17, `expected RMS ~0.15, got ${newRms}`);
  assert.ok(peak <= 0.98, `expected no clipping, got peak ${peak}`);
});
