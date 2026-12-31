/**
 * 墨韵听书 (MoYun Audio) — iOS & macOS 跨端有声书与 TTS 听书引擎
 */

import { parseEpub } from './epub.js';

const DB_NAME = 'MoyunAudioDB';
const DB_VERSION = 1;
const STORE_BOOKS = 'books';
const STORE_BLOBS = 'audioBlobs';
const STORAGE_KEY_SETTINGS = 'moyun_settings_v1';

const COVER_PALETTES = [
  'linear-gradient(135deg, #c85a32, #8c3416)',
  'linear-gradient(135deg, #2b5876, #4e4376)',
  'linear-gradient(135deg, #2f6f5e, #1d463b)',
  'linear-gradient(135deg, #8b5e34, #5a3a1e)',
  'linear-gradient(135deg, #4b6cb7, #182848)',
  'linear-gradient(135deg, #9d4edd, #5a189a)'
];

const SAMPLE_BOOKS = [
  {
    id: 'sample-daodejing',
    title: '道德经（精选）',
    author: '老子',
    type: 'tts',
    coverStyle: COVER_PALETTES[0],
    createdAt: 1700000001000,
    progress: { chapterIndex: 0, sentenceIndex: 0, audioTime: 0 },
    bookmarks: [],
    chapters: [
      {
        title: '第一章 · 道可道',
        content:
          '道可道，非常道。名可名，非常名。无名天地之始，有名万物之母。故常无欲，以观其妙；常有欲，以观其徼。此两者，同出而异名，同谓之玄。玄之又玄，众妙之门。'
      },
      {
        title: '第八章 · 上善若水',
        content:
          '上善若水。水善利万物而不争，处众人之所恶，故几于道。居善地，心善渊，与善仁，言善信，正善治，事善能，动善时。夫唯不争，故无尤。'
      },
      {
        title: '第三十三章 · 知人者智',
        content:
          '知人者智，自知者明。胜人者有力，自胜者强。知足者富，强行者有志。不失其所者久，死而不亡者寿。'
      }
    ]
  },
  {
    id: 'sample-hongloumeng',
    title: '红楼梦（第一回节选）',
    author: '曹雪芹',
    type: 'tts',
    coverStyle: COVER_PALETTES[2],
    createdAt: 1700000002000,
    progress: { chapterIndex: 0, sentenceIndex: 0, audioTime: 0 },
    bookmarks: [],
    chapters: [
      {
        title: '第一回 · 甄士隐梦幻识通灵',
        content:
          '列位看官：你道此书从何而来？说起根由虽近荒唐，细按则深有趣味。待在下将此来历注明，方使阅者了然不惑。原来女娲氏炼石补天之时，于大荒山无稽崖练成高经十二丈、方经二十四丈顽石三万六千五百零一块。娲皇氏只用了三万六千五百块，只单单剩了一块未用，便弃在此山青埂峰下。谁知此石自经锻炼之后，灵性已通，因见众石俱得补天，独自己无材不堪入选，遂自怨自叹，日夜悲号惭愧。'
      }
    ]
  },
  {
    id: 'sample-little-prince',
    title: 'The Little Prince (Excerpt)',
    author: 'Antoine de Saint-Exupéry',
    type: 'tts',
    coverStyle: COVER_PALETTES[1],
    createdAt: 1700000003000,
    progress: { chapterIndex: 0, sentenceIndex: 0, audioTime: 0 },
    bookmarks: [],
    chapters: [
      {
        title: 'Chapter I · The Boa Constrictor',
        content:
          'Once when I was six years old I saw a magnificent picture in a book, called True Stories from Nature, about the primeval forest. It was a picture of a boa constrictor in the act of swallowing an animal. In the book it said: "Boa constrictors swallow their prey whole, without chewing it. After that they are not able to move, and they sleep through the six months that they need for digestion." I pondered deeply, then, over the adventures of the jungle. And after some work with a colored pencil I succeeded in making my first drawing.'
      }
    ]
  }
];

/* ==========================================================================
   IndexedDB Storage Layer
   ========================================================================== */

function openDatabase() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_BOOKS)) {
        db.createObjectStore(STORE_BOOKS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbGetAllBooks() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, 'readonly');
    const store = tx.objectStore(STORE_BOOKS);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function dbPutBook(book) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, 'readwrite');
    tx.objectStore(STORE_BOOKS).put(book);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbDeleteBook(book) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_BOOKS, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_BOOKS).delete(book.id);
    if (book.type === 'audio' && Array.isArray(book.chapters)) {
      book.chapters.forEach((ch) => {
        if (ch.blobKey) tx.objectStore(STORE_BLOBS).delete(ch.blobKey);
      });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbPutBlob(key, blob) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BLOBS, 'readwrite');
    tx.objectStore(STORE_BLOBS).put(blob, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbGetBlob(key) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BLOBS, 'readonly');
    const req = tx.objectStore(STORE_BLOBS).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

/* ==========================================================================
   Text & Chapter Parsing Utilities
   ========================================================================== */

