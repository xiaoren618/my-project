/**
 * 文本编码识别、章节切分、DOCX/PDF 解析、TTS 净化替换与 M4B 元数据/章节解析
 */

import { readZip } from './zip.js';

/** 自动探测 UTF-16 LE/BE、UTF-8 BOM、严格 UTF-8，否则回退 GB18030 */
export function decodeTextBuffer(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

export function splitLargeText(text, baseTitle) {
  const paragraphs = text.split(/\n+/).filter((p) => p.trim());
  const parts = [];
  let acc = [];
  let len = 0;

  for (const p of paragraphs) {
    acc.push(p);
    len += p.length;
    if (len >= 2400) {
      parts.push({
        title: `${baseTitle} (${parts.length + 1})`,
        content: acc.join('\n')
      });
      acc = [];
      len = 0;
    }
  }
  if (acc.length) {
    parts.push({
      title: parts.length ? `${baseTitle} (${parts.length + 1})` : baseTitle,
      content: acc.join('\n')
    });
  }
  return parts;
}

export function parseTextIntoChapters(rawText, fallbackTitle = '正文') {
  const text = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!text) return [{ title: fallbackTitle, content: '' }];

  const lines = text.split('\n');
  const headingRegex = /^(?:#{1,3}\s+.+|第[零一二三四五六七八九十百千万0-9]+[章回节卷集部篇](?:[：:\s].*)?|Chapter\s+\d+(?:[：:.\s].*)?)$/i;

  const chapters = [];
  let currentTitle = null;
  let buffer = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (headingRegex.test(trimmed) && trimmed.length <= 60) {
      if (buffer.join('\n').trim()) {
        chapters.push({
          title: currentTitle || '序章',
          content: buffer.join('\n').trim()
        });
      }
      currentTitle = trimmed.replace(/^#{1,3}\s+/, '');
      buffer = [];
    } else {
      buffer.push(line);
    }
  }

  if (buffer.join('\n').trim()) {
    chapters.push({
      title: currentTitle || fallbackTitle,
      content: buffer.join('\n').trim()
    });
  }

  if (chapters.length === 1 && chapters[0].content.length > 3200) {
    return splitLargeText(chapters[0].content, chapters[0].title);
  }

  return chapters.length ? chapters : [{ title: fallbackTitle, content: text }];
}

export function splitIntoParagraphsAndSentences(text) {
  const paragraphs = String(text || '').split(/\n+/).filter((p) => p.trim());
  const allSentences = [];
  const structured = [];

  for (const para of paragraphs) {
    const rawPieces = para.match(/[^。！？.!?\n]+[。！？.!?\n”"’']*/g) || [para];
    const cleanPieces = [];
    for (const raw of rawPieces) {
      const s = raw.trim();
      if (!s) continue;
      if (!/[\u4e00-\u9fa5a-zA-Z0-9]/.test(s) && cleanPieces.length) {
        cleanPieces[cleanPieces.length - 1] += s;
      } else {
        cleanPieces.push(s);
      }
    }
    const indices = [];
    for (const piece of cleanPieces) {
      indices.push(allSentences.length);
      allSentences.push(piece);
    }
    structured.push({ indices, pieces: cleanPieces });
  }

  return { allSentences, structured };
}

function normalizeForTitleCompare(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[\s·•—\-–_:：.。!！?？,，、""''《》【】\[\]()（）]/g, '');
}

export function buildChapterSpeechData(chapter) {
  const { allSentences, structured } = splitIntoParagraphsAndSentences(chapter?.content || '');
  const titleText = String(chapter?.title || '').trim();
  const normTitle = normalizeForTitleCompare(titleText);
  const firstNorm = allSentences.length ? normalizeForTitleCompare(allSentences[0]) : '';
  const shouldPrependTitle =
    Boolean(titleText) &&
    Boolean(normTitle) &&
    (!firstNorm || (firstNorm !== normTitle && !firstNorm.startsWith(normTitle)));

  if (!shouldPrependTitle) {
    return {
      allSentences,
      structured,
      hasTitleSentence: false,
      titleText
    };
  }

  return {
    allSentences: [titleText, ...allSentences],
    structured: structured.map((para) => ({
      indices: para.indices.map((i) => i + 1),
      pieces: para.pieces
    })),
    hasTitleSentence: true,
    titleText
  };
}

function decodeXmlEntities(str) {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, '&');
}

/** 解析 DOCX（纯 ZIP + XML，兼容浏览器与 Node） */
export async function parseDocx(buffer, fallbackTitle = 'DOCX 文档') {
  const zip = await readZip(buffer);
  if (!zip.has('word/document.xml')) {
    throw new Error('无效的 DOCX 文件（缺少 word/document.xml）');
  }
  const xml = await zip.text('word/document.xml');
  const paraBlocks = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g) || [];
  const chapters = [];
  let currentTitle = null;
  let currentParas = [];

  for (const pXml of paraBlocks) {
    const styleMatch = /<w:pStyle[^>]*w:val="([^"]+)"/i.exec(pXml);
    const styleVal = styleMatch ? styleMatch[1] : '';
    const isHeading = /^(Heading[123]|1|2|Title|标题\s*[123]?|Subtitle)$/i.test(styleVal);

    const texts = [];
    const tRegex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
    let m;
    while ((m = tRegex.exec(pXml)) !== null) {
      texts.push(decodeXmlEntities(m[1]));
    }
    const line = texts.join('').trim();
    if (!line) continue;

    if (isHeading && line.length <= 80) {
      if (currentParas.length) {
        chapters.push({
          title: currentTitle || fallbackTitle,
          content: currentParas.join('\n')
        });
        currentParas = [];
      }
      currentTitle = line;
    } else {
      currentParas.push(line);
    }
  }

  if (currentParas.length) {
    chapters.push({
      title: currentTitle || fallbackTitle,
      content: currentParas.join('\n')
    });
  }

  if (!chapters.length) {
    throw new Error('未能从 DOCX 中提取到正文');
  }

  if (chapters.length === 1 && chapters[0].content.length > 3200) {
    return {
      title: fallbackTitle,
      author: 'DOCX 导入',
      chapters: splitLargeText(chapters[0].content, chapters[0].title)
    };
  }

  return {
    title: fallbackTitle,
    author: 'DOCX 导入',
    chapters
  };
}