function parseTextIntoChapters(rawText, fallbackTitle = '正文') {
  const text = rawText.replace(/\r\n/g, '\n').trim();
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

function splitLargeText(text, baseTitle) {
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

function splitIntoParagraphsAndSentences(text) {
  const paragraphs = text.split(/\n+/).filter((p) => p.trim());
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

function formatSeconds(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/* ==========================================================================
   Application State
   ========================================================================== */

const FREE_AI_TTS_ENDPOINT = 'https://moyun-tts-proxy-1071353872454.asia-south1.run.app/v1/audio/speech';
const CF_TTS_ENDPOINT = 'https://moyun-tts-cf-proxy.sy169856982.workers.dev/v1/audio/speech';
const FISH_TTS_ENDPOINT = CF_TTS_ENDPOINT || FREE_AI_TTS_ENDPOINT;
const GEMINI_TTS_ENDPOINT = CF_TTS_ENDPOINT;

const EN_MALE_VOICES = new Set([
  'en-US-GuyNeural',
  'en-US-AndrewNeural',
  'en-US-BrianNeural',
  'en-US-ChristopherNeural',
  'en-US-EricNeural',
  'en-GB-RyanNeural'
]);

const FREE_AI_VOICES = [
  { id: 'ai-free:zh-CN-XiaoxiaoNeural', voice: 'zh-CN-XiaoxiaoNeural', lang: 'zh', label: '晓晓 · 温暖女声（推荐听书）' },
  { id: 'ai-free:zh-CN-XiaoxiaoNeural#story', voice: 'zh-CN-XiaoxiaoNeural#story', lang: 'zh', label: '晓晓 · 温柔慢读（小说说书）' },
  { id: 'ai-free:zh-CN-XiaoxiaoNeural#sweet', voice: 'zh-CN-XiaoxiaoNeural#sweet', lang: 'zh', label: '晓晓 · 甜美少女音' },
  { id: 'ai-free:zh-CN-YunxiNeural', voice: 'zh-CN-YunxiNeural', lang: 'zh', label: '云希 · 阳光男声（小说旁白）' },
  { id: 'ai-free:zh-CN-YunxiNeural#deep', voice: 'zh-CN-YunxiNeural#deep', lang: 'zh', label: '云希 · 磁性低音（夜读男声）' },
  { id: 'ai-free:zh-CN-YunxiNeural#bright', voice: 'zh-CN-YunxiNeural#bright', lang: 'zh', label: '云希 · 清朗青年男声' },
  { id: 'ai-free:zh-CN-XiaoyiNeural', voice: 'zh-CN-XiaoyiNeural', lang: 'zh', label: '晓伊 · 知性女声' },
  { id: 'ai-free:zh-CN-XiaoyiNeural#radio', voice: 'zh-CN-XiaoyiNeural#radio', lang: 'zh', label: '晓伊 · 深夜电台女声' },
  { id: 'ai-free:zh-CN-YunjianNeural', voice: 'zh-CN-YunjianNeural', lang: 'zh', label: '云健 · 沉稳男声（历史/社科）' },
  { id: 'ai-free:zh-CN-YunjianNeural#epic', voice: 'zh-CN-YunjianNeural#epic', lang: 'zh', label: '云健 · 厚重播讲（武侠/史诗）' },
  { id: 'ai-free:zh-CN-YunyangNeural', voice: 'zh-CN-YunyangNeural', lang: 'zh', label: '云扬 · 专业播音男声' },
  { id: 'ai-free:zh-CN-YunyangNeural#news', voice: 'zh-CN-YunyangNeural#news', lang: 'zh', label: '云扬 · 干练速听（新闻/财经）' },
  { id: 'ai-free:zh-CN-YunxiaNeural', voice: 'zh-CN-YunxiaNeural', lang: 'zh', label: '云夏 · 少年男声' },
  { id: 'ai-free:zh-CN-YunxiaNeural#youth', voice: 'zh-CN-YunxiaNeural#youth', lang: 'zh', label: '云夏 · 活力童声/少年' },
  { id: 'ai-free:zh-HK-HiuGaaiNeural', voice: 'zh-HK-HiuGaaiNeural', lang: 'zh', label: '晓佳 · 粤语女声' },
  { id: 'ai-free:zh-HK-HiuMaanNeural', voice: 'zh-HK-HiuMaanNeural', lang: 'zh', label: '晓曼 · 粤语女声' },
  { id: 'ai-free:zh-HK-WanLungNeural', voice: 'zh-HK-WanLungNeural', lang: 'zh', label: '云龙 · 粤语男声' },
  { id: 'ai-free:zh-TW-HsiaoChenNeural', voice: 'zh-TW-HsiaoChenNeural', lang: 'zh', label: '晓臻 · 台湾女声' },
  { id: 'ai-free:zh-TW-YunJheNeural', voice: 'zh-TW-YunJheNeural', lang: 'zh', label: '云哲 · 台湾男声' },
  { id: 'ai-free:zh-TW-HsiaoYuNeural', voice: 'zh-TW-HsiaoYuNeural', lang: 'zh', label: '晓雨 · 台湾女声' },
  { id: 'ai-free:zh-CN-liaoning-XiaobeiNeural', voice: 'zh-CN-liaoning-XiaobeiNeural', lang: 'zh', label: '晓北 · 东北方言女声' },
  { id: 'ai-free:zh-CN-shaanxi-XiaoniNeural', voice: 'zh-CN-shaanxi-XiaoniNeural', lang: 'zh', label: '晓妮 · 陕西方言女声' },
  { id: 'ai-free:en-US-AvaMultilingualNeural', voice: 'en-US-AvaMultilingualNeural', lang: 'zh', label: 'Ava · 中英双语女声（最接近真人）' },
  { id: 'ai-free:en-US-AndrewMultilingualNeural', voice: 'en-US-AndrewMultilingualNeural', lang: 'zh', label: 'Andrew · 中英双语男声（最接近真人）' },
  { id: 'ai-free:en-US-EmmaMultilingualNeural', voice: 'en-US-EmmaMultilingualNeural', lang: 'zh', label: 'Emma · 中英双语女声' },
  { id: 'ai-free:en-US-BrianMultilingualNeural', voice: 'en-US-BrianMultilingualNeural', lang: 'zh', label: 'Brian · 中英双语男声' },
  { id: 'ai-free:en-AU-WilliamMultilingualNeural', voice: 'en-AU-WilliamMultilingualNeural', lang: 'zh', label: 'William · 澳洲双语男声' },
  { id: 'ai-free:en-US-AriaNeural', voice: 'en-US-AriaNeural', lang: 'en', label: 'Aria · 自然英文女声' },
  { id: 'ai-free:en-US-GuyNeural', voice: 'en-US-GuyNeural', lang: 'en', label: 'Guy · 沉稳英文男声' },
  { id: 'ai-free:en-US-AvaNeural', voice: 'en-US-AvaNeural', lang: 'en', label: 'Ava · 英文女声' },
  { id: 'ai-free:en-US-AndrewNeural', voice: 'en-US-AndrewNeural', lang: 'en', label: 'Andrew · 英文男声' },
  { id: 'ai-free:en-US-EmmaNeural', voice: 'en-US-EmmaNeural', lang: 'en', label: 'Emma · 英文女声' },
  { id: 'ai-free:en-US-BrianNeural', voice: 'en-US-BrianNeural', lang: 'en', label: 'Brian · 英文男声' },
  { id: 'ai-free:en-US-ChristopherNeural', voice: 'en-US-ChristopherNeural', lang: 'en', label: 'Christopher · 英文磁性男声' },
  { id: 'ai-free:en-US-EricNeural', voice: 'en-US-EricNeural', lang: 'en', label: 'Eric · 英文男声' },
  { id: 'ai-free:en-US-MichelleNeural', voice: 'en-US-MichelleNeural', lang: 'en', label: 'Michelle · 英文女声' },
  { id: 'ai-free:en-AU-NatashaNeural', voice: 'en-AU-NatashaNeural', lang: 'en', label: 'Natasha · 澳洲女声' },
  { id: 'ai-free:en-GB-RyanNeural', voice: 'en-GB-RyanNeural', lang: 'en', label: 'Ryan · 英式男声' },
  { id: 'ai-free:en-GB-LibbyNeural', voice: 'en-GB-LibbyNeural', lang: 'en', label: 'Libby · 英式女声' },
  { id: 'ai-free:en-GB-SoniaNeural', voice: 'en-GB-SoniaNeural', lang: 'en', label: 'Sonia · 英式女声' }
];

const FISH_AUDIO_VOICES = [
  { id: 'ai-free:fish:7f92f8afb8ec43bf81429cc1c9199cb1', voice: 'fish:7f92f8afb8ec43bf81429cc1c9199cb1', lang: 'zh', label: 'Fish · AD学姐（御姐舒缓女声）' },
  { id: 'ai-free:fish:59cb5986671546eaa6ca8ae6f29f6d22', voice: 'fish:59cb5986671546eaa6ca8ae6f29f6d22', lang: 'zh', label: 'Fish · 央视配音（沉稳纪录片）' },
  { id: 'ai-free:fish:dd43b30d04d9446a94ebe41f301229b5', voice: 'fish:dd43b30d04d9446a94ebe41f301229b5', lang: 'zh', label: 'Fish · 大气宣传片（浑厚男声）' },
  { id: 'ai-free:fish:fbe02f8306fc4d3d915e9871722a39d5', voice: 'fish:fbe02f8306fc4d3d915e9871722a39d5', lang: 'zh', label: 'Fish · 嘉岚 3.0（自然对话女声）' },
  { id: 'ai-free:fish:4f201abba2574feeae11e5ebf737859e', voice: 'fish:4f201abba2574feeae11e5ebf737859e', lang: 'zh', label: 'Fish · 王琨（专业解说男声）' },
  { id: 'ai-free:fish:54a5170264694bfc8e9ad98df7bd89c3', voice: 'fish:54a5170264694bfc8e9ad98df7bd89c3', lang: 'zh', label: 'Fish · 丁真（青年温和男声）' },
  { id: 'ai-free:fish:933563129e564b19a115bedd57b7406a', voice: 'fish:933563129e564b19a115bedd57b7406a', lang: 'en', label: 'Fish · Sarah（自然英文女声）' },
  { id: 'ai-free:fish:8ec9973300874562962bbcb300f82213', voice: 'fish:8ec9973300874562962bbcb300f82213', lang: 'en', label: 'Fish · Guyzo（磁性英文男声）' }
];

const GEMINI_AUDIO_VOICES = [
  { id: 'ai-free:gemini:Kore', voice: 'gemini:Kore', lang: 'zh', label: 'Gemini · Kore（知性坚定女声）' },
  { id: 'ai-free:gemini:Aoede', voice: 'gemini:Aoede', lang: 'zh', label: 'Gemini · Aoede（清新轻快女声）' },
  { id: 'ai-free:gemini:Leda', voice: 'gemini:Leda', lang: 'zh', label: 'Gemini · Leda（青春活力女声）' },
  { id: 'ai-free:gemini:Zephyr', voice: 'gemini:Zephyr', lang: 'zh', label: 'Gemini · Zephyr（明朗阳光女声）' },
  { id: 'ai-free:gemini:Puck', voice: 'gemini:Puck', lang: 'zh', label: 'Gemini · Puck（灵动青年男声）' },
  { id: 'ai-free:gemini:Charon', voice: 'gemini:Charon', lang: 'zh', label: 'Gemini · Charon（沉稳知性男声）' },
  { id: 'ai-free:gemini:Fenrir', voice: 'gemini:Fenrir', lang: 'zh', label: 'Gemini · Fenrir（磁性深沉男声）' },
  { id: 'ai-free:gemini:Orus', voice: 'gemini:Orus', lang: 'zh', label: 'Gemini · Orus（稳重播音男声）' }
];

const AI_LOCAL_PRESETS = [
  { id: 'ai-preset:zh-xiaoqing', label: 'AI 晓晴 · 知性女声（自然听书）', lang: 'zh', pitch: 1.03, rateScale: 0.96 },
  { id: 'ai-preset:zh-zimo', label: 'AI 子墨 · 温润男声（夜读旁白）', lang: 'zh', pitch: 0.92, rateScale: 0.94 },
  { id: 'ai-preset:zh-waner', label: 'AI 婉儿 · 故事说书（轻柔舒缓）', lang: 'zh', pitch: 1.05, rateScale: 0.90 },
  { id: 'ai-preset:zh-chenxi', label: 'AI 晨曦 · 活力朗读（高效速听）', lang: 'zh', pitch: 1.02, rateScale: 1.12 },
  { id: 'ai-preset:en-emily', label: 'AI Emily · 自然英文女声', lang: 'en', pitch: 1.04, rateScale: 0.98 },
  { id: 'ai-preset:en-daniel', label: 'AI Daniel · 沉稳英文男声', lang: 'en', pitch: 0.92, rateScale: 0.96 }
];

const state = {
  books: [],
  activeBookId: null,
  filter: 'all',
  isPlaying: false,
  ttsSessionId: 0,
  sentences: [],
  voices: [],
  selectedVoiceURI: '',
  fishApiKey: '',
  geminiApiKey: '',
  speed: 1.0,
  volume: 1.0,
  isMuted: false,
  fontSize: 19,
  theme: 'paper',
  listenSeconds: 0,
  sleepTimerMode: 0, // 0=off, >0 minutes, -1=end of chapter
  sleepTimerRemainingSec: 0,
  sleepIntervalId: null,
  audioEl: new Audio(),
  ttsAudioEl: new Audio(),
  ttsStreamAudioEl: new Audio(),
  keepAliveAudioEl: new Audio(),
  keepAliveUrl: null,
  audioCtx: null,
  ttsGainNode: null,
  ttsStreamDest: null,
  activeBufferSource: null,
  activeFishController: null,
  ttsPrefetchCache: new Map(),
  ttsInFlight: new Map(),
  loadedChapters: new Map(),
  maxLoadedChapterIdx: -1,
  chapterSentinelObserver: null,
  scrollSyncRaf: 0,
  scrollSaveTimer: null,
  geminiFallbackUntil: 0,
  currentObjectUrl: null
};

[state.audioEl, state.ttsAudioEl, state.ttsStreamAudioEl, state.keepAliveAudioEl].forEach((el) => {
  el.playsInline = true;
  el.setAttribute('playsinline', '');
  el.preload = 'auto';
});
state.keepAliveAudioEl.loop = true;
state.keepAliveAudioEl.volume = 0.02;

const SPEED_STEPS = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0];

/* ==========================================================================
   DOM References
   ========================================================================== */

const dom = {
  html: document.documentElement,
  metaThemeColor: document.getElementById('meta-theme-color'),
  bookList: document.getElementById('book-list'),
  libraryCount: document.getElementById('library-count'),
  totalListenTime: document.getElementById('total-listen-time'),
  headerStatusDot: document.getElementById('header-status-dot'),
  headerBookTitle: document.getElementById('header-book-title'),
  emptyState: document.getElementById('empty-state'),
  readerView: document.getElementById('reader-view'),
  playerDock: document.getElementById('player-dock'),
  activeBookType: document.getElementById('active-book-type'),
  activeBookAuthor: document.getElementById('active-book-author'),
  activeChapterTitle: document.getElementById('active-chapter-title'),
  fontControls: document.getElementById('font-controls'),
  readerContent: document.getElementById('reader-content'),
  audioStage: document.getElementById('audio-stage'),
  audioCoverArt: document.getElementById('audio-cover-art'),
  audioCoverInitials: document.getElementById('audio-cover-initials'),
  audioTrackTitle: document.getElementById('audio-track-title'),
  audioBookMeta: document.getElementById('audio-book-meta'),
  audioWaveform: document.getElementById('audio-waveform'),
  chapterList: document.getElementById('chapter-list'),
  bookmarkList: document.getElementById('bookmark-list'),
  seekSlider: document.getElementById('seek-slider'),
  progressCurrent: document.getElementById('progress-current'),
  progressTotal: document.getElementById('progress-total'),
  btnPlayPause: document.getElementById('btn-play-pause'),
  iconPlay: document.getElementById('icon-play'),
  iconPause: document.getElementById('icon-pause'),
  btnSpeed: document.getElementById('btn-speed'),
  btnTimer: document.getElementById('btn-timer'),
  timerLabel: document.getElementById('timer-label'),
  btnMute: document.getElementById('btn-mute'),
  iconVolOn: document.getElementById('icon-vol-on'),
  iconVolOff: document.getElementById('icon-vol-off'),
  volumeSlider: document.getElementById('volume-slider'),
  volumePct: document.getElementById('volume-pct'),
  readerScrollSentinel: document.getElementById('reader-scroll-sentinel'),
  voiceSelect: document.getElementById('voice-select'),
  btnFishKey: document.getElementById('btn-fish-key'),
  fishKeyModal: document.getElementById('fish-key-modal'),
  fishKeyInput: document.getElementById('fish-key-input'),
  sidebarLeft: document.getElementById('sidebar-left'),
  sidebarRight: document.getElementById('sidebar-right'),
  backdrop: document.getElementById('backdrop'),
  importModal: document.getElementById('import-modal'),
  timerModal: document.getElementById('timer-modal'),
  dropZone: document.getElementById('drop-zone'),
  fileInput: document.getElementById('file-input'),
  pasteTitle: document.getElementById('paste-title'),
  pasteAuthor: document.getElementById('paste-author'),
  pasteContent: document.getElementById('paste-content'),
  toast: document.getElementById('toast')
};

/* ==========================================================================
   Settings & Helpers
   ========================================================================== */

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.theme) state.theme = saved.theme;
    if (saved.speed) state.speed = saved.speed;
    if (saved.fontSize) state.fontSize = saved.fontSize;
    if (saved.selectedVoiceURI) state.selectedVoiceURI = saved.selectedVoiceURI;
    if (saved.fishApiKey) state.fishApiKey = saved.fishApiKey;
    if (saved.geminiApiKey) state.geminiApiKey = saved.geminiApiKey;
    if (saved.activeBookId) state.activeBookId = saved.activeBookId;
    if (typeof saved.listenSeconds === 'number') state.listenSeconds = saved.listenSeconds;
    if (typeof saved.volume === 'number') state.volume = saved.volume;
    if (typeof saved.selectedVoiceURI === 'string' && saved.selectedVoiceURI.startsWith('ai-cloud:')) state.selectedVoiceURI = '';
  } catch (_) {
    // Ignore malformed settings
  }
}

function saveSettings() {
  localStorage.setItem(
    STORAGE_KEY_SETTINGS,
    JSON.stringify({
      theme: state.theme,
      speed: state.speed,
      volume: state.volume,
      fontSize: state.fontSize,
      selectedVoiceURI: state.selectedVoiceURI,
      fishApiKey: state.fishApiKey,
      geminiApiKey: state.geminiApiKey,
      activeBookId: state.activeBookId,
      listenSeconds: state.listenSeconds
    })
  );
}

function applyVolume(vol, muted = state.isMuted) {
  state.volume = Math.max(0, Math.min(1, vol));
  state.isMuted = muted;
  const effective = state.isMuted ? 0 : state.volume;
  const pct = Math.round(effective * 100);
  state.audioEl.volume = effective;
  state.ttsAudioEl.volume = effective;
  if (state.ttsGainNode && state.audioCtx) {
    state.ttsGainNode.gain.setValueAtTime(effective, state.audioCtx.currentTime);
  }
  if (dom.volumeSlider) {
    dom.volumeSlider.value = String(pct);
    dom.volumeSlider.style.setProperty('--vol-pct', `${pct}%`);
  }
  if (dom.volumePct) dom.volumePct.textContent = `${pct}%`;
  if (dom.iconVolOn && dom.iconVolOff) {
    dom.iconVolOn.style.display = effective === 0 ? 'none' : 'block';
    dom.iconVolOff.style.display = effective === 0 ? 'block' : 'none';
  }
  saveSettings();
}

let toastTimer = null;
function showToast(message) {
  dom.toast.textContent = message;
  dom.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    dom.toast.hidden = true;
  }, 2400);
}

function applyTheme(theme) {
  state.theme = theme;
  dom.html.setAttribute('data-theme', theme);
  const themeColors = {
    paper: '#fbf8f1',
    parchment: '#f2e5cb',
    sage: '#e5efe4',
    sky: '#e8f1f8',
    light: '#ffffff',
    dark: '#181b20'
  };
  dom.metaThemeColor.setAttribute('content', themeColors[theme] || '#fbf8f1');
  document.querySelectorAll('.theme-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeChoice === theme);
  });
  saveSettings();
}

function applyFontSize(size) {
  state.fontSize = Math.max(14, Math.min(28, size));
  document.documentElement.style.setProperty('--reader-font-size', `${state.fontSize}px`);
  saveSettings();
}

function getActiveBook() {
  return state.books.find((b) => b.id === state.activeBookId) || null;
}

function updateListenStatsUI() {
  const mins = Math.floor(state.listenSeconds / 60);
  dom.totalListenTime.textContent = mins >= 60
    ? `${Math.floor(mins / 60)} 小时 ${mins % 60} 分钟`
    : `${mins} 分钟`;
}

/* ==========================================================================
   Voice Loading (Web Speech API)
   ========================================================================== */

function populateVoices() {
  const rawVoices = 'speechSynthesis' in window ? window.speechSynthesis.getVoices() : [];
  const normLang = (v) => (v.lang || '').toLowerCase().replace('_', '-');
  const isZh = (v) => normLang(v).startsWith('zh');
  const isEn = (v) => normLang(v).startsWith('en');

  // 只保留中文和英文系统音色
  const filtered = rawVoices.filter((v) => isZh(v) || isEn(v));

  const qualityScore = (v) => {
    const n = (v.name || '').toLowerCase();
    let s = 0;
    if (n.includes('natural') || n.includes('neural') || n.includes('online')) s += 3;
    if (n.includes('enhanced') || n.includes('premium') || n.includes('siri')) s += 2;
    if (normLang(v) === 'zh-cn') s += 1;
    return -s;
  };

  const zhVoices = filtered.filter(isZh).sort((a, b) => qualityScore(a) - qualityScore(b));
  const enVoices = filtered.filter(isEn).sort((a, b) => qualityScore(a) - qualityScore(b));

  state.voices = [...zhVoices, ...enVoices];
  dom.voiceSelect.innerHTML = '';

  const defaultOpt = document.createElement('option');
  defaultOpt.value = '';
  defaultOpt.textContent = '自动匹配 · 优先 Gemini 3.8（Kore）';
  dom.voiceSelect.appendChild(defaultOpt);

  // 0. Gemini 3.8 原生 AI 音色（优先推荐，中英双语免 Key）
  const geminiGroup = document.createElement('optgroup');
  geminiGroup.label = '✨ Gemini 3.8 原生 AI 音色（推荐 · 中英双语）';
  GEMINI_AUDIO_VOICES.forEach((gv) => {
    const opt = document.createElement('option');
    opt.value = gv.id;
    opt.textContent = gv.label;
    if (gv.id === state.selectedVoiceURI) opt.selected = true;
    geminiGroup.appendChild(opt);
  });
  dom.voiceSelect.appendChild(geminiGroup);

  // 0.5 免费真人 AI 音色（免 API Key，云端直连）
  const zhAiGroup = document.createElement('optgroup');
  zhAiGroup.label = '🎙️ 中文真人 AI 音色（免 Key 即用）';
  const enAiGroup = document.createElement('optgroup');
  enAiGroup.label = '🌐 英文真人 AI 音色（免 Key 即用）';
  FREE_AI_VOICES.forEach((fv) => {
    const opt = document.createElement('option');
    opt.value = fv.id;
    opt.textContent = fv.label;
    if (fv.id === state.selectedVoiceURI) opt.selected = true;
    (fv.lang === 'zh' ? zhAiGroup : enAiGroup).appendChild(opt);
  });
  dom.voiceSelect.appendChild(zhAiGroup);
  dom.voiceSelect.appendChild(enAiGroup);

  // 0.6 Fish Audio 真人音色
  const fishGroup = document.createElement('optgroup');
  fishGroup.label = '🐟 Fish Audio 真人音色';
  FISH_AUDIO_VOICES.forEach((fv) => {
    const opt = document.createElement('option');
    opt.value = fv.id;
    opt.textContent = fv.label;
    if (fv.id === state.selectedVoiceURI) opt.selected = true;
    fishGroup.appendChild(opt);
  });
  dom.voiceSelect.appendChild(fishGroup);
  updateFishKeyBtn();

  // 1. 本地 AI 风格调校音色（离线可用）
  const aiPresetGroup = document.createElement('optgroup');
  aiPresetGroup.label = '✨ AI 风格音色（本地即用）';
  AI_LOCAL_PRESETS.forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.label;
    if (p.id === state.selectedVoiceURI) opt.selected = true;
    aiPresetGroup.appendChild(opt);
  });
  dom.voiceSelect.appendChild(aiPresetGroup);

  // 3. 系统中文音色
  if (zhVoices.length) {
    const zhGroup = document.createElement('optgroup');
    zhGroup.label = `中文系统音色 (${zhVoices.length})`;
    zhVoices.forEach((v) => {
      const opt = document.createElement('option');
      opt.value = v.voiceURI;
      opt.textContent = `${v.name} (${v.lang})`;
      if (v.voiceURI === state.selectedVoiceURI) opt.selected = true;
      zhGroup.appendChild(opt);
    });
    dom.voiceSelect.appendChild(zhGroup);
  }

  // 4. 系统英文音色
  if (enVoices.length) {
    const enGroup = document.createElement('optgroup');
    enGroup.label = `英文系统音色 (${enVoices.length})`;
    enVoices.forEach((v) => {
      const opt = document.createElement('option');
      opt.value = v.voiceURI;
      opt.textContent = `${v.name} (${v.lang})`;
      if (v.voiceURI === state.selectedVoiceURI) opt.selected = true;
      enGroup.appendChild(opt);
    });
    dom.voiceSelect.appendChild(enGroup);
  }
}

/* ==========================================================================
   Library Rendering & Book Selection
   ========================================================================== */

function renderLibrary() {
  const filtered = state.books.filter((b) =>
    state.filter === 'all' ? true : b.type === state.filter
  );
  dom.libraryCount.textContent = `${state.books.length} 本`;
  dom.bookList.innerHTML = '';

  filtered
    .sort((a, b) => b.createdAt - a.createdAt)
    .forEach((book) => {
      const btn = document.createElement('div');
      btn.className = `book-item ${book.id === state.activeBookId ? 'active' : ''}`;
      btn.setAttribute('role', 'button');
      btn.setAttribute('tabindex', '0');

      const cover = document.createElement('div');
      cover.className = 'book-cover';
      cover.style.background = book.coverStyle || COVER_PALETTES[0];
      cover.textContent = (book.title || '书').trim().charAt(0).toUpperCase();

      const info = document.createElement('div');
      info.className = 'book-info';

      const name = document.createElement('div');
      name.className = 'book-name';
      name.textContent = book.title;

      const meta = document.createElement('div');
      meta.className = 'book-meta';
      const chIdx = (book.progress?.chapterIndex || 0) + 1;
      const totalCh = book.chapters.length;
      meta.textContent = `${book.type === 'audio' ? '有声音频' : '文本听书'} · ${chIdx}/${totalCh} 章`;

      info.appendChild(name);
      info.appendChild(meta);

      const delBtn = document.createElement('button');
      delBtn.className = 'book-delete';
      delBtn.title = '移除书籍';
      delBtn.setAttribute('aria-label', `移除 ${book.title}`);
      delBtn.innerHTML =
        '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>';

      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await removeBook(book.id);
      });

      btn.addEventListener('click', () => {
        selectBook(book.id);
        closeMobileDrawers();
      });

      btn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectBook(book.id);
        }
      });

      btn.appendChild(cover);
      btn.appendChild(info);
      btn.appendChild(delBtn);
      dom.bookList.appendChild(btn);
    });
}

async function selectBook(bookId, autoPlay = false) {
  stopPlayback();
  state.activeBookId = bookId;
  saveSettings();
  renderLibrary();

  const book = getActiveBook();
  if (!book) {
    dom.emptyState.hidden = false;
    dom.readerView.hidden = true;
    dom.playerDock.hidden = true;
    dom.headerBookTitle.textContent = '选择一本书开始聆听';
    return;
  }

  dom.emptyState.hidden = true;
  dom.readerView.hidden = false;
  dom.playerDock.hidden = false;

  const chIdx = Math.min(book.progress?.chapterIndex || 0, book.chapters.length - 1);
  book.progress = book.progress || { chapterIndex: 0, sentenceIndex: 0, audioTime: 0 };
  book.progress.chapterIndex = chIdx;

  dom.headerBookTitle.textContent = book.title;
  dom.activeBookType.textContent = book.type === 'audio' ? '有声音频' : '文本听书';
  dom.activeBookAuthor.textContent = book.author || '未知作者';

  renderChapters(book);
  renderBookmarks(book);
  await loadChapter(book, chIdx, autoPlay);
}

function renderChapters(book) {
  dom.chapterList.innerHTML = '';
  const activeIdx = book.progress?.chapterIndex || 0;
  book.chapters.forEach((ch, idx) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.className = `chapter-item ${idx === activeIdx ? 'active' : ''}`;
    btn.textContent = ch.title;
    btn.addEventListener('click', () => {
      jumpToChapter(idx, state.isPlaying);
      closeMobileDrawers();
    });
    li.appendChild(btn);
    dom.chapterList.appendChild(li);
  });
}

function renderBookmarks(book) {
  dom.bookmarkList.innerHTML = '';
  const list = book.bookmarks || [];
  if (!list.length) {
    const empty = document.createElement('p');
    empty.className = 'hint-text';
    empty.style.padding = '12px';
    empty.textContent = '暂无书签，点击阅读页上的“添加书签”即可记录当前位置。';
    dom.bookmarkList.appendChild(empty);
    return;
  }

  list.forEach((bm, idx) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.className = 'bookmark-item';

    const textWrap = document.createElement('div');
    textWrap.style.flex = '1';
    textWrap.style.minWidth = '0';

    const snippet = document.createElement('div');
    snippet.className = 'bookmark-snippet';
    snippet.textContent = bm.snippet;

    const meta = document.createElement('div');
    meta.className = 'bookmark-meta';
    meta.textContent = `${bm.chapterTitle} · ${bm.label}`;

    textWrap.appendChild(snippet);
    textWrap.appendChild(meta);

    const del = document.createElement('span');
    del.textContent = '×';
    del.style.padding = '4px 6px';
    del.style.color = 'var(--text-muted)';
    del.title = '删除书签';
    del.addEventListener('click', async (e) => {
      e.stopPropagation();
      book.bookmarks.splice(idx, 1);
      await dbPutBook(book);
      renderBookmarks(book);
    });

    btn.addEventListener('click', async () => {
      book.progress.chapterIndex = bm.chapterIndex;
      if (book.type === 'tts') {
        book.progress.sentenceIndex = bm.sentenceIndex || 0;
      } else {
        book.progress.audioTime = bm.audioTime || 0;
      }
      await loadChapter(book, bm.chapterIndex, false);
      closeMobileDrawers();
    });

    btn.appendChild(textWrap);
    btn.appendChild(del);
    li.appendChild(btn);
    dom.bookmarkList.appendChild(li);
  });
}

/* ==========================================================================
   Chapter Loading (TTS vs Audio)
   ========================================================================== */

function disconnectChapterObserver() {
  if (state.chapterSentinelObserver) {
    state.chapterSentinelObserver.disconnect();
    state.chapterSentinelObserver = null;
  }
}

function updateScrollSentinel(book) {
  if (!dom.readerScrollSentinel) return;
  if (!book || book.type !== 'tts') {
    dom.readerScrollSentinel.hidden = true;
    dom.readerScrollSentinel.textContent = '';
    return;
  }
  dom.readerScrollSentinel.hidden = false;
  if (state.maxLoadedChapterIdx + 1 >= book.chapters.length) {
    dom.readerScrollSentinel.textContent = '已读至全书末尾';
  } else {
    dom.readerScrollSentinel.textContent = '';
  }
}