/** 按需加载 PDF.js 提取文本（仅在用户导入 PDF 时触发外部加载） */
export async function parsePdf(file) {
  let pdfjsLib;
  try {
    pdfjsLib = await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs');
    if (pdfjsLib.GlobalWorkerOptions) {
      pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';
    }
  } catch {
    throw new Error('无法加载 PDF 解析组件（请检查网络连接，或转为 EPUB/TXT 导入）');
  }

  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await pdfjsLib.getDocument({ data }).promise;
  const pageTexts = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const tc = await page.getTextContent();
    const text = tc.items.map((it) => (it.str || '') + (it.hasEOL ? '\n' : ' ')).join('').trim();
    if (text) pageTexts.push(text);
  }
  const fullText = pageTexts.join('\n\n').trim();
  if (fullText.length < 30) {
    throw new Error('该 PDF 几乎无可选文本（可能为扫描图片版），建议先 OCR 或下载 EPUB');
  }
  const title = file.name.replace(/\.pdf$/i, '');
  return {
    title,
    author: 'PDF 导入',
    chapters: parseTextIntoChapters(fullText, title)
  };
}

export const DEFAULT_CLEANUP_CONFIG = {
  skipUrls: true,
  skipFootnotes: true,
  skipDecorators: true,
  rules: []
};

/** 仅作用于送入 TTS 的朗读文本净化与发音替换（不改展示原文） */
export function applyTtsCleanupRules(text, config = DEFAULT_CLEANUP_CONFIG) {
  let out = String(text || '');
  const cfg = { ...DEFAULT_CLEANUP_CONFIG, ...(config || {}) };

  if (cfg.skipUrls) {
    out = out.replace(/https?:\/\/[^\s)）\]】>"'，。！？；]+/gi, ' ');
  }
  if (cfg.skipFootnotes) {
    out = out.replace(/\[\d{1,3}\]/g, '');
    out = out.replace(/（注\s*\d*[^）]{0,20}）/g, '');
    out = out.replace(/\(注\s*\d*[^)]{0,20}\)/g, '');
  }
  if (cfg.skipDecorators) {
    out = out.replace(/[=\-*_~—–]{3,}/g, ' ');
    out = out.replace(/[★☆◆◇■□●○▲△▼▽※]{2,}/g, ' ');
  }

  if (Array.isArray(cfg.rules)) {
    for (const rule of cfg.rules) {
      if (!rule || rule.enabled === false || !rule.pattern) continue;
      const replacement = typeof rule.replacement === 'string' ? rule.replacement : '';
      try {
        if (rule.isRegex) {
          const re = new RegExp(rule.pattern, 'g');
          out = out.replace(re, replacement);
        } else {
          out = out.split(rule.pattern).join(replacement);
        }
      } catch {
        // 忽略非法正则，避免中断朗读
      }
    }
  }

  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