function activateChapterState(book, chapterIdx, { resetSentence = false, persist = true } = {}) {
  const chapter = book.chapters[chapterIdx];
  if (!chapter) return;
  const loadedSentences = state.loadedChapters.get(chapterIdx);
  if (loadedSentences) {
    state.sentences = loadedSentences;
  }
  book.progress.chapterIndex = chapterIdx;
  if (resetSentence) {
    book.progress.sentenceIndex = 0;
  }
  dom.activeChapterTitle.textContent = chapter.title;
  renderChapters(book);
  renderLibrary();
  updateTTSProgressUI(book.progress.sentenceIndex || 0, state.sentences.length);
  updateMediaSession(book, chapter);
  if (persist) dbPutBook(book);
}

function renderChapterBlock(book, chapterIdx, isFirstBlock) {
  const chapter = book.chapters[chapterIdx];
  if (!chapter) return null;

  const { allSentences, structured } = splitIntoParagraphsAndSentences(chapter.content);
  state.loadedChapters.set(chapterIdx, allSentences);

  const section = document.createElement('section');
  section.className = 'chapter-block';
  section.dataset.chapterIndex = String(chapterIdx);

  if (!isFirstBlock) {
    const heading = document.createElement('h2');
    heading.className = 'chapter-inline-title';
    heading.textContent = chapter.title;
    section.appendChild(heading);
  }

  structured.forEach((para) => {
    const pEl = document.createElement('p');
    pEl.className = 'reader-paragraph';
    para.pieces.forEach((piece, i) => {
      const sIdx = para.indices[i];
      const span = document.createElement('span');
      span.className = 'sentence';
      span.dataset.chapterIndex = String(chapterIdx);
      span.dataset.index = String(sIdx);
      span.textContent = piece;
      span.addEventListener('click', () => {
        if (book.progress.chapterIndex !== chapterIdx) {
          activateChapterState(book, chapterIdx, { resetSentence: false, persist: false });
        }
        book.progress.sentenceIndex = sIdx;
        highlightSentence(sIdx, false, chapterIdx);
        updateTTSProgressUI(sIdx, state.sentences.length);
        dbPutBook(book);
        if (state.isPlaying) {
          speakFromSentence(sIdx);
        } else {
          startPlayback();
        }
      });
      pEl.appendChild(span);
    });
    section.appendChild(pEl);
  });

  dom.readerContent.appendChild(section);
  if (chapterIdx > state.maxLoadedChapterIdx) {
    state.maxLoadedChapterIdx = chapterIdx;
  }
  return allSentences;
}

function appendNextChapterIfNeeded() {
  const book = getActiveBook();
  if (!book || book.type !== 'tts') return false;
  const nextIdx = state.maxLoadedChapterIdx + 1;
  if (nextIdx >= book.chapters.length) {
    updateScrollSentinel(book);
    return false;
  }
  renderChapterBlock(book, nextIdx, false);
  updateScrollSentinel(book);
  return true;
}

function setupChapterObserver(book) {
  disconnectChapterObserver();
  if (!book || book.type !== 'tts' || !dom.readerScrollSentinel || !dom.readerView) return;
  if (typeof IntersectionObserver !== 'function') return;
  state.chapterSentinelObserver = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        appendNextChapterIfNeeded();
      }
    },
    {
      root: dom.readerView,
      rootMargin: '260px 0px',
      threshold: 0
    }
  );
  state.chapterSentinelObserver.observe(dom.readerScrollSentinel);
}

async function loadChapter(book, chapterIdx, autoPlay = false) {
  const chapter = book.chapters[chapterIdx];
  if (!chapter) return;

  book.progress.chapterIndex = chapterIdx;
  dom.activeChapterTitle.textContent = chapter.title;
  renderChapters(book);
  renderLibrary();
  await dbPutBook(book);

  if (book.type === 'tts') {
    dom.readerContent.hidden = false;
    dom.fontControls.style.display = 'flex';
    dom.audioStage.hidden = true;
    dom.voiceSelect.hidden = false;
    dom.readerContent.scrollTop = 0;
    if (dom.readerView) dom.readerView.scrollTop = 0;

    disconnectChapterObserver();
    state.loadedChapters.clear();
    state.maxLoadedChapterIdx = -1;
    dom.readerContent.innerHTML = '';

    const allSentences = renderChapterBlock(book, chapterIdx, true) || [];
    state.sentences = allSentences;
    updateScrollSentinel(book);

    const sIdx = Math.min(book.progress.sentenceIndex || 0, Math.max(0, allSentences.length - 1));
    book.progress.sentenceIndex = sIdx;
    highlightSentence(sIdx, true, chapterIdx);
    updateTTSProgressUI(sIdx, allSentences.length);

    // 短章自动续填，确保像《道德经》等短章也能直接下滑浏览后续章节
    requestAnimationFrame(() => {
      let extraCount = 0;
      while (
        extraCount < 2 &&
        dom.readerView &&
        dom.readerView.scrollHeight <= dom.readerView.clientHeight + 240 &&
        appendNextChapterIfNeeded()
      ) {
        extraCount += 1;
      }
      setupChapterObserver(book);
    });
  } else {
    // Local Audio Book
    disconnectChapterObserver();
    if (dom.readerScrollSentinel) dom.readerScrollSentinel.hidden = true;
    dom.readerContent.hidden = true;
    dom.fontControls.style.display = 'none';
    dom.audioStage.hidden = false;
    dom.voiceSelect.hidden = true;

    dom.audioCoverArt.style.background = book.coverStyle || COVER_PALETTES[0];
    dom.audioCoverInitials.textContent = (book.title || '书').charAt(0).toUpperCase();
    dom.audioTrackTitle.textContent = chapter.title;
    dom.audioBookMeta.textContent = `${book.title} · ${book.author || '本地有声书'}`;

    if (state.currentObjectUrl) {
      URL.revokeObjectURL(state.currentObjectUrl);
      state.currentObjectUrl = null;
    }

    const blob = await dbGetBlob(chapter.blobKey);
    if (!blob) {
      showToast('未找到音频文件数据');
      return;
    }
    state.currentObjectUrl = URL.createObjectURL(blob);
    state.audioEl.src = state.currentObjectUrl;
    state.audioEl.playbackRate = state.speed;

    state.audioEl.onloadedmetadata = () => {
      const targetTime = Math.min(book.progress.audioTime || 0, state.audioEl.duration || 0);
      state.audioEl.currentTime = targetTime;
      updateAudioProgressUI();
      if (autoPlay) startPlayback();
    };
    return;
  }

  updateMediaSession(book, chapter);
  if (autoPlay) startPlayback();
}

function highlightSentence(index, scrollIntoView = true, chapterIdx = null) {
  dom.readerContent.querySelectorAll('.sentence.active').forEach((el) => {
    el.classList.remove('active');
  });
  const book = getActiveBook();
  const targetCh = chapterIdx ?? book?.progress?.chapterIndex ?? 0;
  const target =
    dom.readerContent.querySelector(`.sentence[data-chapter-index="${targetCh}"][data-index="${index}"]`) ||
    dom.readerContent.querySelector(`.sentence[data-index="${index}"]`);
  if (target) {
    target.classList.add('active');
    if (scrollIntoView) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

function updateTTSProgressUI(idx, total) {
  const safeTotal = Math.max(1, total);
  const pct = Math.round(((idx + 1) / safeTotal) * 100);
  dom.seekSlider.max = String(Math.max(0, total - 1));
  dom.seekSlider.value = String(idx);
  dom.progressCurrent.textContent = `${idx + 1}/${safeTotal} 句`;
  dom.progressTotal.textContent = `${pct}%`;
}

function updateAudioProgressUI() {
  const cur = state.audioEl.currentTime || 0;
  const dur = state.audioEl.duration || 0;
  dom.seekSlider.max = String(dur || 100);
  dom.seekSlider.value = String(cur);
  dom.progressCurrent.textContent = formatSeconds(cur);
  dom.progressTotal.textContent = formatSeconds(dur);
}

/* ==========================================================================
   Dual Playback Engine (TTS + HTML5 Audio)
   ========================================================================== */

function setPlayingUI(playing) {
  state.isPlaying = playing;
  dom.btnPlayPause.classList.toggle('playing', playing);
  dom.btnPlayPause.setAttribute('aria-pressed', String(playing));
  dom.btnPlayPause.title = playing ? '暂停 (空格)' : '播放 (空格)';
  dom.iconPlay.style.display = playing ? 'none' : 'block';
  dom.iconPause.style.display = playing ? 'block' : 'none';
  dom.headerStatusDot.classList.toggle('playing', playing);
  dom.audioWaveform.classList.toggle('playing', playing);
  if ('mediaSession' in navigator) {
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  }
}

function isGeminiSelected() {
  return state.selectedVoiceURI.startsWith('ai-free:gemini:');
}

function updateFishKeyBtn() {
  if (!dom.btnFishKey) return;
  const show = state.selectedVoiceURI.startsWith('ai-free:fish:') || isGeminiSelected();
  dom.btnFishKey.hidden = !show;
  dom.btnFishKey.title = isGeminiSelected() ? '设置 Gemini API Key' : '设置 Fish Audio API Key';
}

function openVoiceKeyModal() {
  if (!dom.fishKeyModal) return;
  const isGemini = isGeminiSelected();
  const titleEl = document.getElementById('fish-key-modal-title');
  if (titleEl) {
    titleEl.textContent = isGemini ? 'Gemini TTS 音色密钥' : 'Fish Audio 音色密钥';
  }
  dom.fishKeyInput.placeholder = isGemini
    ? '输入 Gemini API Key（可在 aistudio.google.com 获取）'
    : '输入 Fish Audio API Key（在 fish.audio 免费获取）';
  dom.fishKeyInput.value = isGemini ? (state.geminiApiKey || '') : (state.fishApiKey || '');
  dom.fishKeyModal.hidden = false;
}

function createSilentKeepAliveUrl() {
  if (state.keepAliveUrl) return state.keepAliveUrl;
  const sampleRate = 8000;
  const numSamples = sampleRate; // 1 second silent 8-bit PCM WAV
  const buffer = new ArrayBuffer(44 + numSamples);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples, true);
  new Uint8Array(buffer, 44).fill(128); // 0x80 = silence in unsigned 8-bit PCM
  state.keepAliveUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
  return state.keepAliveUrl;
}

function startKeepAliveAudio() {
  try {
    const url = createSilentKeepAliveUrl();
    if (state.keepAliveAudioEl.src !== url) {
      state.keepAliveAudioEl.src = url;
    }
    state.keepAliveAudioEl.play().catch(() => {});
  } catch (_) {
    // Ignore keep-alive setup errors
  }
}

function stopKeepAliveAudio() {
  try {
    if (!state.keepAliveAudioEl.paused) {
      state.keepAliveAudioEl.pause();
    }
  } catch (_) {
    // Ignore
  }
}

function ensureAudioContext() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!state.audioCtx) {
    state.audioCtx = new Ctx();
    state.ttsGainNode = state.audioCtx.createGain();
    state.ttsGainNode.gain.value = state.isMuted ? 0 : state.volume;

    // 优先经 MediaStreamDestination 输出到单一持久 <audio>，避免 iOS 息屏挂起 WebAudio
    if (typeof state.audioCtx.createMediaStreamDestination === 'function') {
      try {
        state.ttsStreamDest = state.audioCtx.createMediaStreamDestination();
        state.ttsGainNode.connect(state.ttsStreamDest);
        state.ttsStreamAudioEl.srcObject = state.ttsStreamDest.stream;
        state.ttsStreamAudioEl.volume = 1.0;
      } catch (_) {
        state.ttsStreamDest = null;
        state.ttsGainNode.connect(state.audioCtx.destination);
      }
    } else {
      state.ttsGainNode.connect(state.audioCtx.destination);
    }

    state.audioCtx.onstatechange = () => {
      if (state.isPlaying && (state.audioCtx.state === 'suspended' || state.audioCtx.state === 'interrupted')) {
        state.audioCtx.resume().catch(() => {});
      }
    };
  }
  if (state.audioCtx.state === 'suspended' || state.audioCtx.state === 'interrupted') {
    state.audioCtx.resume().catch(() => {});
  }
  if (state.ttsStreamDest && state.ttsStreamAudioEl.paused) {
    state.ttsStreamAudioEl.play().catch(() => {
      try {
        state.ttsGainNode.disconnect(state.ttsStreamDest);
        state.ttsGainNode.connect(state.audioCtx.destination);
      } catch (_) {}
      state.ttsStreamDest = null;
    });
  }
  return state.audioCtx;
}

function stopActiveBufferSource() {
  if (state.activeBufferSource) {
    try {
      state.activeBufferSource.onended = null;
      state.activeBufferSource.stop();
      state.activeBufferSource.disconnect();
    } catch (_) {
      // Ignore already stopped source
    }
    state.activeBufferSource = null;
  }
}

function startPlayback() {
  const book = getActiveBook();
  if (!book) return;

  if (book.type === 'tts') {
    const isCloud = state.selectedVoiceURI.startsWith('ai-free:') || !state.selectedVoiceURI;
    if (!isCloud && !('speechSynthesis' in window)) {
      showToast('当前浏览器不支持系统语音朗读');
      return;
    }
    ensureAudioContext();
    startKeepAliveAudio();
    setPlayingUI(true);
    speakFromSentence(book.progress.sentenceIndex || 0);
  } else {
    state.audioEl.playbackRate = state.speed;
    state.audioEl.play().then(() => {
      setPlayingUI(true);
    }).catch(() => {
      showToast('无法播放音频，请再试一次');
      setPlayingUI(false);
    });
  }
}

function abortActiveFishRequest() {
  if (state.activeFishController) {
    try {
      state.activeFishController.abort();
    } catch (_) {}
    state.activeFishController = null;
  }
}

function stopPlayback() {
  state.ttsSessionId += 1;
  abortActiveFishRequest();
  stopActiveBufferSource();
  stopKeepAliveAudio();
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  if (!state.ttsStreamAudioEl.paused) {
    state.ttsStreamAudioEl.pause();
  }
  if (!state.ttsAudioEl.paused) {
    state.ttsAudioEl.pause();
  }
  if (!state.audioEl.paused) {
    state.audioEl.pause();
  }
  setPlayingUI(false);
}

function togglePlayPause() {
  if (state.isPlaying) {
    stopPlayback();
  } else {
    startPlayback();
  }
}

async function fetchTTSBuffer(endpoint, headers, body, cacheKey, timeoutMs = 18000, externalSignal = null) {
  if (state.ttsPrefetchCache.has(cacheKey)) {
    return state.ttsPrefetchCache.get(cacheKey);
  }
  if (state.ttsInFlight.has(cacheKey)) {
    return state.ttsInFlight.get(cacheKey);
  }
  const maxAttempts = timeoutMs >= 45000 ? 1 : 3;
  const promise = (async () => {
    let lastErr;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const onExternalAbort = () => controller.abort();
      if (externalSignal) {
        if (externalSignal.aborted) {
          clearTimeout(timer);
          const abortErr = new Error('ABORTED');
          abortErr.code = 'ABORTED';
          throw abortErr;
        }
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
      try {
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: controller.signal
        });
        clearTimeout(timer);
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
        if (resp.status === 401) {
          let code = '';
          let userMessage = 'HTTP 401';
          try {
            const payload = await resp.json();
            if (payload?.error === 'missing_fish_key') code = 'MISSING_FISH_KEY';
            else if (payload?.error === 'missing_gemini_key') code = 'MISSING_GEMINI_KEY';
            userMessage = payload?.message || payload?.error || userMessage;
          } catch (_) {}
          const err = new Error(code || 'HTTP 401');
          if (code) err.code = code;
          err.status = 401;
          err.userMessage = userMessage;
          throw err;
        }
        if (!resp.ok) {
          let userMessage = `HTTP ${resp.status}`;
          try {
            const payload = await resp.json();
            userMessage = payload?.error || payload?.message || userMessage;
          } catch (_) {}
          const err = new Error(`HTTP ${resp.status}`);
          err.status = resp.status;
          err.userMessage = userMessage;
          if (resp.status === 400 || resp.status === 402 || resp.status === 403) {
            throw err;
          }
          if (resp.status === 429 && attempt < maxAttempts - 1) {
            lastErr = err;
            await new Promise((r) => setTimeout(r, 1200));
            continue;
          }
          throw err;
        }
        const buf = await resp.arrayBuffer();
        if (state.ttsPrefetchCache.size > 24) {
          const firstKey = state.ttsPrefetchCache.keys().next().value;
          state.ttsPrefetchCache.delete(firstKey);
        }
        state.ttsPrefetchCache.set(cacheKey, buf);
        return buf;
      } catch (err) {
        clearTimeout(timer);
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
        if (externalSignal?.aborted && !timedOut) {
          const abortErr = new Error('ABORTED');
          abortErr.code = 'ABORTED';
          throw abortErr;
        }
        if (timedOut) {
          const timeoutErr = new Error('TIMEOUT');
          timeoutErr.code = 'TIMEOUT';
          lastErr = timeoutErr;
        } else {
          lastErr = err;
        }
        if (
          err?.code === 'MISSING_FISH_KEY' ||
          err?.code === 'MISSING_GEMINI_KEY' ||
          err?.status === 400 ||
          err?.status === 401 ||
          err?.status === 402 ||
          err?.status === 403 ||
          attempt === maxAttempts - 1
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      }
    }
    throw lastErr;
  })();

  state.ttsInFlight.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    state.ttsInFlight.delete(cacheKey);
  }
}

function getFreeAiTTSCacheKey(text, voiceId) {
  const isFish = voiceId.startsWith('fish:');
  const isGemini = voiceId.startsWith('gemini:');
  const keyTag = isFish
    ? (state.fishApiKey ? 'fkey' : 'fnokey')
    : isGemini
      ? (state.geminiApiKey ? 'gkey' : 'gnokey')
      : 'edge';
  // Fish 免费模型固定 1.0x 合成并在客户端保音高调速，缓存键忽略倍速以便换速秒切
  const speedTag = isFish ? '1.0' : String(state.speed);
  return `free|${keyTag}|${voiceId}|${speedTag}|${text}`;
}

function fetchFreeAiTTSBuffer(text, voiceId, externalSignal = null) {
  const isFish = voiceId.startsWith('fish:');
  const isGemini = voiceId.startsWith('gemini:');
  if (isGemini && !GEMINI_TTS_ENDPOINT) {
    const err = new Error('CF_PROXY_UNDEPLOYED');
    err.code = 'CF_PROXY_UNDEPLOYED';
    return Promise.reject(err);
  }
  const headers = { 'Content-Type': 'application/json' };
  if (isFish && state.fishApiKey) {
    headers['X-Fish-Api-Key'] = state.fishApiKey;
  }
  if (isGemini && state.geminiApiKey) {
    headers['X-Gemini-Api-Key'] = state.geminiApiKey;
  }
  const endpoint = isGemini ? GEMINI_TTS_ENDPOINT : isFish ? FISH_TTS_ENDPOINT : FREE_AI_TTS_ENDPOINT;
  const cacheKey = getFreeAiTTSCacheKey(text, voiceId);
  const timeoutMs = isFish ? 90000 : 20000;
  return fetchTTSBuffer(
    endpoint,
    headers,
    { input: text, voice: voiceId, speed: isFish ? 1.0 : state.speed },
    cacheKey,
    timeoutMs,
    externalSignal
  );
}

async function playAudioBuffer(arrayBuffer, currentSession, index, playbackRate = 1.0) {
  if ('mediaSession' in navigator) {
    navigator.mediaSession.playbackState = 'playing';
  }
  const needsClientSpeed = Math.abs(playbackRate - 1.0) > 0.01;
  if (!needsClientSpeed) {
    const ctx = ensureAudioContext();
    if (ctx) {
      try {
        if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
          await ctx.resume();
        }
        const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
        if (currentSession !== state.ttsSessionId || !state.isPlaying) return;
        stopActiveBufferSource();
        const src = ctx.createBufferSource();
        src.buffer = decoded;
        src.connect(state.ttsGainNode);
        state.activeBufferSource = src;
        src.onended = () => {
          if (state.activeBufferSource === src) {
            state.activeBufferSource = null;
          }
          if (currentSession !== state.ttsSessionId || !state.isPlaying) return;
          speakFromSentence(index + 1);
        };
        src.start(0);
        return;
      } catch (_) {
        // Fall back to HTMLAudioElement if WebAudio decode fails
      }
    }
  }
  const blobUrl = URL.createObjectURL(new Blob([arrayBuffer], { type: 'audio/mpeg' }));
  state.ttsAudioEl.src = blobUrl;
  state.ttsAudioEl.volume = state.isMuted ? 0 : state.volume;
  state.ttsAudioEl.preservesPitch = true;
  state.ttsAudioEl.webkitPreservesPitch = true;
  state.ttsAudioEl.playbackRate = playbackRate;
  state.ttsAudioEl.onended = () => {
    URL.revokeObjectURL(blobUrl);
    if (currentSession !== state.ttsSessionId || !state.isPlaying) return;
    speakFromSentence(index + 1);
  };
  state.ttsAudioEl.onerror = () => {
    URL.revokeObjectURL(blobUrl);
    if (currentSession !== state.ttsSessionId) return;
    setPlayingUI(false);
  };
  await state.ttsAudioEl.play();
}