function uint8ToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/** 解析 MP4 / M4B 的 moov/udta/chpl 章节与 ilst 元数据/封面 */
export function parseM4bMetadata(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder('utf-8');
  const result = { title: '', author: '', coverDataUrl: '', chapters: [] };

  function readBoxes(start, end) {
    const boxes = [];
    let off = start;
    while (off + 8 <= end) {
      let size = view.getUint32(off, false);
      const type = String.fromCharCode(
        bytes[off + 4],
        bytes[off + 5],
        bytes[off + 6],
        bytes[off + 7]
      );
      let headerSize = 8;
      if (size === 1) {
        if (off + 16 > end) break;
        const hi = view.getUint32(off + 8, false);
        const lo = view.getUint32(off + 12, false);
        size = hi * 0x100000000 + lo;
        headerSize = 16;
      } else if (size === 0) {
        size = end - off;
      }
      if (size < headerSize || off + size > end) break;
      boxes.push({ type, start: off + headerSize, end: off + size });
      off += size;
    }
    return boxes;
  }

  function parseChpl(start, end) {
    // FullBox: version(1) + flags(3) + reserved(1 if v1) + ... + count(1 in v0 / 4 in v1)
    if (start + 9 > end) return;
    const version = bytes[start];
    let p = start + 4;
    let count = 0;
    if (version === 1) {
      p += 1; // reserved byte
      if (p + 4 > end) return;
      count = view.getUint32(p, false);
      p += 4;
    } else {
      count = bytes[p];
      p += 1;
    }
    const chapters = [];
    for (let i = 0; i < count && p + 9 <= end; i++) {
      // timestamp in 100-nanosecond units (10_000 per ms)
      const hi = view.getUint32(p, false);
      const lo = view.getUint32(p + 4, false);
      const startSec = (hi * 0x100000000 + lo) / 10_000_000;
      const titleLen = bytes[p + 8];
      p += 9;
      if (p + titleLen > end) break;
      const title = dec.decode(bytes.subarray(p, p + titleLen)).trim() || `第 ${i + 1} 章`;
      p += titleLen;
      chapters.push({ title, startTime: Math.max(0, startSec) });
    }
    result.chapters = chapters;
  }

  function parseIlst(start, end) {
    for (const item of readBoxes(start, end)) {
      for (const dataBox of readBoxes(item.start, item.end)) {
        if (dataBox.type !== 'data' || dataBox.start + 8 > dataBox.end) continue;
        const dataType = view.getUint32(dataBox.start, false);
        const payload = bytes.subarray(dataBox.start + 8, dataBox.end);
        if (item.type === '\u00a9nam') {
          result.title = dec.decode(payload).trim();
        } else if (item.type === '\u00a9ART') {
          result.author = dec.decode(payload).trim();
        } else if (item.type === 'covr' && payload.byteLength > 0 && payload.byteLength <= 800 * 1024) {
          const mime = dataType === 14 ? 'image/png' : 'image/jpeg';
          result.coverDataUrl = `data:${mime};base64,${uint8ToBase64(payload)}`;
        }
      }
    }
  }

  const top = readBoxes(0, bytes.byteLength);
  const moov = top.find((b) => b.type === 'moov');
  if (!moov) return result;
  const udta = readBoxes(moov.start, moov.end).find((b) => b.type === 'udta');
  if (!udta) return result;

  for (const child of readBoxes(udta.start, udta.end)) {
    if (child.type === 'chpl') {
      parseChpl(child.start, child.end);
    } else if (child.type === 'meta' && child.start + 4 <= child.end) {
      const metaChildren = readBoxes(child.start + 4, child.end);
      const ilst = metaChildren.find((b) => b.type === 'ilst');
      if (ilst) parseIlst(ilst.start, ilst.end);
    }
  }

  return result;
}