async function speakFromSentence(index) {
  const book = getActiveBook();
  if (!book || book.type !== 'tts') return;

  if (index >= state.sentences.length) {
    handleChapterFinished();
    return;
  }

  state.ttsSessionId += 1;
  const currentSession = state.ttsSessionId;
  abortActiveFishRequest();
  stopActiveBufferSource();
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  if (!state.ttsAudioEl.paused) state.ttsAudioEl.pause();

  const text = state.sentences[index];
  book.progress.sentenceIndex = index;
  highlightSentence(index, true, book.progress.chapterIndex);
  updateTTSProgressUI(index, state.sentences.length);
  dbPutBook(book);

  // 0. 免费真人 AI 音色（自动匹配 或 手动选择 ai-free:）
  const isAutoMatch = !state.selectedVoiceURI;
  const isFreeAi = state.selectedVoiceURI.startsWith('ai-free:');
  if (isAutoMatch || isFreeAi) {
    const pickEdgeFallbackVoice = (t) => {
      const hasZh = /[\u4e00-\u9fa5]/.test(t);
      const hasEn = /[a-zA-Z]/.test(t);
      return !hasZh && hasEn ? 'en-US-AriaNeural' : 'zh-CN-XiaoxiaoNeural';
    };

    const pickVoice = (t) => {
      if (isFreeAi) {
        let v = state.selectedVoiceURI.replace('ai-free:', '');
        if (!v.startsWith('fish:') && !v.startsWith('gemini:') && /[\u4e00-\u9fa5]/.test(t) && v.startsWith('en-') && !v.includes('Multilingual')) {
          v = EN_MALE_VOICES.has(v) ? 'en-US-AndrewMultilingualNeural' : 'en-US-AvaMultilingualNeural';
        }
        return v;
      }
      if (GEMINI_TTS_ENDPOINT && Date.now() >= state.geminiFallbackUntil) {
        return 'gemini:Kore';
      }
      return pickEdgeFallbackVoice(t);
    };

    const currentVoiceId = pickVoice(text);
    const isFishVoice = currentVoiceId.startsWith('fish:');
    const isGeminiVoice = currentVoiceId.startsWith('gemini:');
    const isSerialChannel = isFishVoice || isGeminiVoice;

    // 仅 Edge TTS 提前并发预取后 2 句；Fish / Gemini 必须串行预取避免并发打爆免费队列/限流
    if (!isSerialChannel) {
      for (let offset = 1; offset <= 2; offset++) {
        if (index + offset < state.sentences.length) {
          const nextText = state.sentences[index + offset];
          fetchFreeAiTTSBuffer(nextText, pickVoice(nextText)).catch(() => {});
        }
      }
    }

    let fishController = null;
    if (isFishVoice) {
      fishController = new AbortController();
      state.activeFishController = fishController;
    }

    try {
      if (isFishVoice && !state.ttsPrefetchCache.has(getFreeAiTTSCacheKey(text, currentVoiceId))) {
        showToast('Fish 通道合成中…');
      }
      const buf = await fetchFreeAiTTSBuffer(text, currentVoiceId, fishController?.signal || null);
      if (state.activeFishController === fishController) state.activeFishController = null;
      if (currentSession !== state.ttsSessionId || !state.isPlaying) return;

      const playbackRate = isFishVoice ? state.speed : 1.0;
      await playAudioBuffer(buf, currentSession, index, playbackRate);

      // Fish / Gemini：当前句已开始播放后再串行预取下 1 句
      if (isSerialChannel && currentSession === state.ttsSessionId && state.isPlaying && index + 1 < state.sentences.length) {
        const nextText = state.sentences[index + 1];
        fetchFreeAiTTSBuffer(nextText, pickVoice(nextText)).catch(() => {});
      }
      return;
    } catch (err) {
      if (state.activeFishController === fishController) state.activeFishController = null;
      if (err?.code === 'ABORTED' || currentSession !== state.ttsSessionId || !state.isPlaying) return;
      if (isAutoMatch && isGeminiVoice) {
        state.geminiFallbackUntil = Date.now() + 60000;
        showToast('Gemini 暂时繁忙，已自动切换至晓晓/Aria');
        try {
          const fallbackBuf = await fetchFreeAiTTSBuffer(text, pickEdgeFallbackVoice(text));
          if (currentSession !== state.ttsSessionId || !state.isPlaying) return;
          await playAudioBuffer(fallbackBuf, currentSession, index);
          return;
        } catch (_) {
          if (currentSession !== state.ttsSessionId || !state.isPlaying) return;
        }
      }
      if (err?.code === 'CF_PROXY_UNDEPLOYED') {
        stopPlayback();
        showToast('请先完成 Cloudflare Worker 代理部署后再使用 Gemini 音色');
        return;
      }
      if (err?.code === 'MISSING_FISH_KEY' || err?.code === 'MISSING_GEMINI_KEY') {
        stopPlayback();
        showToast(err.code === 'MISSING_GEMINI_KEY' ? '请先填写 Gemini API Key' : '请先填写 Fish Audio API Key');
        openVoiceKeyModal();
        return;
      }
      if (isFishVoice) {
        stopPlayback();
        const msg = err?.code === 'TIMEOUT'
          ? 'Fish 免费通道排队超时，可重试或切换 Gemini/晓晓音色'
          : (err?.userMessage || 'Fish Audio 合成失败，可重试或切换 Gemini/晓晓音色');
        showToast(msg);
        return;
      }
      if (isFreeAi || document.hidden) {
        stopPlayback();
        showToast(err?.userMessage ? `合成失败：${err.userMessage}` : '语音合成网络波动，已暂停以保持音色一致');
        return;
      }
      // 仅「自动匹配」模式在前台完全离线时降级到本地语音
    }
  }

  // 本地 Web Speech API（含 AI 风格调校预设与系统音色）
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.volume = state.isMuted ? 0 : state.volume;
  const preset = AI_LOCAL_PRESETS.find((p) => p.id === state.selectedVoiceURI);
  if (preset) {
    utterance.pitch = preset.pitch;
    utterance.rate = Math.max(0.5, Math.min(2.0, state.speed * preset.rateScale));
  } else {
    utterance.rate = state.speed;
  }

  const pickAutoVoice = (forcedLang) => {
    const targetPrefix = forcedLang || (/[\u4e00-\u9fa5]/.test(text) ? 'zh' : 'en');
    return state.voices.find((v) => v.lang.toLowerCase().startsWith(targetPrefix));
  };

  if (state.selectedVoiceURI && !preset && !state.selectedVoiceURI.startsWith('ai-free:')) {
    const chosen = state.voices.find((v) => v.voiceURI === state.selectedVoiceURI);
    utterance.voice = chosen || pickAutoVoice();
  } else {
    const autoVoice = pickAutoVoice(preset?.lang);
    if (autoVoice) utterance.voice = autoVoice;
  }

  utterance.onend = () => {
    if (currentSession !== state.ttsSessionId || !state.isPlaying) return;
    speakFromSentence(index + 1);
  };

  utterance.onerror = (e) => {
    if (currentSession !== state.ttsSessionId) return;
    if (e.error !== 'interrupted' && e.error !== 'canceled') {
      setPlayingUI(false);
    }
  };

  window.speechSynthesis.speak(utterance);
}

async function handleChapterFinished() {
  const book = getActiveBook();
  if (!book) return;

  if (state.sleepTimerMode === -1) {
    setSleepTimer(0);
    stopPlayback();
    showToast('本章节已播完，睡眠定时已停止播放');
    return;
  }

  const nextIdx = (book.progress.chapterIndex || 0) + 1;
  if (nextIdx < book.chapters.length) {
    if (book.type === 'tts') {
      while (!state.loadedChapters.has(nextIdx) && appendNextChapterIfNeeded()) {
        // Ensure next chapter block is appended continuously
      }
      if (state.loadedChapters.has(nextIdx)) {
        activateChapterState(book, nextIdx, { resetSentence: true, persist: true });
        speakFromSentence(0);
        return;
      }
    }
    book.progress.sentenceIndex = 0;
    book.progress.audioTime = 0;
    await loadChapter(book, nextIdx, true);
  } else {
    stopPlayback();
    showToast('全书已播放完毕');
  }
}

async function jumpToChapter(chapterIdx, autoPlay = false) {
  const book = getActiveBook();
  if (!book || chapterIdx < 0 || chapterIdx >= book.chapters.length) return;
  stopPlayback();
  book.progress.chapterIndex = chapterIdx;
  book.progress.sentenceIndex = 0;
  book.progress.audioTime = 0;
  await loadChapter(book, chapterIdx, autoPlay);
}

function skipStep(direction) {
  const book = getActiveBook();
  if (!book) return;

  if (book.type === 'tts') {
    const next = Math.max(
      0,
      Math.min(state.sentences.length - 1, (book.progress.sentenceIndex || 0) + direction)
    );
    book.progress.sentenceIndex = next;
    highlightSentence(next, true);
    updateTTSProgressUI(next, state.sentences.length);
    dbPutBook(book);
    if (state.isPlaying) speakFromSentence(next);
  } else {
    const target = Math.max(
      0,
      Math.min(state.audioEl.duration || 0, (state.audioEl.currentTime || 0) + direction * 15)
    );
    state.audioEl.currentTime = target;
    book.progress.audioTime = target;
    updateAudioProgressUI();
  }
}

/* ==========================================================================
   Media Session API (iOS Lock Screen & macOS Control Center)
   ========================================================================== */

function updateMediaSession(book, chapter) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: chapter.title,
    artist: book.author || '未知作者',
    album: book.title,
    artwork: [
      { src: './icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: './icon-512.png', sizes: '512x512', type: 'image/png' }
    ]
  });

  navigator.mediaSession.setActionHandler('play', () => startPlayback());
  navigator.mediaSession.setActionHandler('pause', () => stopPlayback());
  navigator.mediaSession.setActionHandler('previoustrack', () => {
    jumpToChapter((book.progress.chapterIndex || 0) - 1, state.isPlaying);
  });
  navigator.mediaSession.setActionHandler('nexttrack', () => {
    jumpToChapter((book.progress.chapterIndex || 0) + 1, state.isPlaying);
  });
  navigator.mediaSession.setActionHandler('seekbackward', () => skipStep(-1));
  navigator.mediaSession.setActionHandler('seekforward', () => skipStep(1));
}

/* ==========================================================================
   Sleep Timer & Listening Time Tracker
   ========================================================================== */

function setSleepTimer(minutes) {
  clearInterval(state.sleepIntervalId);
  state.sleepIntervalId = null;
  state.sleepTimerMode = minutes;

  document.querySelectorAll('.timer-option').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.minutes) === minutes);
  });

  if (minutes === 0) {
    state.sleepTimerRemainingSec = 0;
    dom.timerLabel.textContent = '定时';
    dom.btnTimer.classList.remove('active');
    return;
  }

  dom.btnTimer.classList.add('active');
  if (minutes === -1) {
    dom.timerLabel.textContent = '本章末';
    showToast('已设置：播完当前章节后停止');
    return;
  }

  state.sleepTimerRemainingSec = minutes * 60;
  dom.timerLabel.textContent = `${minutes}m`;
  showToast(`已开启 ${minutes} 分钟睡眠定时`);

  state.sleepIntervalId = setInterval(() => {
    if (!state.isPlaying) return;
    state.sleepTimerRemainingSec -= 1;
    const minsLeft = Math.ceil(state.sleepTimerRemainingSec / 60);
    dom.timerLabel.textContent = `${minsLeft}m`;
    if (state.sleepTimerRemainingSec <= 0) {
      setSleepTimer(0);
      stopPlayback();
      showToast('睡眠定时时间到，已自动暂停');
    }
  }, 1000);
}

setInterval(() => {
  if (state.isPlaying) {
    state.listenSeconds += 5;
    updateListenStatsUI();
    saveSettings();
  }
}, 5000);

/* ==========================================================================
   Importing Books (TXT, MD, EPUB, MP3, M4A, M4B, WAV) & Deleting
   ========================================================================== */

async function handleFilesImport(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  const textFiles = files.filter((f) => /\.(txt|md)$/i.test(f.name) || f.type.startsWith('text/'));
  const audioFiles = files.filter((f) => /\.(mp3|m4a|m4b|wav|ogg)$/i.test(f.name) || f.type.startsWith('audio/'));

  const epubFiles = files.filter((f) => /\.epub$/i.test(f.name) || f.type === 'application/epub+zip');
  const pdfFiles = files.filter((f) => /\.pdf$/i.test(f.name));
  if (pdfFiles.length) showToast('暂不支持 PDF，请下载 EPUB 或 TXT 版本');

  for (const file of epubFiles) {
    try {
      showToast(`正在解析《${file.name}》…`);
      const parsed = await parseEpub(file);
      const book = {
        id: `book-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: parsed.title,
        author: parsed.author || 'EPUB 导入',
        type: 'tts',
        coverStyle: COVER_PALETTES[state.books.length % COVER_PALETTES.length],
        createdAt: Date.now(),
        progress: { chapterIndex: 0, sentenceIndex: 0, audioTime: 0 },
        bookmarks: [],
        chapters: parsed.chapters
      };
      await dbPutBook(book);
      state.books.push(book);
      await selectBook(book.id, false);
    } catch (err) {
      showToast(`EPUB 导入失败：${err.message}`);
      return;
    }
  }

  for (const file of textFiles) {
    const content = await file.text();
    const baseName = file.name.replace(/\.(txt|md)$/i, '');
    const chapters = parseTextIntoChapters(content, baseName);
    const book = {
      id: `book-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      title: baseName,
      author: '本地导入',
      type: 'tts',
      coverStyle: COVER_PALETTES[state.books.length % COVER_PALETTES.length],
      createdAt: Date.now(),
      progress: { chapterIndex: 0, sentenceIndex: 0, audioTime: 0 },
      bookmarks: [],
      chapters
    };
    await dbPutBook(book);
    state.books.push(book);
    await selectBook(book.id, false);
  }

  if (audioFiles.length) {
    const sorted = [...audioFiles].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    const firstTitle = sorted[0].name.replace(/\.(mp3|m4a|m4b|wav|ogg)$/i, '');
    const bookTitle = sorted.length > 1 ? `${firstTitle} 等 ${sorted.length} 集` : firstTitle;
    const bookId = `audio-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const chapters = [];
    for (let i = 0; i < sorted.length; i++) {
      const f = sorted[i];
      const blobKey = `${bookId}-ch-${i}`;
      await dbPutBlob(blobKey, f);
      chapters.push({
        title: f.name.replace(/\.(mp3|m4a|m4b|wav|ogg)$/i, ''),
        blobKey
      });
    }

    const book = {
      id: bookId,
      title: bookTitle,
      author: '本地有声书',
      type: 'audio',
      coverStyle: COVER_PALETTES[state.books.length % COVER_PALETTES.length],
      createdAt: Date.now(),
      progress: { chapterIndex: 0, sentenceIndex: 0, audioTime: 0 },
      bookmarks: [],
      chapters
    };
    await dbPutBook(book);
    state.books.push(book);
    await selectBook(book.id, false);
  }

  dom.importModal.hidden = true;
  showToast('导入成功，已添加到书架');
}

async function removeBook(bookId) {
  const idx = state.books.findIndex((b) => b.id === bookId);
  if (idx === -1) return;
  const [removed] = state.books.splice(idx, 1);
  await dbDeleteBook(removed);

  if (state.activeBookId === bookId) {
    const next = state.books[0] || null;
    await selectBook(next ? next.id : null, false);
  } else {
    renderLibrary();
  }
  showToast(`已移除《${removed.title}》`);
}

/* ==========================================================================
   Mobile Drawer Helpers & Event Wiring
   ========================================================================== */

function closeMobileDrawers() {
  dom.sidebarLeft.classList.remove('open');
  dom.sidebarRight.classList.remove('open');
  dom.backdrop.hidden = true;
}

function wireEvents() {
  // Theme switching
  document.querySelectorAll('.theme-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyTheme(btn.dataset.themeChoice));
  });

  // Library filters
  document.querySelectorAll('.filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.filter = chip.dataset.filter;
      document.querySelectorAll('.filter-chip').forEach((c) => c.classList.toggle('active', c === chip));
      renderLibrary();
    });
  });

  // Right drawer tabs
  document.querySelectorAll('.drawer-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      document.querySelectorAll('.drawer-tab').forEach((t) => t.classList.toggle('active', t === tab));
      document.getElementById('panel-chapters').classList.toggle('active', target === 'chapters');
      document.getElementById('panel-bookmarks').classList.toggle('active', target === 'bookmarks');
    });
  });

  // Mobile drawers
  document.getElementById('btn-toggle-library').addEventListener('click', () => {
    dom.sidebarRight.classList.remove('open');
    const open = dom.sidebarLeft.classList.toggle('open');
    dom.backdrop.hidden = !open;
  });

  document.getElementById('btn-toggle-drawer').addEventListener('click', () => {
    dom.sidebarLeft.classList.remove('open');
    const open = dom.sidebarRight.classList.toggle('open');
    dom.backdrop.hidden = !open;
  });

  dom.backdrop.addEventListener('click', closeMobileDrawers);

  // Player controls
  dom.btnPlayPause.addEventListener('click', togglePlayPause);
  document.getElementById('btn-prev-chapter').addEventListener('click', () => {
    const book = getActiveBook();
    if (book) jumpToChapter((book.progress.chapterIndex || 0) - 1, state.isPlaying);
  });
  document.getElementById('btn-next-chapter').addEventListener('click', () => {
    const book = getActiveBook();
    if (book) jumpToChapter((book.progress.chapterIndex || 0) + 1, state.isPlaying);
  });
  document.getElementById('btn-skip-back').addEventListener('click', () => skipStep(-1));
  document.getElementById('btn-skip-forward').addEventListener('click', () => skipStep(1));

  // Speed control modal (0.5x - 3.0x)
  const speedModal = document.getElementById('speed-modal');
  const speedSlider = document.getElementById('speed-slider');
  const speedModalValue = document.getElementById('speed-modal-value');
  const applySpeed = (rawSpeed, restartTTS = false) => {
    const s = Math.round(Math.max(0.5, Math.min(3.0, Number(rawSpeed) || 1.0)) * 100) / 100;
    state.speed = s;
    const label = `${Number.isInteger(s) ? s.toFixed(1) : s}x`;
    dom.btnSpeed.textContent = label;
    if (speedSlider) speedSlider.value = String(s);
    if (speedModalValue) speedModalValue.textContent = `${s.toFixed(2)}x`;
    document.querySelectorAll('.speed-preset-btn').forEach((b) => {
      b.classList.toggle('active', Math.abs(Number(b.dataset.speed) - s) < 0.01);
    });
    saveSettings();
    const book = getActiveBook();
    if (book?.type === 'audio') {
      state.audioEl.playbackRate = state.speed;
    } else if (restartTTS && book?.type === 'tts' && state.isPlaying) {
      speakFromSentence(book.progress.sentenceIndex || 0);
    }
  };
  applySpeed(state.speed, false);

  dom.btnSpeed.addEventListener('click', () => {
    applySpeed(state.speed, false);
    speedModal.hidden = false;
  });
  document.getElementById('btn-close-speed').addEventListener('click', () => {
    speedModal.hidden = true;
  });
  speedModal.addEventListener('click', (e) => {
    if (e.target === speedModal) speedModal.hidden = true;
  });
  speedSlider.addEventListener('input', (e) => applySpeed(e.target.value, false));
  speedSlider.addEventListener('change', (e) => applySpeed(e.target.value, true));
  document.querySelectorAll('.speed-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      applySpeed(btn.dataset.speed, true);
      speedModal.hidden = true;
    });
  });

  // Voice select
  dom.voiceSelect.addEventListener('change', (e) => {
    abortActiveFishRequest();
    const val = e.target.value;
    state.selectedVoiceURI = val;
    saveSettings();
    updateFishKeyBtn();
    const book = getActiveBook();
    if (book?.type === 'tts' && state.isPlaying) {
      speakFromSentence(book.progress.sentenceIndex || 0);
    }
  });

  // Fish Audio / Gemini Key modal
  if (dom.btnFishKey && dom.fishKeyModal) {
    dom.btnFishKey.addEventListener('click', openVoiceKeyModal);
    document.getElementById('btn-close-fish-key')?.addEventListener('click', () => {
      dom.fishKeyModal.hidden = true;
    });
    dom.fishKeyModal.addEventListener('click', (e) => {
      if (e.target === dom.fishKeyModal) dom.fishKeyModal.hidden = true;
    });
    document.getElementById('btn-clear-fish-key')?.addEventListener('click', () => {
      const isGemini = isGeminiSelected();
      if (isGemini) state.geminiApiKey = '';
      else state.fishApiKey = '';
      dom.fishKeyInput.value = '';
      saveSettings();
      dom.fishKeyModal.hidden = true;
      showToast(isGemini ? '已清除 Gemini API Key' : '已清除 Fish Audio Key');
    });
    document.getElementById('btn-save-fish-key')?.addEventListener('click', () => {
      const isGemini = isGeminiSelected();
      const val = dom.fishKeyInput.value.trim();
      if (isGemini) state.geminiApiKey = val;
      else state.fishApiKey = val;
      saveSettings();
      dom.fishKeyModal.hidden = true;
      showToast(
        isGemini
          ? (val ? '已保存 Gemini API Key' : '已清除 Gemini API Key')
          : (val ? '已保存 Fish Audio Key' : '已清除 Fish Audio Key')
      );
    });
  }

  // 切回前台时若仍在播放状态但音频被系统暂停，自动恢复
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.isPlaying) {
      const book = getActiveBook();
      if (book?.type === 'tts' && !state.activeBufferSource && state.ttsAudioEl.paused) {
        ensureAudioContext();
        startKeepAliveAudio();
        speakFromSentence(book.progress.sentenceIndex || 0);
      } else if (book?.type === 'audio' && state.audioEl.paused) {
        state.audioEl.play().catch(() => {});
      }
    }
  });

  // Seek slider
  dom.seekSlider.addEventListener('input', (e) => {
    const val = Number(e.target.value);
    const book = getActiveBook();
    if (!book) return;
    if (book.type === 'tts') {
      const idx = Math.floor(val);
      book.progress.sentenceIndex = idx;
      highlightSentence(idx, true);
      updateTTSProgressUI(idx, state.sentences.length);
      if (state.isPlaying) speakFromSentence(idx);
    } else {
      state.audioEl.currentTime = val;
      book.progress.audioTime = val;
      updateAudioProgressUI();
    }
  });

  // Audio element events
  state.audioEl.addEventListener('timeupdate', () => {
    const book = getActiveBook();
    if (!book || book.type !== 'audio') return;
    book.progress.audioTime = state.audioEl.currentTime;
    updateAudioProgressUI();
  });

  state.audioEl.addEventListener('ended', () => {
    handleChapterFinished();
  });

  // Font size
  document.getElementById('btn-font-dec').addEventListener('click', () => applyFontSize(state.fontSize - 1));
  document.getElementById('btn-font-inc').addEventListener('click', () => applyFontSize(state.fontSize + 1));

  // Bookmark
  document.getElementById('btn-add-bookmark').addEventListener('click', async () => {
    const book = getActiveBook();
    if (!book) return;
    const chIdx = book.progress.chapterIndex || 0;
    const ch = book.chapters[chIdx];
    const bookmark = {
      chapterIndex: chIdx,
      chapterTitle: ch.title,
      sentenceIndex: book.progress.sentenceIndex || 0,
      audioTime: book.progress.audioTime || 0,
      label:
        book.type === 'tts'
          ? `第 ${(book.progress.sentenceIndex || 0) + 1} 句`
          : formatSeconds(book.progress.audioTime || 0),
      snippet:
        book.type === 'tts'
          ? state.sentences[book.progress.sentenceIndex || 0] || ch.title
          : ch.title
    };
    book.bookmarks = book.bookmarks || [];
    book.bookmarks.unshift(bookmark);
    await dbPutBook(book);
    renderBookmarks(book);
    showToast('已添加书签');
  });

  // Import modal
  const openImport = () => {
    dom.importModal.hidden = false;
  };
  document.getElementById('btn-open-import').addEventListener('click', openImport);
  document.getElementById('btn-empty-import').addEventListener('click', openImport);
  document.getElementById('btn-close-import').addEventListener('click', () => {
    dom.importModal.hidden = true;
  });

  dom.dropZone.addEventListener('click', () => dom.fileInput.click());
  dom.fileInput.addEventListener('change', (e) => {
    handleFilesImport(e.target.files);
    e.target.value = '';
  });

  dom.dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dom.dropZone.classList.add('dragover');
  });
  dom.dropZone.addEventListener('dragleave', () => dom.dropZone.classList.remove('dragover'));
  dom.dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dom.dropZone.classList.remove('dragover');
    handleFilesImport(e.dataTransfer.files);
  });

  document.getElementById('btn-save-paste').addEventListener('click', async () => {
    const content = dom.pasteContent.value.trim();
    if (!content) {
      showToast('请先粘贴文本内容');
      return;
    }
    const title = dom.pasteTitle.value.trim() || `未命名书籍 ${state.books.length + 1}`;
    const author = dom.pasteAuthor.value.trim() || '自定义导入';
    const chapters = parseTextIntoChapters(content, title);

    const book = {
      id: `paste-${Date.now()}`,
      title,
      author,
      type: 'tts',
      coverStyle: COVER_PALETTES[state.books.length % COVER_PALETTES.length],
      createdAt: Date.now(),
      progress: { chapterIndex: 0, sentenceIndex: 0, audioTime: 0 },
      bookmarks: [],
      chapters
    };
    await dbPutBook(book);
    state.books.push(book);
    dom.pasteTitle.value = '';
    dom.pasteAuthor.value = '';
    dom.pasteContent.value = '';
    dom.importModal.hidden = true;
    await selectBook(book.id, false);
    showToast('已添加到书架');
  });

  // Sleep timer modal
  dom.btnTimer.addEventListener('click', () => {
    dom.timerModal.hidden = false;
  });
  document.getElementById('btn-close-timer').addEventListener('click', () => {
    dom.timerModal.hidden = true;
  });
  document.querySelectorAll('.timer-option').forEach((btn) => {
    btn.addEventListener('click', () => {
      setSleepTimer(Number(btn.dataset.minutes));
      dom.timerModal.hidden = true;
    });
  });

  // Android / Chrome PWA Install Prompt
  const btnInstallApp = document.getElementById('btn-install-app');
  let deferredInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (btnInstallApp) btnInstallApp.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    if (btnInstallApp) btnInstallApp.hidden = true;
    showToast('已安装「墨韵听书」到桌面');
  });
  if (btnInstallApp) {
    btnInstallApp.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      btnInstallApp.hidden = true;
    });
  }

  // Z-Library 账号登录、搜索与一键导入
  const PROXY_BASE = FREE_AI_TTS_ENDPOINT.replace(/\/v1\/audio\/speech$/, '');
  const ZLIB_SESSION_KEY = 'moyun_zlib_session_v1';
  const zlibDomainInput = document.getElementById('zlib-domain');
  const zlibEmailInput = document.getElementById('zlib-email');
  const zlibPasswordInput = document.getElementById('zlib-password');
  const zlibAuthBox = document.getElementById('zlib-auth-box');
  const zlibLoggedInBar = document.getElementById('zlib-logged-in');
  const zlibUserInfo = document.getElementById('zlib-user-info');
  const zlibQuery = document.getElementById('zlib-query');
  const btnZlibLogin = document.getElementById('btn-zlib-login');
  const btnZlibLogout = document.getElementById('btn-zlib-logout');
  const btnZlibSearch = document.getElementById('btn-zlib-search');
  const btnOpenZlib = document.getElementById('btn-open-zlib');
  const zlibResultsEl = document.getElementById('zlib-results');

  let zlibSession = null;
  try {
    zlibDomainInput.value = localStorage.getItem('moyun_zlib_domain') || '';
    const rawSession = localStorage.getItem(ZLIB_SESSION_KEY);
    if (rawSession) zlibSession = JSON.parse(rawSession);
  } catch (_) {}

  const syncZlibAuthUI = () => {
    const loggedIn = Boolean(zlibSession?.id && zlibSession?.remix_userkey);
    zlibAuthBox.hidden = loggedIn;
    zlibLoggedInBar.hidden = !loggedIn;
    btnZlibSearch.hidden = !loggedIn;
    if (loggedIn) {
      if (zlibSession.domain && !zlibDomainInput.value.trim()) {
        zlibDomainInput.value = zlibSession.domain;
      }
      const namePart = zlibSession.name || zlibSession.email || `ID ${zlibSession.id}`;
      const quotaPart =
        typeof zlibSession.downloads_limit === 'number' && typeof zlibSession.downloads_today === 'number'
          ? ` · 今日剩余 ${Math.max(0, zlibSession.downloads_limit - zlibSession.downloads_today)}/${zlibSession.downloads_limit}`
          : '';
      zlibUserInfo.textContent = `已登录：${namePart}${quotaPart}`;
    } else {
      zlibResultsEl.hidden = true;
      zlibResultsEl.innerHTML = '';
    }
  };
  syncZlibAuthUI();

  const getZlibDomain = () => {
    const domain = zlibDomainInput.value.trim().replace(/\/+$/, '');
    if (!domain) {
      showToast('请先填写 Z-Library 镜像域名（如 1lib.sk）');
      zlibDomainInput.focus();
      return '';
    }
    try { localStorage.setItem('moyun_zlib_domain', domain); } catch (_) {}
    return domain;
  };

  btnZlibLogin.addEventListener('click', async () => {
    const domain = getZlibDomain();
    if (!domain) return;
    const email = zlibEmailInput.value.trim();
    const password = zlibPasswordInput.value;
    if (!email || !password) {
      showToast('请输入 Z-Library 邮箱和密码');
      return;
    }
    btnZlibLogin.disabled = true;
    btnZlibLogin.textContent = '登录中…';
    try {
      const resp = await fetch(`${PROXY_BASE}/zlib/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain, email, password })
      });
      const data = await resp.json();
      if (!data.ok || !data.user) {
        showToast(data.error || '登录失败');
        return;
      }
      zlibSession = { ...data.user, domain: data.domain || domain };
      localStorage.setItem(ZLIB_SESSION_KEY, JSON.stringify(zlibSession));
      zlibPasswordInput.value = '';
      syncZlibAuthUI();
      showToast('Z-Library 登录成功，可直接搜书导入');
    } catch (err) {
      showToast(`登录请求失败：${err.message}`);
    } finally {
      btnZlibLogin.disabled = false;
      btnZlibLogin.textContent = '登录 Z-Library 账号';
    }
  });

  btnZlibLogout.addEventListener('click', () => {
    zlibSession = null;
    localStorage.removeItem(ZLIB_SESSION_KEY);
    syncZlibAuthUI();
    showToast('已退出 Z-Library 账号');
  });

  const importZlibBook = async (item, btn) => {
    if (!zlibSession) return;
    const domain = getZlibDomain() || zlibSession.domain;
    btn.disabled = true;
    const origText = btn.textContent;
    btn.textContent = '导入中…';
    try {
      const resp = await fetch(`${PROXY_BASE}/zlib/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain,
          remix_userid: zlibSession.id,
          remix_userkey: zlibSession.remix_userkey,
          id: item.id,
          hash: item.hash
        })
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${resp.status}`);
      }
      const ext = (resp.headers.get('X-Book-Ext') || item.extension || 'epub').toLowerCase();
      const title = decodeURIComponent(resp.headers.get('X-Book-Title') || '') || item.title || 'Z-Library 书籍';
      const author = decodeURIComponent(resp.headers.get('X-Book-Author') || '') || item.author || 'Z-Library';
      const blob = await resp.blob();
      let book;
      if (ext === 'epub') {
        const file = new File([blob], `${title}.epub`, { type: 'application/epub+zip' });
        const parsed = await parseEpub(file);
        book = {
          id: `book-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          title: parsed.title || title,
          author: parsed.author || author,
          type: 'tts',
          coverStyle: COVER_PALETTES[state.books.length % COVER_PALETTES.length],
          createdAt: Date.now(),
          progress: { chapterIndex: 0, sentenceIndex: 0, audioTime: 0 },
          bookmarks: [],
          chapters: parsed.chapters
        };
      } else if (ext === 'txt' || ext === 'md') {
        const text = await blob.text();
        book = {
          id: `book-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          title,
          author,
          type: 'tts',
          coverStyle: COVER_PALETTES[state.books.length % COVER_PALETTES.length],
          createdAt: Date.now(),
          progress: { chapterIndex: 0, sentenceIndex: 0, audioTime: 0 },
          bookmarks: [],
          chapters: parseTextIntoChapters(text, title)
        };
      } else {
        throw new Error(`暂不支持自动解析 .${ext} 格式，请选择 EPUB 或 TXT 版本`);
      }

      await dbPutBook(book);
      state.books.push(book);
      await selectBook(book.id, false);
      dom.importModal.hidden = true;
      showToast(`已导入《${book.title}》`);
    } catch (err) {
      showToast(`导入失败：${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
    }
  };

  const searchZlib = async () => {
    if (!zlibSession) {
      showToast('请先登录 Z-Library 账号');
      return;
    }
    const domain = getZlibDomain() || zlibSession.domain;
    const query = zlibQuery.value.trim();
    if (!query) {
      showToast('请输入要搜索的书名或作者');
      zlibQuery.focus();
      return;
    }
    btnZlibSearch.disabled = true;
    btnZlibSearch.textContent = '搜索中…';
    try {
      const resp = await fetch(`${PROXY_BASE}/zlib/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain,
          remix_userid: zlibSession.id,
          remix_userkey: zlibSession.remix_userkey,
          query
        })
      });
      const data = await resp.json();
      if (!data.ok) {
        showToast(data.error || '搜索失败');
        return;
      }
      zlibResultsEl.innerHTML = '';
      zlibResultsEl.hidden = false;
      if (!data.books || !data.books.length) {
        zlibResultsEl.innerHTML = '<div class="hint-text" style="padding:8px;">未找到匹配的 EPUB/TXT 书籍，可尝试英文书名或点「网页打开」</div>';
        return;
      }
      data.books.forEach((item) => {
        const row = document.createElement('div');
        row.className = 'zlib-book-item';
        const info = document.createElement('div');
        info.className = 'zlib-book-info';
        const t = document.createElement('div');
        t.className = 'zlib-book-title';
        t.textContent = item.title;
        const m = document.createElement('div');
        m.className = 'zlib-book-meta';
        m.textContent = [item.author, (item.extension || '').toUpperCase(), item.filesizeString, item.year]
          .filter(Boolean)
          .join(' · ');
        info.append(t, m);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'primary-btn zlib-import-btn';
        btn.textContent = '导入听书';
        btn.addEventListener('click', () => importZlibBook(item, btn));
        row.append(info, btn);
        zlibResultsEl.appendChild(row);
      });
    } catch (err) {
      showToast(`搜索请求失败：${err.message}`);
    } finally {
      btnZlibSearch.disabled = false;
      btnZlibSearch.textContent = '搜索';
    }
  };

  btnZlibSearch.addEventListener('click', searchZlib);

  const openZlib = () => {
    let domain = getZlibDomain();
    if (!domain) return;
    if (!/^https?:\/\//i.test(domain)) domain = `https://${domain}`;
    const q = zlibQuery.value.trim();
    window.open(q ? `${domain}/s/${encodeURIComponent(q)}` : domain, '_blank', 'noopener');
    showToast('下载 EPUB/TXT 后，回到这里选择文件导入');
  };
  btnOpenZlib.addEventListener('click', openZlib);
  zlibQuery.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      if (zlibSession) searchZlib();
      else openZlib();
    }
  });

  // Close modals on backdrop click
  [dom.importModal, dom.timerModal].forEach((modal) => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.hidden = true;
    });
  });

  // Continuous downward scroll: auto-append next chapter & sync active chapter header/TOC
  if (dom.readerView) {
    dom.readerView.addEventListener('scroll', () => {
      if (state.scrollSyncRaf) return;
      state.scrollSyncRaf = requestAnimationFrame(() => {
        state.scrollSyncRaf = 0;
        const book = getActiveBook();
        if (!book || book.type !== 'tts') return;

        // 兜底触发向下无缝追加下一章
        if (dom.readerView.scrollTop + dom.readerView.clientHeight >= dom.readerView.scrollHeight - 280) {
          appendNextChapterIfNeeded();
        }

        // 同步视口顶部偏移 120px 命中的章节标题与目录高亮
        const viewTop = dom.readerView.getBoundingClientRect().top;
        const probeY = viewTop + 120;
        const blocks = dom.readerContent.querySelectorAll('.chapter-block');
        let visibleIdx = null;
        for (const block of blocks) {
          const rect = block.getBoundingClientRect();
          if (rect.top <= probeY && rect.bottom >= probeY) {
            visibleIdx = Number(block.dataset.chapterIndex);
            break;
          }
          if (rect.top <= probeY) {
            visibleIdx = Number(block.dataset.chapterIndex);
          }
        }
        if (visibleIdx === null || !Number.isFinite(visibleIdx)) return;

        const ch = book.chapters[visibleIdx];
        if (!ch) return;
        dom.activeChapterTitle.textContent = ch.title;
        dom.chapterList.querySelectorAll('.chapter-item').forEach((el, i) => {
          el.classList.toggle('active', i === visibleIdx);
        });

        if (!state.isPlaying && book.progress.chapterIndex !== visibleIdx) {
          book.progress.chapterIndex = visibleIdx;
          book.progress.sentenceIndex = 0;
          const loaded = state.loadedChapters.get(visibleIdx);
          if (loaded) state.sentences = loaded;
          updateTTSProgressUI(0, state.sentences.length);
          clearTimeout(state.scrollSaveTimer);
          state.scrollSaveTimer = setTimeout(() => {
            renderLibrary();
            dbPutBook(book);
          }, 300);
        }
      });
    }, { passive: true });
  }

  // Volume & Mute controls
  dom.volumeSlider.addEventListener('input', (e) => {
    const pct = Number(e.target.value);
    applyVolume(pct / 100, pct === 0);
  });

  dom.btnMute.addEventListener('click', () => {
    if (state.isMuted || state.volume === 0) {
      applyVolume(state.volume > 0 ? state.volume : 0.8, false);
    } else {
      applyVolume(state.volume, true);
    }
  });

  // macOS Keyboard Shortcuts
  document.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    if (e.code === 'Space') {
      e.preventDefault();
      togglePlayPause();
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      skipStep(-1);
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      skipStep(1);
    } else if (e.code === 'ArrowUp') {
      e.preventDefault();
      applyVolume(state.volume + 0.1, false);
    } else if (e.code === 'ArrowDown') {
      e.preventDefault();
      applyVolume(state.volume - 0.1, state.volume - 0.1 <= 0);
    } else if (e.key === '[') {
      const book = getActiveBook();
      if (book) jumpToChapter((book.progress.chapterIndex || 0) - 1, state.isPlaying);
    } else if (e.key === ']') {
      const book = getActiveBook();
      if (book) jumpToChapter((book.progress.chapterIndex || 0) + 1, state.isPlaying);
    }
  });
}

/* ==========================================================================
   Initialization
   ========================================================================== */

async function init() {
  loadSettings();
  applyTheme(state.theme);
  applyFontSize(state.fontSize);
  applyVolume(state.volume, state.isMuted);
  dom.btnSpeed.textContent = `${state.speed}x`;
  updateListenStatsUI();

  populateVoices();
  if ('speechSynthesis' in window) {
    window.speechSynthesis.onvoiceschanged = populateVoices;
    setTimeout(populateVoices, 400);
    setTimeout(populateVoices, 1200);
  }

  let books = await dbGetAllBooks();
  if (!books.length) {
    for (const sample of SAMPLE_BOOKS) {
      await dbPutBook(sample);
    }
    books = [...SAMPLE_BOOKS];
  }
  state.books = books;

  wireEvents();

  const initialId =
    state.books.find((b) => b.id === state.activeBookId)?.id || state.books[0]?.id || null;
  await selectBook(initialId, false);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js?v=20').then((reg) => {
      reg.update().catch(() => {});
    }).catch(() => {});
  }
}

init();
