/**
 * 墨韵听书 (MoYun Audio) — iOS & macOS 跨端有声书与 TTS 听书引擎
 */

import { parseEpub } from './src/epub.js';
import {
  dbClearTtsCache,
  dbDeleteBook,
  dbGetAllBooks,
  dbGetBlob,
  dbGetTtsAudio,
  dbGetTtsCacheStats,
  dbPutBlob,
  dbPutBook,
  dbPutBookMeta,
  dbPutTtsAudio,
  dbSaveProgress
} from './src/db.js';
import {
  DEFAULT_CLEANUP_CONFIG,
  applyTtsCleanupRules,
  decodeTextBuffer,
  parseDocx,
  parseM4bMetadata,
  parsePdf,
  parseTextIntoChapters,
  buildChapterSpeechData
} from './src/parser.js';
import { buildBackupPayload, mergeBackupPayload, webdavRequest } from './src/sync.js';
import { createVoiceBoostChain, encodePcmToWav, mergeAudioBuffersToWav, normalizeAudioBuffer } from './src/audio-fx.js';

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
   Formatting Utilities
   ========================================================================== */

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

const GEMINI_MALE_VOICES = new Set([
  'gemini:Puck',
  'gemini:Charon',
  'gemini:Fenrir',
  'gemini:Orus'
]);

function pickSameGenderCloudFallback(voiceId, text) {
  const hasZh = /[\u4e00-\u9fa5]/.test(text || '');
  const hasEn = /[a-zA-Z]/.test(text || '');
  const isMale = GEMINI_MALE_VOICES.has(voiceId);
  if (!hasZh && hasEn) {
    return isMale ? 'en-US-AndrewMultilingualNeural' : 'en-US-AvaMultilingualNeural';
  }
  return isMale ? 'zh-CN-YunxiNeural' : 'zh-CN-XiaoxiaoNeural';
}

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
  appAccessToken: '',
  searchQuery: '',
  cleanupConfig: { ...DEFAULT_CLEANUP_CONFIG, rules: [] },
  voiceBoost: false,
  skipSilence: false,
  skipSeconds: 15,
  webdav: { url: '', user: '', pass: '' },
  voiceBoostChain: null,
  cachingChapter: false,
  cacheAbortController: null,
  loadedAudioBlobKey: null,
  progressTimer: null,
  sentProgressRaf: 0,
  selectedHighlight: null,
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
  bgKeepAliveOsc: null,
  bgKeepAliveGain: null,
  bgGuardTimer: null,
  ttsElUnlocked: false,
  activeBufferSource: null,
  activeFishController: null,
  ttsPrefetchCache: new Map(),
  ttsInFlight: new Map(),
  loadedChapters: new Map(),
  chapterSentencesCache: new Map(),
  maxLoadedChapterIdx: -1,
  chapterSentinelObserver: null,
  scrollSyncRaf: 0,
  scrollSaveTimer: null,
  userScrolledAway: false,
  lastProgrammaticScrollAt: 0,
  dockCollapsed: false,
  geminiFallbackUntil: 0,
  geminiFallbackNotifiedAt: 0,
  nativeActiveAudio: null,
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
  btnCollapseDock: document.getElementById('btn-collapse-dock'),
  dockCollapsedPill: document.getElementById('dock-collapsed-pill'),
  btnMiniPlayPause: document.getElementById('btn-mini-play-pause'),
  btnExpandDock: document.getElementById('btn-expand-dock'),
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
  toast: document.getElementById('toast'),
  bookSearchInput: document.getElementById('book-search-input'),
  btnOpenSettings: document.getElementById('btn-open-settings'),
  settingsModal: document.getElementById('settings-modal'),
  btnCacheChapter: document.getElementById('btn-cache-chapter'),
  cacheChapterLabel: document.getElementById('cache-chapter-label'),
  btnExportChapter: document.getElementById('btn-export-chapter'),
  btnAiAssist: document.getElementById('btn-ai-assist'),
  aiAssistModal: document.getElementById('ai-assist-modal'),
  aiOutputBox: document.getElementById('ai-output-box'),
  btnExportNotes: document.getElementById('btn-export-notes'),
  bookFulltextInput: document.getElementById('book-fulltext-input'),
  searchResultList: document.getElementById('search-result-list'),
  btnJumpCurrent: document.getElementById('btn-jump-current'),
  selectionToolbar: document.getElementById('selection-toolbar')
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
    if (saved.appAccessToken) state.appAccessToken = saved.appAccessToken;
    if (saved.cleanupConfig && typeof saved.cleanupConfig === 'object') {
      state.cleanupConfig = {
        ...DEFAULT_CLEANUP_CONFIG,
        ...saved.cleanupConfig,
        rules: Array.isArray(saved.cleanupConfig.rules) ? saved.cleanupConfig.rules : []
      };
    }
    if (typeof saved.voiceBoost === 'boolean') state.voiceBoost = saved.voiceBoost;
    if (typeof saved.skipSilence === 'boolean') state.skipSilence = saved.skipSilence;
    if (typeof saved.skipSeconds === 'number') state.skipSeconds = saved.skipSeconds;
    if (saved.webdav && typeof saved.webdav === 'object') {
      state.webdav = {
        url: saved.webdav.url || '',
        user: saved.webdav.user || '',
        pass: saved.webdav.pass || ''
      };
    }
    if (saved.activeBookId) state.activeBookId = saved.activeBookId;
    if (typeof saved.listenSeconds === 'number') state.listenSeconds = saved.listenSeconds;
    if (typeof saved.volume === 'number') state.volume = saved.volume;
    if (typeof saved.dockCollapsed === 'boolean') state.dockCollapsed = saved.dockCollapsed;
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
      appAccessToken: state.appAccessToken,
      cleanupConfig: state.cleanupConfig,
      voiceBoost: state.voiceBoost,
      skipSilence: state.skipSilence,
      skipSeconds: state.skipSeconds,
      webdav: state.webdav,
      activeBookId: state.activeBookId,
      listenSeconds: state.listenSeconds,
      dockCollapsed: state.dockCollapsed
    })
  );
}

function applyDockCollapsedUI() {
  if (!dom.playerDock) return;
  const hasBook = Boolean(getActiveBook());
  const collapsed = Boolean(state.dockCollapsed && hasBook);
  dom.playerDock.classList.toggle('is-collapsed', collapsed);
  document.body.classList.toggle('dock-collapsed', collapsed);
  if (dom.dockCollapsedPill) {
    dom.dockCollapsedPill.hidden = !collapsed;
  }
  if (dom.btnCollapseDock) {
    dom.btnCollapseDock.setAttribute('aria-expanded', String(!collapsed));
  }
}

function arrayBufferToBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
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
  const nativeBridge = getNativeIosBridge();
  if (nativeBridge) {
    try {
      nativeBridge.postMessage({ type: 'setNativeVolume', volume: effective });
    } catch (_) {}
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
  defaultOpt.textContent = '自动匹配 · 晓晓 / 云希（优先中文真人 AI）';
  dom.voiceSelect.appendChild(defaultOpt);

  // 1. 中文真人 AI 音色（免 Key 稳定推荐，置顶）
  const zhAiGroup = document.createElement('optgroup');
  zhAiGroup.label = '🎙️ 中文真人 AI 音色（免 Key 稳定推荐）';
  FREE_AI_VOICES.filter((fv) => fv.lang === 'zh').forEach((fv) => {
    const opt = document.createElement('option');
    opt.value = fv.id;
    opt.textContent = fv.label;
    if (fv.id === state.selectedVoiceURI) opt.selected = true;
    zhAiGroup.appendChild(opt);
  });
  dom.voiceSelect.appendChild(zhAiGroup);

  // 2. Fish Audio 中文真人音色
  const zhFishGroup = document.createElement('optgroup');
  zhFishGroup.label = '🐟 Fish Audio 中文真人音色';
  FISH_AUDIO_VOICES.filter((fv) => fv.lang === 'zh').forEach((fv) => {
    const opt = document.createElement('option');
    opt.value = fv.id;
    opt.textContent = fv.label;
    if (fv.id === state.selectedVoiceURI) opt.selected = true;
    zhFishGroup.appendChild(opt);
  });
  dom.voiceSelect.appendChild(zhFishGroup);

  // 3. Gemini 3.8 原生 AI（支持中英 · 免费 10次/日）
  const geminiGroup = document.createElement('optgroup');
  geminiGroup.label = '✨ Gemini 3.8 原生 AI（支持中英 · 免费 10次/日）';
  GEMINI_AUDIO_VOICES.forEach((gv) => {
    const opt = document.createElement('option');
    opt.value = gv.id;
    opt.textContent = gv.label;
    if (gv.id === state.selectedVoiceURI) opt.selected = true;
    geminiGroup.appendChild(opt);
  });
  dom.voiceSelect.appendChild(geminiGroup);

  // 4. 中文 AI 风格音色（本机离线即用）
  const zhPresetGroup = document.createElement('optgroup');
  zhPresetGroup.label = '✨ 中文 AI 风格音色（本机离线即用）';
  AI_LOCAL_PRESETS.filter((p) => p.lang === 'zh').forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.label;
    if (p.id === state.selectedVoiceURI) opt.selected = true;
    zhPresetGroup.appendChild(opt);
  });
  dom.voiceSelect.appendChild(zhPresetGroup);

  // 5. 中文系统音色
  if (zhVoices.length) {
    const zhGroup = document.createElement('optgroup');
    zhGroup.label = `📱 中文系统音色 (${zhVoices.length})`;
    zhVoices.forEach((v) => {
      const opt = document.createElement('option');
      opt.value = v.voiceURI;
      opt.textContent = `${v.name} (${v.lang})`;
      if (v.voiceURI === state.selectedVoiceURI) opt.selected = true;
      zhGroup.appendChild(opt);
    });
    dom.voiceSelect.appendChild(zhGroup);
  }

  // 6. 英文真人 AI 音色（免 Key 即用）
  const enAiGroup = document.createElement('optgroup');
  enAiGroup.label = '🌐 英文真人 AI 音色（免 Key 即用）';
  FREE_AI_VOICES.filter((fv) => fv.lang === 'en').forEach((fv) => {
    const opt = document.createElement('option');
    opt.value = fv.id;
    opt.textContent = fv.label;
    if (fv.id === state.selectedVoiceURI) opt.selected = true;
    enAiGroup.appendChild(opt);
  });
  dom.voiceSelect.appendChild(enAiGroup);

  // 7. Fish Audio 英文真人音色
  const enFishGroup = document.createElement('optgroup');
  enFishGroup.label = '🐟 Fish Audio 英文真人音色';
  FISH_AUDIO_VOICES.filter((fv) => fv.lang === 'en').forEach((fv) => {
    const opt = document.createElement('option');
    opt.value = fv.id;
    opt.textContent = fv.label;
    if (fv.id === state.selectedVoiceURI) opt.selected = true;
    enFishGroup.appendChild(opt);
  });
  dom.voiceSelect.appendChild(enFishGroup);
  updateFishKeyBtn();

  // 8. 英文 AI 风格音色（本机离线）
  const enPresetGroup = document.createElement('optgroup');
  enPresetGroup.label = '✨ 英文 AI 风格音色（本机离线）';
  AI_LOCAL_PRESETS.filter((p) => p.lang === 'en').forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.label;
    if (p.id === state.selectedVoiceURI) opt.selected = true;
    enPresetGroup.appendChild(opt);
  });
  dom.voiceSelect.appendChild(enPresetGroup);

  // 9. 英文系统音色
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
  const q = (state.searchQuery || '').trim().toLowerCase();
  const filtered = state.books.filter((b) => {
    const typeOk = state.filter === 'all' ? true : b.type === state.filter;
    if (!typeOk) return false;
    if (!q) return true;
    return (b.title || '').toLowerCase().includes(q) || (b.author || '').toLowerCase().includes(q);
  });
  dom.libraryCount.textContent = `${state.books.length} 本`;
  dom.bookList.innerHTML = '';

  filtered
    .sort((a, b) => b.createdAt - a.createdAt)
    .forEach((book) => {
      const btn = document.createElement('div');
      btn.className = `book-item ${book.id === state.activeBookId ? 'active' : ''}`;
      btn.setAttribute('role', 'button');
      btn.setAttribute('tabindex', '0');

      let cover;
      if (book.coverDataUrl) {
        cover = document.createElement('img');
        cover.className = 'book-cover-img';
        cover.src = book.coverDataUrl;
        cover.alt = book.title || '封面';
      } else {
        cover = document.createElement('div');
        cover.className = 'book-cover';
        cover.style.background = book.coverStyle || COVER_PALETTES[0];
        cover.textContent = (book.title || '书').trim().charAt(0).toUpperCase();
      }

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
  syncNativeLibrary();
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
    applyDockCollapsedUI();
    return;
  }

  dom.emptyState.hidden = true;
  dom.readerView.hidden = false;
  dom.playerDock.hidden = false;
  applyDockCollapsedUI();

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
      await dbPutBookMeta(book);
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

function activateChapterState(book, chapterIdx, { resetSentence = false, persist = true, deferUiRefresh = false } = {}) {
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
  updateTTSProgressUI(book.progress.sentenceIndex || 0, state.sentences.length);
  const syncMeta = () => {
    renderChapters(book);
    renderLibrary();
    updateMediaSession(book, chapter);
  };
  if (deferUiRefresh) {
    setTimeout(syncMeta, 0);
  } else {
    syncMeta();
  }
  if (persist) {
    book.progress.updatedAt = Date.now();
    dbSaveProgress(book.id, book.progress).catch(() => {});
  }
}

function getChapterSentencesForPrefetch(book, chIdx) {
  if (!book || book.type !== 'tts' || chIdx < 0 || chIdx >= book.chapters.length) return [];
  const loaded = state.loadedChapters.get(chIdx);
  if (loaded) return loaded;
  const key = `${book.id}:${chIdx}`;
  if (state.chapterSentencesCache.has(key)) return state.chapterSentencesCache.get(key);
  const ch = book.chapters[chIdx];
  if (!ch) return [];
  const { allSentences } = buildChapterSpeechData(ch);
  if (state.chapterSentencesCache.size > 16) {
    const firstKey = state.chapterSentencesCache.keys().next().value;
    state.chapterSentencesCache.delete(firstKey);
  }
  state.chapterSentencesCache.set(key, allSentences);
  return allSentences;
}

function getUpcomingTtsItems(book, chapterIdx, sentenceIdx, count) {
  const items = [];
  if (!book || book.type !== 'tts' || count <= 0) return items;
  let ch = chapterIdx;
  let si = sentenceIdx + 1;
  while (items.length < count && ch < book.chapters.length) {
    const list = ch === chapterIdx ? state.sentences : getChapterSentencesForPrefetch(book, ch);
    while (items.length < count && si < list.length) {
      const text = list[si];
      if (text) items.push({ chapterIdx: ch, sentenceIdx: si, text });
      si += 1;
    }
    ch += 1;
    si = 0;
  }
  return items;
}

function renderChapterBlock(book, chapterIdx, isFirstBlock) {
  const chapter = book.chapters[chapterIdx];
  if (!chapter) return null;

  const { allSentences, structured, hasTitleSentence, titleText } = buildChapterSpeechData(chapter);
  state.loadedChapters.set(chapterIdx, allSentences);

  const highlightSet = new Set(
    (book.bookmarks || [])
      .filter((bm) => bm.kind === 'highlight' && bm.chapterIndex === chapterIdx)
      .map((bm) => bm.sentenceIndex)
  );

  const section = document.createElement('section');
  section.className = 'chapter-block';
  section.dataset.chapterIndex = String(chapterIdx);

  const bindSentencePlayClick = (el, sIdx) => {
    el.addEventListener('click', () => {
      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return;
      if (book.progress.chapterIndex !== chapterIdx) {
        activateChapterState(book, chapterIdx, { resetSentence: false, persist: false });
      }
      book.progress.sentenceIndex = sIdx;
      book.progress.updatedAt = Date.now();
      state.userScrolledAway = false;
      if (dom.btnJumpCurrent) dom.btnJumpCurrent.hidden = true;
      highlightSentence(sIdx, false, chapterIdx);
      updateTTSProgressUI(sIdx, state.sentences.length);
      dbSaveProgress(book.id, book.progress).catch(() => {});
      if (state.isPlaying) {
        speakFromSentence(sIdx);
      } else {
        startPlayback();
      }
    });
  };

  if (isFirstBlock) {
    dom.activeChapterTitle.dataset.chapterIndex = String(chapterIdx);
    dom.activeChapterTitle.dataset.hasTitleSentence = hasTitleSentence ? '1' : '0';
  } else {
    const heading = document.createElement('h2');
    heading.className = 'chapter-inline-title';
    if (hasTitleSentence) {
      const titleSpan = document.createElement('span');
      titleSpan.className = `sentence chapter-title-sentence${highlightSet.has(0) ? ' is-highlighted' : ''}`;
      titleSpan.dataset.chapterIndex = String(chapterIdx);
      titleSpan.dataset.index = '0';
      titleSpan.textContent = titleText;
      bindSentencePlayClick(titleSpan, 0);
      heading.appendChild(titleSpan);
    } else {
      heading.textContent = chapter.title;
    }
    section.appendChild(heading);
  }

  structured.forEach((para) => {
    const pEl = document.createElement('p');
    pEl.className = 'reader-paragraph';
    para.pieces.forEach((piece, i) => {
      const sIdx = para.indices[i];
      const span = document.createElement('span');
      span.className = `sentence${highlightSet.has(sIdx) ? ' is-highlighted' : ''}`;
      span.dataset.chapterIndex = String(chapterIdx);
      span.dataset.index = String(sIdx);
      span.textContent = piece;
      bindSentencePlayClick(span, sIdx);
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

function pruneDistantChapterBlocks() {
  if (!dom.readerView || !dom.readerContent) return;
  const blocks = dom.readerContent.querySelectorAll('.chapter-block');
  if (blocks.length <= 12) return;
  const book = getActiveBook();
  const activeCh = book?.progress?.chapterIndex || 0;
  let removedHeight = 0;
  for (let i = 0; i < blocks.length - 10; i++) {
    const block = blocks[i];
    const chIdx = Number(block.dataset.chapterIndex);
    if (chIdx >= activeCh - 1) break;
    removedHeight += block.offsetHeight + 36;
    state.loadedChapters.delete(chIdx);
    block.remove();
  }
  if (removedHeight > 0) {
    dom.readerView.scrollTop = Math.max(0, dom.readerView.scrollTop - removedHeight);
  }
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
  book.progress.updatedAt = Date.now();
  dom.activeChapterTitle.textContent = chapter.title;
  renderChapters(book);
  renderLibrary();
  dbSaveProgress(book.id, book.progress).catch(() => {});

  if (book.type === 'tts') {
    dom.readerContent.hidden = false;
    dom.fontControls.style.display = 'flex';
    dom.audioStage.hidden = true;
    dom.voiceSelect.hidden = false;
    if (dom.btnCacheChapter) dom.btnCacheChapter.hidden = false;
    if (dom.btnExportChapter) dom.btnExportChapter.hidden = false;
    if (dom.btnAiAssist) dom.btnAiAssist.hidden = false;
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
    state.userScrolledAway = false;
    if (dom.btnJumpCurrent) dom.btnJumpCurrent.hidden = true;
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
    // Local Audio Book / Single-file M4B with embedded chapters
    disconnectChapterObserver();
    if (dom.readerScrollSentinel) dom.readerScrollSentinel.hidden = true;
    if (dom.btnJumpCurrent) dom.btnJumpCurrent.hidden = true;
    if (dom.btnCacheChapter) dom.btnCacheChapter.hidden = true;
    if (dom.btnExportChapter) dom.btnExportChapter.hidden = true;
    if (dom.btnAiAssist) dom.btnAiAssist.hidden = true;
    dom.readerContent.hidden = true;
    dom.fontControls.style.display = 'none';
    dom.audioStage.hidden = false;
    dom.voiceSelect.hidden = true;

    if (book.coverDataUrl) {
      dom.audioCoverArt.style.background = `center / cover no-repeat url("${book.coverDataUrl}")`;
      dom.audioCoverInitials.textContent = '';
    } else {
      dom.audioCoverArt.style.background = book.coverStyle || COVER_PALETTES[0];
      dom.audioCoverInitials.textContent = (book.title || '书').charAt(0).toUpperCase();
    }
    dom.audioTrackTitle.textContent = chapter.title;
    dom.audioBookMeta.textContent = `${book.title} · ${book.author || '本地有声书'}`;

    const isSharedBlob = state.loadedAudioBlobKey === chapter.blobKey && state.currentObjectUrl;
    const defaultStart = typeof chapter.startTime === 'number' ? chapter.startTime : 0;
    const nextChapter = book.chapters[chapterIdx + 1];
    const chapterEnd =
      nextChapter &&
      nextChapter.blobKey === chapter.blobKey &&
      typeof nextChapter.startTime === 'number'
        ? nextChapter.startTime
        : Infinity;
    const savedAudioTime = Number(book.progress.audioTime) || 0;
    const resolveChapterAudioTime = (duration) => {
      const candidate =
        savedAudioTime >= defaultStart && savedAudioTime < chapterEnd
          ? savedAudioTime
          : defaultStart;
      return Number.isFinite(duration) && duration > 0
        ? Math.min(candidate, duration)
        : candidate;
    };

    if (isSharedBlob && state.audioEl.readyState >= 1) {
      const targetTime = resolveChapterAudioTime(state.audioEl.duration);
      state.audioEl.currentTime = targetTime;
      book.progress.audioTime = targetTime;
      state.audioEl.playbackRate = state.speed;
      updateAudioProgressUI();
      updateMediaSession(book, chapter);
      if (autoPlay) startPlayback();
      return;
    }

    if (state.currentObjectUrl) {
      URL.revokeObjectURL(state.currentObjectUrl);
      state.currentObjectUrl = null;
      state.loadedAudioBlobKey = null;
    }

    const blob = await dbGetBlob(chapter.blobKey);
    if (!blob) {
      showToast('未找到音频文件数据');
      return;
    }
    state.currentObjectUrl = URL.createObjectURL(blob);
    state.loadedAudioBlobKey = chapter.blobKey;
    state.audioEl.src = state.currentObjectUrl;
    state.audioEl.playbackRate = state.speed;

    state.audioEl.onloadedmetadata = () => {
      const targetTime = resolveChapterAudioTime(state.audioEl.duration);
      state.audioEl.currentTime = targetTime;
      book.progress.audioTime = targetTime;
      updateAudioProgressUI();
      if (autoPlay) startPlayback();
    };
    updateMediaSession(book, chapter);
    return;
  }

  updateMediaSession(book, chapter);
  if (autoPlay) startPlayback();
}

function highlightSentence(index, scrollIntoView = true, chapterIdx = null) {
  dom.readerContent.querySelectorAll('.sentence.active').forEach((el) => {
    el.classList.remove('active');
  });
  dom.activeChapterTitle?.classList.remove('active');
  const book = getActiveBook();
  const targetCh = chapterIdx ?? book?.progress?.chapterIndex ?? 0;
  let target =
    dom.readerContent.querySelector(`.sentence[data-chapter-index="${targetCh}"][data-index="${index}"]`) ||
    (index === 0 &&
    dom.activeChapterTitle?.dataset.chapterIndex === String(targetCh) &&
    dom.activeChapterTitle?.dataset.hasTitleSentence === '1'
      ? dom.activeChapterTitle
      : null);
  if (!target) {
    target = dom.readerContent.querySelector(`.sentence[data-index="${index}"]`);
  }
  if (target) {
    target.classList.add('active');
    if (scrollIntoView) {
      state.lastProgrammaticScrollAt = Date.now();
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
  dom.btnMiniPlayPause?.classList.toggle('is-playing', playing);
  dom.iconPlay.style.display = playing ? 'none' : 'block';
  dom.iconPause.style.display = playing ? 'block' : 'none';
  dom.headerStatusDot.classList.toggle('playing', playing);
  dom.audioWaveform.classList.toggle('playing', playing);
  if ('mediaSession' in navigator) {
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  }
  syncNativeNowPlaying();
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
  const bytes = new Uint8Array(buffer, 44);
  bytes.fill(128); // 0x80 = silence in unsigned 8-bit PCM
  // 注入极微弱 ±1 LSB 周期心跳脉冲，避免 iOS Safari 判定全零静音死流而回收后台音频焦点
  for (let i = 0; i < numSamples; i += 256) {
    bytes[i] = (i / 256) % 2 === 0 ? 129 : 127;
  }
  state.keepAliveUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
  return state.keepAliveUrl;
}

function setWebAudioPlaybackSession() {
  try {
    if ('audioSession' in navigator && navigator.audioSession) {
      navigator.audioSession.type = 'playback';
    }
  } catch (_) {}
}

function primeTtsAudioElement() {
  if (getNativeIosBridge() || state.ttsElUnlocked) return;
  try {
    const url = createSilentKeepAliveUrl();
    state.ttsAudioEl.src = url;
    state.ttsAudioEl.volume = 0.001;
    state.ttsAudioEl.play().then(() => {
      state.ttsElUnlocked = true;
      if (state.ttsAudioEl.src === url) {
        state.ttsAudioEl.pause();
      }
    }).catch(() => {});
  } catch (_) {}
}

function startWebAudioHeartbeat() {
  if (getNativeIosBridge() || !state.audioCtx || !state.voiceBoostChain) return;
  if (state.bgKeepAliveOsc) return;
  try {
    const osc = state.audioCtx.createOscillator();
    const gain = state.audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 20;
    gain.gain.value = 0.00012; // ~ -78 dBFS，人耳不可听但保持 WebAudio/MediaStream 句间不断流
    osc.connect(gain);
    gain.connect(state.voiceBoostChain.output);
    osc.start();
    state.bgKeepAliveOsc = osc;
    state.bgKeepAliveGain = gain;
  } catch (_) {}
}

function stopWebAudioHeartbeat() {
  if (state.bgKeepAliveOsc) {
    try {
      state.bgKeepAliveOsc.stop();
      state.bgKeepAliveOsc.disconnect();
    } catch (_) {}
    state.bgKeepAliveOsc = null;
  }
  if (state.bgKeepAliveGain) {
    try {
      state.bgKeepAliveGain.disconnect();
    } catch (_) {}
    state.bgKeepAliveGain = null;
  }
}

function startBgAudioGuard() {
  if (getNativeIosBridge() || state.bgGuardTimer) return;
  state.bgGuardTimer = setInterval(() => {
    if (!state.isPlaying) return;
    setWebAudioPlaybackSession();
    if (state.audioCtx && (state.audioCtx.state === 'suspended' || state.audioCtx.state === 'interrupted')) {
      state.audioCtx.resume().catch(() => {});
    }
    if (state.keepAliveAudioEl.paused) {
      state.keepAliveAudioEl.play().catch(() => {});
    }
    if (state.ttsStreamDest && state.ttsStreamAudioEl.paused) {
      state.ttsStreamAudioEl.play().catch(() => {});
    }
  }, 2000);
}

function stopBgAudioGuard() {
  if (state.bgGuardTimer) {
    clearInterval(state.bgGuardTimer);
    state.bgGuardTimer = null;
  }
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

function fallbackWebAudioToDirectDestination() {
  if (!state.audioCtx || !state.voiceBoostChain || !state.ttsStreamDest) return;
  try {
    state.voiceBoostChain.output.disconnect(state.ttsStreamDest);
  } catch (_) {}
  try {
    state.voiceBoostChain.output.connect(state.audioCtx.destination);
  } catch (_) {}
  state.ttsStreamDest = null;
}

function ensureAudioContext() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!state.audioCtx) {
    state.audioCtx = new Ctx();
    state.ttsGainNode = state.audioCtx.createGain();
    state.ttsGainNode.gain.value = state.isMuted ? 0 : state.volume;
    state.voiceBoostChain = createVoiceBoostChain(state.audioCtx);
    state.voiceBoostChain.setEnabled(state.voiceBoost);
    state.ttsGainNode.connect(state.voiceBoostChain.input);

    // 优先经 MediaStreamDestination 输出到单一持久 <audio>，避免 iOS 息屏挂起 WebAudio（原生 App 内由 AVAudioPlayer 接管，跳过 MediaStream）
    if (!getNativeIosBridge() && typeof state.audioCtx.createMediaStreamDestination === 'function') {
      try {
        state.ttsStreamDest = state.audioCtx.createMediaStreamDestination();
        state.voiceBoostChain.output.connect(state.ttsStreamDest);
        state.ttsStreamAudioEl.srcObject = state.ttsStreamDest.stream;
        state.ttsStreamAudioEl.volume = 1.0;
      } catch (_) {
        state.ttsStreamDest = null;
        state.voiceBoostChain.output.connect(state.audioCtx.destination);
      }
    } else {
      state.voiceBoostChain.output.connect(state.audioCtx.destination);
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
  return state.audioCtx;
}

async function ensureTtsStreamReady() {
  if (!state.ttsStreamDest) return;
  if (!state.ttsStreamAudioEl.paused) return;
  try {
    await Promise.race([
      state.ttsStreamAudioEl.play(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('STREAM_PLAY_TIMEOUT')), 1500))
    ]);
  } catch (_) {
    fallbackWebAudioToDirectDestination();
    return;
  }
  if (state.ttsStreamAudioEl.paused) {
    fallbackWebAudioToDirectDestination();
  }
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
    const nativeBridge = getNativeIosBridge();
    if (nativeBridge) {
      // 原生 iOS App 内由宿主 Swift AVAudioPlayer / AVSpeechSynthesizer 全权接管，
      // 严禁在 WKWebView WebContent 子进程调用 ensureAudioContext/startKeepAliveAudio 抢占 AVAudioSession 引发自中断死锁
      try {
        nativeBridge.postMessage({ type: 'activateAudioSession' });
      } catch (_) {}
      setPlayingUI(true);
      speakFromSentence(book.progress.sentenceIndex || 0);
      return;
    }
    const isCloud = state.selectedVoiceURI.startsWith('ai-free:') || !state.selectedVoiceURI;
    if (!isCloud && !('speechSynthesis' in window)) {
      showToast('当前浏览器不支持系统语音朗读');
      return;
    }
    setWebAudioPlaybackSession();
    ensureAudioContext();
    startKeepAliveAudio();
    primeTtsAudioElement();
    startWebAudioHeartbeat();
    startBgAudioGuard();
    setPlayingUI(true);
    speakFromSentence(book.progress.sentenceIndex || 0);
  } else {
    setWebAudioPlaybackSession();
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
  stopWebAudioHeartbeat();
  stopBgAudioGuard();
  stopKeepAliveAudio();
  const nativeBridge = getNativeIosBridge();
  if (nativeBridge) {
    try {
      nativeBridge.postMessage({ type: 'stopNativeAudio' });
    } catch (_) {}
  }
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
  const maxAttempts = timeoutMs >= 45000 ? 1 : 2;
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
          let serverCode = '';
          try {
            const payload = await resp.json();
            userMessage = payload?.error || payload?.message || userMessage;
            serverCode = payload?.code || '';
          } catch (_) {}
          const err = new Error(`HTTP ${resp.status}`);
          err.status = resp.status;
          err.userMessage = userMessage;
          if (serverCode) err.code = serverCode;
          if (
            resp.status === 400 ||
            resp.status === 402 ||
            resp.status === 403 ||
            serverCode === 'gemini_daily_quota'
          ) {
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
        if (state.ttsPrefetchCache.size > 36) {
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
          err?.code === 'gemini_daily_quota' ||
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

function getCleanupSignature() {
  const c = state.cleanupConfig || DEFAULT_CLEANUP_CONFIG;
  const activeRules = (c.rules || [])
    .filter((r) => r && r.enabled !== false && r.pattern)
    .map((r) => `${r.isRegex ? 'r' : 's'}:${r.pattern}->${r.replacement || ''}`)
    .join(';');
  return `${c.skipUrls ? 1 : 0}${c.skipFootnotes ? 1 : 0}${c.skipDecorators ? 1 : 0}:${activeRules}`;
}

function getFreeAiTTSCacheKey(text, voiceId) {
  const isFish = voiceId.startsWith('fish:');
  const isGemini = voiceId.startsWith('gemini:');
  const keyTag = isFish
    ? (state.fishApiKey ? 'fkey' : 'fnokey')
    : isGemini
      ? (state.geminiApiKey ? 'gkey' : 'gnokey')
      : 'edge';
  const speedTag = isFish ? '1.0' : String(state.speed);
  const sig = getCleanupSignature();
  return `free|${keyTag}|${voiceId}|${speedTag}|${sig}|${text}`;
}

async function fetchFreeAiTTSBuffer(text, voiceId, externalSignal = null, meta = null) {
  const isFish = voiceId.startsWith('fish:');
  const isGemini = voiceId.startsWith('gemini:');
  if (isGemini && !GEMINI_TTS_ENDPOINT) {
    const err = new Error('CF_PROXY_UNDEPLOYED');
    err.code = 'CF_PROXY_UNDEPLOYED';
    throw err;
  }

  const cacheKey = getFreeAiTTSCacheKey(text, voiceId);
  if (state.ttsPrefetchCache.has(cacheKey)) {
    return state.ttsPrefetchCache.get(cacheKey);
  }

  // 优先读取 IndexedDB 持久化离线语音缓存
  const persisted = await dbGetTtsAudio(cacheKey).catch(() => null);
  if (persisted?.buffer && persisted.buffer.byteLength > 0) {
    state.ttsPrefetchCache.set(cacheKey, persisted.buffer);
    return persisted.buffer;
  }

  const cleanedText = applyTtsCleanupRules(text, state.cleanupConfig) || text;
  const headers = { 'Content-Type': 'application/json' };
  if (state.appAccessToken) {
    headers['X-App-Token'] = state.appAccessToken;
  }
  if (isFish && state.fishApiKey) {
    headers['X-Fish-Api-Key'] = state.fishApiKey;
  }
  if (isGemini && state.geminiApiKey) {
    headers['X-Gemini-Api-Key'] = state.geminiApiKey;
  }
  const endpoint = isGemini ? GEMINI_TTS_ENDPOINT : isFish ? FISH_TTS_ENDPOINT : FREE_AI_TTS_ENDPOINT;
  const timeoutMs = meta?.timeoutOverride || (isFish ? 90000 : isGemini ? 20000 : 8000);
  const buf = await fetchTTSBuffer(
    endpoint,
    headers,
    { input: cleanedText, voice: voiceId, speed: isFish ? 1.0 : state.speed },
    cacheKey,
    timeoutMs,
    externalSignal
  );

  // 异步写入持久化缓存（支持断网重听）
  const activeBook = meta?.bookId ? { id: meta.bookId } : getActiveBook();
  const chapterIndex = meta?.chapterIndex ?? activeBook?.progress?.chapterIndex ?? 0;
  dbPutTtsAudio({
    key: cacheKey,
    bookId: activeBook?.id || 'global',
    chapterIndex,
    voiceKey: voiceId,
    buffer: buf.slice(0),
    mimeType: isGemini ? 'audio/wav' : 'audio/mpeg'
  }).catch(() => {});

  return buf;
}

function startSentenceProgressAnim(chapterIdx, index, durationSec) {
  if (state.sentProgressRaf) {
    cancelAnimationFrame(state.sentProgressRaf);
    state.sentProgressRaf = 0;
  }
  const el = dom.readerContent.querySelector(
    `.sentence[data-chapter-index="${chapterIdx}"][data-index="${index}"]`
  );
  if (!el || !durationSec || !Number.isFinite(durationSec)) return;
  const startAt = performance.now();
  const totalMs = Math.max(200, durationSec * 1000);
  const tick = (now) => {
    if (!state.isPlaying || !el.classList.contains('active')) {
      el.style.removeProperty('--sent-progress');
      state.sentProgressRaf = 0;
      return;
    }
    const pct = Math.min(100, ((now - startAt) / totalMs) * 100);
    el.style.setProperty('--sent-progress', `${pct.toFixed(1)}%`);
    if (pct < 100) {
      state.sentProgressRaf = requestAnimationFrame(tick);
    } else {
      state.sentProgressRaf = 0;
    }
  };
  state.sentProgressRaf = requestAnimationFrame(tick);
}

async function downloadOrShareBlob(blob, filename) {
  const safeName = String(filename || 'moyun-export').replace(/[/\\:*?"<>|]/g, '_');
  const nativeBridge = getNativeIosBridge();
  if (nativeBridge) {
    const ab = await blob.arrayBuffer();
    nativeBridge.postMessage({
      type: 'shareFileBase64',
      filename: safeName,
      base64: arrayBufferToBase64(ab)
    });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function playAudioBuffer(arrayBuffer, currentSession, index, playbackRate = 1.0, mimeType = 'audio/mpeg') {
  if (!arrayBuffer || arrayBuffer.byteLength < 64) {
    const emptyErr = new Error('EMPTY_AUDIO_BUFFER');
    emptyErr.code = 'EMPTY_AUDIO';
    throw emptyErr;
  }
  if ('mediaSession' in navigator) {
    navigator.mediaSession.playbackState = 'playing';
  }
  const activeCh = getActiveBook()?.progress?.chapterIndex ?? 0;
  const nativeBridge = getNativeIosBridge();
  if (nativeBridge) {
    stopActiveBufferSource();
    state.nativeActiveAudio = { sessionId: currentSession, index, chapterIdx: activeCh };
    const base64 = arrayBufferToBase64(arrayBuffer);
    nativeBridge.postMessage({
      type: 'playAudioBase64',
      base64,
      rate: playbackRate,
      volume: state.isMuted ? 0 : state.volume,
      sessionId: currentSession,
      voiceBoost: Boolean(state.voiceBoost)
    });
    return;
  }
  const needsClientSpeed = Math.abs(playbackRate - 1.0) > 0.01;
  if (!needsClientSpeed) {
    const ctx = ensureAudioContext();
    if (ctx) {
      try {
        if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
          await ctx.resume();
        }
        await ensureTtsStreamReady();
        const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
        if (!decoded || decoded.duration < 0.05) {
          const shortErr = new Error('DECODED_TOO_SHORT');
          shortErr.code = 'EMPTY_AUDIO';
          throw shortErr;
        }
        normalizeAudioBuffer(decoded, state.voiceBoost ? 0.19 : 0.15, 4.5);
        if (currentSession !== state.ttsSessionId || !state.isPlaying) return;
        stopActiveBufferSource();
        const src = ctx.createBufferSource();
        src.buffer = decoded;
        src.connect(state.ttsGainNode);
        state.activeBufferSource = src;
        startSentenceProgressAnim(activeCh, index, decoded.duration);
        if ('mediaSession' in navigator && typeof navigator.mediaSession.setPositionState === 'function') {
          try {
            navigator.mediaSession.setPositionState({
              duration: Math.max(0.5, decoded.duration),
              playbackRate: 1.0,
              position: 0
            });
          } catch (_) {}
        }
        src.onended = () => {
          if (state.activeBufferSource === src) {
            state.activeBufferSource = null;
          }
          if (currentSession !== state.ttsSessionId || !state.isPlaying) return;
          speakFromSentence(index + 1);
        };
        src.start(0);
        return;
      } catch (decodeErr) {
        if (decodeErr?.code === 'EMPTY_AUDIO') {
          throw decodeErr;
        }
        // Fall back to HTMLAudioElement if WebAudio decode fails
      }
    }
  }
  let outputBlob = new Blob([arrayBuffer], { type: mimeType || 'audio/mpeg' });
  const normCtx = ensureAudioContext();
  if (normCtx) {
    try {
      const decodedForEl = await normCtx.decodeAudioData(arrayBuffer.slice(0));
      const gain = normalizeAudioBuffer(decodedForEl, state.voiceBoost ? 0.19 : 0.15, 4.5);
      if (gain !== 1.0) {
        const chData = [];
        for (let ch = 0; ch < decodedForEl.numberOfChannels; ch++) {
          chData.push(decodedForEl.getChannelData(ch));
        }
        outputBlob = new Blob([encodePcmToWav(chData, decodedForEl.sampleRate)], { type: 'audio/wav' });
      }
    } catch (_) {}
  }
  const blobUrl = URL.createObjectURL(outputBlob);
  state.ttsAudioEl.src = blobUrl;
  state.ttsAudioEl.volume = state.isMuted ? 0 : state.volume;
  state.ttsAudioEl.preservesPitch = true;
  state.ttsAudioEl.webkitPreservesPitch = true;
  state.ttsAudioEl.playbackRate = playbackRate;
  state.ttsAudioEl.onloadedmetadata = () => {
    if (currentSession === state.ttsSessionId && state.isPlaying) {
      const effDur = state.ttsAudioEl.duration / Math.max(0.5, playbackRate);
      startSentenceProgressAnim(activeCh, index, effDur);
      if ('mediaSession' in navigator && typeof navigator.mediaSession.setPositionState === 'function' && Number.isFinite(effDur) && effDur > 0) {
        try {
          navigator.mediaSession.setPositionState({
            duration: effDur,
            playbackRate: 1.0,
            position: 0
          });
        } catch (_) {}
      }
    }
  };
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
  const activeCh = book.progress.chapterIndex || 0;
  book.progress.sentenceIndex = index;
  book.progress.updatedAt = Date.now();
  highlightSentence(index, !state.userScrolledAway, activeCh);
  if (state.userScrolledAway && dom.btnJumpCurrent) {
    dom.btnJumpCurrent.hidden = false;
  }
  updateTTSProgressUI(index, state.sentences.length);
  // 拆表后仅写入 ~80 字节进度记录，彻底告别逐句整本重写
  dbSaveProgress(book.id, book.progress).catch(() => {});
  syncNativeNowPlaying();

  // 临近本章末尾（剩余 <= 3 句）提前预渲染下一章 DOM，消除切章主线程卡顿
  if (index >= state.sentences.length - 3 && !state.loadedChapters.has(activeCh + 1) && activeCh + 1 < book.chapters.length) {
    requestAnimationFrame(() => {
      if (!state.loadedChapters.has(activeCh + 1)) {
        appendNextChapterIfNeeded();
      }
    });
  }

  // 0. 免费真人 AI 音色（自动匹配 或 手动选择 ai-free:）
  const isAutoMatch = !state.selectedVoiceURI;
  const isFreeAi = state.selectedVoiceURI.startsWith('ai-free:');
  if (isAutoMatch || isFreeAi) {
    const pickEdgeFallbackVoice = (t) => {
      const hasZh = /[\u4e00-\u9fa5]/.test(t);
      const hasEn = /[a-zA-Z]/.test(t);
      return !hasZh && hasEn ? 'en-US-AriaNeural' : 'zh-CN-XiaoxiaoNeural';
    };

    const rawSelectedVoice = isFreeAi ? state.selectedVoiceURI.replace('ai-free:', '') : '';
    const isGeminiBackedOff = !state.geminiApiKey && Date.now() < state.geminiFallbackUntil;

    const pickVoice = (t) => {
      if (isFreeAi) {
        let v = rawSelectedVoice;
        if (v.startsWith('gemini:') && isGeminiBackedOff) {
          return pickSameGenderCloudFallback(v, t);
        }
        if (!v.startsWith('fish:') && !v.startsWith('gemini:') && /[\u4e00-\u9fa5]/.test(t) && v.startsWith('en-') && !v.includes('Multilingual')) {
          v = EN_MALE_VOICES.has(v) ? 'en-US-AndrewMultilingualNeural' : 'en-US-AvaMultilingualNeural';
        }
        return v;
      }
      // 自动匹配默认走免限额稳定云端真人音色（晓晓 / Aria）
      return pickEdgeFallbackVoice(t);
    };

    const currentVoiceId = pickVoice(text);
    const isFishVoice = currentVoiceId.startsWith('fish:');
    const isGeminiVoice = currentVoiceId.startsWith('gemini:');
    const isSerialChannel = isFishVoice || isGeminiVoice;
    const isGeminiFreeTier = isGeminiVoice && !state.geminiApiKey;

    // 仅 Edge TTS 提前并发预取后 3 句（自动跨章节）；Fish 串行预取；Gemini 免费额度（10次/日）禁止预取避免浪费
    if (!isSerialChannel) {
      const upcoming = getUpcomingTtsItems(book, activeCh, index, 3);
      for (const item of upcoming) {
        fetchFreeAiTTSBuffer(item.text, pickVoice(item.text)).catch(() => {});
      }
    }

    let fishController = null;
    if (isFishVoice) {
      fishController = new AbortController();
      state.activeFishController = fishController;
    }

    let connectingTimer = null;
    try {
      const cacheHit = state.ttsPrefetchCache.has(getFreeAiTTSCacheKey(text, currentVoiceId));
      if (isFishVoice && !cacheHit) {
        showToast('Fish 通道合成中…');
      } else if (!cacheHit) {
        connectingTimer = setTimeout(() => {
          if (currentSession === state.ttsSessionId && state.isPlaying) {
            showToast('正在连接云端语音…');
          }
        }, 400);
      }
      const buf = await fetchFreeAiTTSBuffer(text, currentVoiceId, fishController?.signal || null);
      clearTimeout(connectingTimer);
      if (state.activeFishController === fishController) state.activeFishController = null;
      if (currentSession !== state.ttsSessionId || !state.isPlaying) return;

      const playbackRate = isFishVoice ? state.speed : 1.0;
      const mimeType = isGeminiVoice ? 'audio/wav' : 'audio/mpeg';
      await playAudioBuffer(buf, currentSession, index, playbackRate, mimeType);

      // Fish 与自定义 Key Gemini：当前句已开始播放后再串行预取下 1 句（自动跨章节）
      if (
        isSerialChannel &&
        !isGeminiFreeTier &&
        currentSession === state.ttsSessionId &&
        state.isPlaying
      ) {
        const upcomingSerial = getUpcomingTtsItems(book, activeCh, index, 1);
        if (upcomingSerial[0]) {
          const nextText = upcomingSerial[0].text;
          fetchFreeAiTTSBuffer(nextText, pickVoice(nextText)).catch(() => {});
        }
      }
      return;
    } catch (err) {
      clearTimeout(connectingTimer);
      if (state.activeFishController === fishController) state.activeFishController = null;
      if (err?.code === 'ABORTED' || currentSession !== state.ttsSessionId || !state.isPlaying) return;

      if (isAutoMatch && !isGeminiVoice && !isFishVoice) {
        try {
          const cfFallbackVoice = 'fish:7f92f8afb8ec43bf81429cc1c9199cb1';
          const cfBuf = await fetchFreeAiTTSBuffer(text, cfFallbackVoice, null, { timeoutOverride: 12000 });
          if (currentSession !== state.ttsSessionId || !state.isPlaying) return;
          showToast('已自动切换 Cloudflare 真人音色');
          await playAudioBuffer(cfBuf, currentSession, index, state.speed, 'audio/mpeg');
          return;
        } catch (_) {
          if (currentSession !== state.ttsSessionId || !state.isPlaying) return;
        }
      }

      if (isGeminiVoice && err?.code !== 'MISSING_GEMINI_KEY' && err?.code !== 'CF_PROXY_UNDEPLOYED') {
        const isDailyQuota = err?.code === 'gemini_daily_quota';
        const backoffMs = isDailyQuota ? 30 * 60 * 1000 : 60 * 1000;
        if (!state.geminiApiKey) {
          state.geminiFallbackUntil = Date.now() + backoffMs;
        }
        const nowTs = Date.now();
        if (nowTs - state.geminiFallbackNotifiedAt > 15000) {
          state.geminiFallbackNotifiedAt = nowTs;
          showToast(
            isDailyQuota
              ? 'Gemini 今日免费额度已达上限，已自动切换同性别云端音色续播（可配置自有 Key 解锁）'
              : 'Gemini 暂时繁忙或异常，已自动切换同性别云端音色续播'
          );
        }
        try {
          const fallbackVoice = pickSameGenderCloudFallback(currentVoiceId, text);
          const fallbackBuf = await fetchFreeAiTTSBuffer(text, fallbackVoice);
          if (currentSession !== state.ttsSessionId || !state.isPlaying) return;
          await playAudioBuffer(fallbackBuf, currentSession, index, 1.0, 'audio/mpeg');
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
          ? 'Fish 免费通道排队超时，可重试或切换晓晓/云希音色'
          : (err?.userMessage || 'Fish Audio 合成失败，可重试或切换晓晓/云希音色');
        showToast(msg);
        return;
      }
      if (isFreeAi || document.hidden) {
        if (getNativeIosBridge()) {
          showToast('云端通道暂不可达，已切换本机原生语音朗读');
        } else {
          stopPlayback();
          showToast(err?.userMessage ? `合成失败：${err.userMessage}` : '语音合成网络波动，已暂停以保持音色一致');
          return;
        }
      } else if (isAutoMatch) {
        showToast('云端通道暂不可达，已切换本机原生语音朗读');
      }
      // 自动匹配或原生 App 兜底至本机原生语音
    }
  }

  // 原生 iOS App 使用宿主 AVSpeechSynthesizer 朗读（无视静音开关，锁屏可靠）
  const nativeBridgeSpeech = getNativeIosBridge();
  if (nativeBridgeSpeech) {
    const presetNative = AI_LOCAL_PRESETS.find((p) => p.id === state.selectedVoiceURI);
    const hasZh = /[\u4e00-\u9fa5]/.test(text);
    const lang = presetNative?.lang || (hasZh ? 'zh-CN' : 'en-US');
    const activeCh = getActiveBook()?.progress?.chapterIndex ?? 0;
    state.nativeActiveAudio = { sessionId: currentSession, index, chapterIdx: activeCh };
    nativeBridgeSpeech.postMessage({
      type: 'speakNativeText',
      text,
      lang,
      rate: Math.max(0.5, Math.min(2.0, state.speed * (presetNative?.rateScale || 1.0))),
      volume: state.isMuted ? 0 : state.volume,
      sessionId: currentSession
    });
    return;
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
        activateChapterState(book, nextIdx, { resetSentence: true, persist: true, deferUiRefresh: true });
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
    book.progress.updatedAt = Date.now();
    state.userScrolledAway = false;
    if (dom.btnJumpCurrent) dom.btnJumpCurrent.hidden = true;
    highlightSentence(next, true, book.progress.chapterIndex);
    updateTTSProgressUI(next, state.sentences.length);
    dbSaveProgress(book.id, book.progress).catch(() => {});
    if (state.isPlaying) speakFromSentence(next);
  } else {
    const stepSec = Math.max(5, Math.min(60, Number(state.skipSeconds) || 15));
    const target = Math.max(
      0,
      Math.min(state.audioEl.duration || 0, (state.audioEl.currentTime || 0) + direction * stepSec)
    );
    state.audioEl.currentTime = target;
    book.progress.audioTime = target;
    book.progress.updatedAt = Date.now();
    dbSaveProgress(book.id, book.progress).catch(() => {});
    updateAudioProgressUI();
  }
}

/* ==========================================================================
   Media Session API (iOS Lock Screen & macOS Control Center)
   ========================================================================== */

function getNativeIosBridge() {
  return window.webkit?.messageHandlers?.moyunNative || null;
}

function syncNativeLibrary() {
  const bridge = getNativeIosBridge();
  if (!bridge) return;
  try {
    const activeBook = getActiveBook();
    bridge.postMessage({
      type: 'syncLibrary',
      books: state.books.slice(0, 100).map((b) => ({
        id: b.id,
        title: b.title || '未命名',
        author: b.author || '未知作者',
        type: b.type || 'tts',
        chapterCount: b.chapters?.length || 0,
        chapterIndex: b.progress?.chapterIndex || 0
      })),
      activeBookId: activeBook?.id || '',
      chapters: (activeBook?.chapters || []).slice(0, 300).map((ch, idx) => ({
        index: idx,
        title: ch.title || `第 ${idx + 1} 章`
      }))
    });
  } catch (_) {}
}

function syncNativeNowPlaying() {
  const bridge = getNativeIosBridge();
  if (!bridge) return;
  try {
    const book = getActiveBook();
    const chIdx = book?.progress?.chapterIndex || 0;
    const ch = book?.chapters?.[chIdx];
    const isAudio = book?.type === 'audio';
    bridge.postMessage({
      type: 'syncNowPlaying',
      bookId: book?.id || '',
      bookTitle: book?.title || '墨韵听书',
      author: book?.author || '未知作者',
      chapterIndex: chIdx,
      chapterTitle: ch?.title || '未选择章节',
      isPlaying: Boolean(state.isPlaying),
      playbackRate: Number(state.speed) || 1.0,
      skipSeconds: Math.max(5, Math.min(60, Number(state.skipSeconds) || 15)),
      elapsed: isAudio ? Number(state.audioEl.currentTime || 0) : Number(book?.progress?.sentenceIndex || 0),
      duration: isAudio ? Number(state.audioEl.duration || 0) : Math.max(1, state.sentences.length)
    });
  } catch (_) {}
}

function updateMediaSession(book, chapter) {
  syncNativeLibrary();
  syncNativeNowPlaying();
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
  const docxFiles = files.filter((f) => /\.docx$/i.test(f.name));
  const pdfFiles = files.filter((f) => /\.pdf$/i.test(f.name));

  let importedAny = false;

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
        coverDataUrl: parsed.coverDataUrl || '',
        createdAt: Date.now(),
        progress: { chapterIndex: 0, sentenceIndex: 0, audioTime: 0, updatedAt: Date.now() },
        bookmarks: [],
        chapters: parsed.chapters
      };
      await dbPutBook(book);
      state.books.push(book);
      await selectBook(book.id, false);
      importedAny = true;
    } catch (err) {
      showToast(`EPUB 导入失败：${err.message}`);
    }
  }

  for (const file of docxFiles) {
    try {
      showToast(`正在解析《${file.name}》…`);
      const baseName = file.name.replace(/\.docx$/i, '');
      const parsed = await parseDocx(await file.arrayBuffer(), baseName);
      const book = {
        id: `book-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: parsed.title,
        author: parsed.author || 'DOCX 导入',
        type: 'tts',
        coverStyle: COVER_PALETTES[state.books.length % COVER_PALETTES.length],
        createdAt: Date.now(),
        progress: { chapterIndex: 0, sentenceIndex: 0, audioTime: 0, updatedAt: Date.now() },
        bookmarks: [],
        chapters: parsed.chapters
      };
      await dbPutBook(book);
      state.books.push(book);
      await selectBook(book.id, false);
      importedAny = true;
    } catch (err) {
      showToast(`DOCX 导入失败：${err.message}`);
    }
  }

  for (const file of pdfFiles) {
    try {
      showToast(`正在解析《${file.name}》…`);
      const parsed = await parsePdf(file);
      const book = {
        id: `book-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: parsed.title,
        author: parsed.author || 'PDF 导入',
        type: 'tts',
        coverStyle: COVER_PALETTES[state.books.length % COVER_PALETTES.length],
        createdAt: Date.now(),
        progress: { chapterIndex: 0, sentenceIndex: 0, audioTime: 0, updatedAt: Date.now() },
        bookmarks: [],
        chapters: parsed.chapters
      };
      await dbPutBook(book);
      state.books.push(book);
      await selectBook(book.id, false);
      importedAny = true;
    } catch (err) {
      showToast(`PDF 导入失败：${err.message}`);
    }
  }

  for (const file of textFiles) {
    const content = decodeTextBuffer(await file.arrayBuffer());
    const baseName = file.name.replace(/\.(txt|md)$/i, '');
    const chapters = parseTextIntoChapters(content, baseName);
    const book = {
      id: `book-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      title: baseName,
      author: '本地导入',
      type: 'tts',
      coverStyle: COVER_PALETTES[state.books.length % COVER_PALETTES.length],
      createdAt: Date.now(),
      progress: { chapterIndex: 0, sentenceIndex: 0, audioTime: 0, updatedAt: Date.now() },
      bookmarks: [],
      chapters
    };
    await dbPutBook(book);
    state.books.push(book);
    await selectBook(book.id, false);
    importedAny = true;
  }

  if (audioFiles.length) {
    const sorted = [...audioFiles].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    const firstFile = sorted[0];
    const firstTitle = firstFile.name.replace(/\.(mp3|m4a|m4b|wav|ogg)$/i, '');
    const bookId = `audio-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    let bookTitle = sorted.length > 1 ? `${firstTitle} 等 ${sorted.length} 集` : firstTitle;
    let bookAuthor = '本地有声书';
    let coverDataUrl = '';
    let chapters = [];

    // 单文件 M4B/M4A 尝试解析内嵌章节与封面
    if (sorted.length === 1 && /\.(m4b|m4a)$/i.test(firstFile.name)) {
      try {
        const meta = parseM4bMetadata(await firstFile.arrayBuffer());
        if (meta.title) bookTitle = meta.title;
        if (meta.author) bookAuthor = meta.author;
        if (meta.coverDataUrl) coverDataUrl = meta.coverDataUrl;
        const blobKey = `${bookId}-ch-0`;
        await dbPutBlob(blobKey, firstFile);
        if (meta.chapters.length > 0) {
          chapters = meta.chapters.map((ch) => ({
            title: ch.title,
            blobKey,
            startTime: ch.startTime
          }));
        } else {
          chapters = [{ title: bookTitle, blobKey, startTime: 0 }];
        }
      } catch {
        chapters = [];
      }
    }

    if (!chapters.length) {
      for (let i = 0; i < sorted.length; i++) {
        const f = sorted[i];
        const blobKey = `${bookId}-ch-${i}`;
        await dbPutBlob(blobKey, f);
        chapters.push({
          title: f.name.replace(/\.(mp3|m4a|m4b|wav|ogg)$/i, ''),
          blobKey
        });
      }
    }

    const book = {
      id: bookId,
      title: bookTitle,
      author: bookAuthor,
      type: 'audio',
      coverStyle: COVER_PALETTES[state.books.length % COVER_PALETTES.length],
      coverDataUrl,
      createdAt: Date.now(),
      progress: { chapterIndex: 0, sentenceIndex: 0, audioTime: 0, updatedAt: Date.now() },
      bookmarks: [],
      chapters
    };
    await dbPutBook(book);
    state.books.push(book);
    await selectBook(book.id, false);
    importedAny = true;
  }

  if (importedAny) {
    dom.importModal.hidden = true;
    showToast('导入成功，已添加到书架');
  }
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
      document.getElementById('panel-search')?.classList.toggle('active', target === 'search');
    });
  });

  // Library search
  if (dom.bookSearchInput) {
    dom.bookSearchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value || '';
      renderLibrary();
    });
  }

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
  dom.btnMiniPlayPause?.addEventListener('click', togglePlayPause);
  dom.btnCollapseDock?.addEventListener('click', () => {
    state.dockCollapsed = true;
    saveSettings();
    applyDockCollapsedUI();
  });
  dom.btnExpandDock?.addEventListener('click', () => {
    state.dockCollapsed = false;
    saveSettings();
    applyDockCollapsedUI();
  });
  dom.activeChapterTitle?.addEventListener('click', () => {
    const book = getActiveBook();
    if (!book || book.type !== 'tts') return;
    if (dom.activeChapterTitle.dataset.hasTitleSentence !== '1') return;
    const chIdx = Number(dom.activeChapterTitle.dataset.chapterIndex);
    if (!Number.isFinite(chIdx)) return;
    if (book.progress.chapterIndex !== chIdx) {
      activateChapterState(book, chIdx, { resetSentence: false, persist: false });
    }
    book.progress.sentenceIndex = 0;
    book.progress.updatedAt = Date.now();
    state.userScrolledAway = false;
    if (dom.btnJumpCurrent) dom.btnJumpCurrent.hidden = true;
    highlightSentence(0, false, chIdx);
    updateTTSProgressUI(0, state.sentences.length);
    dbSaveProgress(book.id, book.progress).catch(() => {});
    if (state.isPlaying) {
      speakFromSentence(0);
    } else {
      startPlayback();
    }
  });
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
    } else {
      const nativeBridge = getNativeIosBridge();
      if (nativeBridge) {
        try {
          nativeBridge.postMessage({ type: 'setNativeRate', rate: state.speed });
        } catch (_) {}
      }
      if (restartTTS && book?.type === 'tts' && state.isPlaying) {
        speakFromSentence(book.progress.sentenceIndex || 0);
      }
    }
    syncNativeNowPlaying();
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
      if (isGemini) {
        state.geminiApiKey = val;
        state.geminiFallbackUntil = 0;
        state.geminiFallbackNotifiedAt = 0;
      } else {
        state.fishApiKey = val;
      }
      saveSettings();
      dom.fishKeyModal.hidden = true;
      showToast(
        isGemini
          ? (val ? '已保存 Gemini API Key' : '已清除 Gemini API Key')
          : (val ? '已保存 Fish Audio Key' : '已清除 Fish Audio Key')
      );
    });
  }

  // 前后台切换时主动保活与恢复（防止 iOS Safari 息屏中断音频上下文）
  document.addEventListener('visibilitychange', () => {
    if (!state.isPlaying) return;
    const book = getActiveBook();
    if (!getNativeIosBridge()) {
      setWebAudioPlaybackSession();
      ensureAudioContext();
      startKeepAliveAudio();
      startWebAudioHeartbeat();
    }
    if (!document.hidden) {
      if (book?.type === 'tts' && !state.activeBufferSource && !state.nativeActiveAudio && state.ttsAudioEl.paused) {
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
      state.userScrolledAway = false;
      if (dom.btnJumpCurrent) dom.btnJumpCurrent.hidden = true;
      highlightSentence(idx, true);
      updateTTSProgressUI(idx, state.sentences.length);
      if (state.isPlaying) speakFromSentence(idx);
    } else {
      state.audioEl.currentTime = val;
      book.progress.audioTime = val;
      updateAudioProgressUI();
    }
  });

  // Audio element events: throttle lightweight progress saves & optional silence skip
  let lastAudioSaveTs = 0;
  let silenceTimer = null;
  let silenceSince = 0;
  const setupAudioSilenceSkip = () => {
    if (!state.skipSilence || state.localAudioAnalyser || !state.audioCtx) return;
    try {
      const src = state.audioCtx.createMediaElementSource(state.audioEl);
      const analyser = state.audioCtx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      analyser.connect(state.audioCtx.destination);
      state.localAudioAnalyser = analyser;
    } catch {
      state.localAudioAnalyser = null;
    }
  };
  const stopSilenceMonitor = () => {
    if (silenceTimer) {
      clearInterval(silenceTimer);
      silenceTimer = null;
    }
    silenceSince = 0;
  };
  state.audioEl.addEventListener('play', () => {
    if (!state.skipSilence) return;
    ensureAudioContext();
    setupAudioSilenceSkip();
    if (!state.localAudioAnalyser || silenceTimer) return;
    const samples = new Uint8Array(state.localAudioAnalyser.frequencyBinCount);
    silenceTimer = setInterval(() => {
      if (state.audioEl.paused || !state.skipSilence) {
        state.audioEl.playbackRate = state.speed;
        stopSilenceMonitor();
        return;
      }
      state.localAudioAnalyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i++) {
        const v = (samples[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / samples.length);
      if (rms < 0.012) {
        if (!silenceSince) silenceSince = Date.now();
        else if (Date.now() - silenceSince > 350) {
          const boost = Math.min(2.4, Math.max(state.speed, state.speed * 1.6));
          if (Math.abs(state.audioEl.playbackRate - boost) > 0.05) {
            state.audioEl.playbackRate = boost;
          }
        }
      } else {
        silenceSince = 0;
        if (Math.abs(state.audioEl.playbackRate - state.speed) > 0.05) {
          state.audioEl.playbackRate = state.speed;
        }
      }
    }, 120);
  });
  state.audioEl.addEventListener('pause', stopSilenceMonitor);
  state.audioEl.addEventListener('ended', stopSilenceMonitor);
  state.audioEl.addEventListener('timeupdate', () => {
    const book = getActiveBook();
    if (!book || book.type !== 'audio') return;
    book.progress.audioTime = state.audioEl.currentTime;
    updateAudioProgressUI();
    const now = Date.now();
    if (now - lastAudioSaveTs > 3000) {
      lastAudioSaveTs = now;
      book.progress.updatedAt = now;
      dbSaveProgress(book.id, book.progress).catch(() => {});
    }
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
    await dbPutBookMeta(book);
    renderBookmarks(book);
    showToast('已添加书签');
  });

  // Export notes to Markdown
  if (dom.btnExportNotes) {
    dom.btnExportNotes.addEventListener('click', () => {
      const book = getActiveBook();
      if (!book || !(book.bookmarks || []).length) {
        showToast('当前书籍暂无书签或划线笔记');
        return;
      }
      const lines = [`# ${book.title}`, '', `> 作者：${book.author || '未知'}`, ''];
      book.bookmarks.forEach((bm) => {
        const tag = bm.kind === 'highlight' ? '划线' : '书签';
        lines.push(`- **[${tag}] ${bm.chapterTitle} (${bm.label})**：${bm.snippet}`);
      });
      const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
      downloadOrShareBlob(blob, `${book.title}-笔记.md`).catch(() => {});
      showToast('已导出 Markdown 笔记');
    });
  }

  // Full-book search
  if (dom.bookFulltextInput && dom.searchResultList) {
    let searchTimer = null;
    dom.bookFulltextInput.addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        const q = (e.target.value || '').trim().toLowerCase();
        dom.searchResultList.innerHTML = '';
        const book = getActiveBook();
        if (!q || !book || book.type !== 'tts') return;
        const matches = [];
        for (let ci = 0; ci < book.chapters.length && matches.length < 40; ci++) {
          const ch = book.chapters[ci];
          const { allSentences } = buildChapterSpeechData(ch);
          for (let si = 0; si < allSentences.length && matches.length < 40; si++) {
            if (allSentences[si].toLowerCase().includes(q)) {
              matches.push({ ci, si, chapterTitle: ch.title, text: allSentences[si] });
            }
          }
        }
        if (!matches.length) {
          const empty = document.createElement('li');
          empty.className = 'hint-text';
          empty.textContent = '未找到匹配内容';
          dom.searchResultList.appendChild(empty);
          return;
        }
        matches.forEach((m) => {
          const li = document.createElement('li');
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'search-result-item';
          const meta = document.createElement('div');
          meta.className = 'search-result-meta';
          meta.textContent = `${m.chapterTitle} · 第 ${m.si + 1} 句`;
          const body = document.createElement('div');
          body.textContent = m.text;
          btn.append(meta, body);
          btn.addEventListener('click', async () => {
            book.progress.chapterIndex = m.ci;
            book.progress.sentenceIndex = m.si;
            state.userScrolledAway = false;
            if (dom.btnJumpCurrent) dom.btnJumpCurrent.hidden = true;
            await loadChapter(book, m.ci, false);
            highlightSentence(m.si, true, m.ci);
            closeMobileDrawers();
          });
          li.appendChild(btn);
          dom.searchResultList.appendChild(li);
        });
      }, 220);
    });
  }

  // Helper: call Worker /v1/ai/assist
  const callAiAssist = async (mode, text, context = '') => {
    const book = getActiveBook();
    const ch = book?.chapters?.[book.progress?.chapterIndex || 0];
    const base = CF_TTS_ENDPOINT.replace(/\/v1\/audio\/speech$/, '');
    const headers = { 'Content-Type': 'application/json' };
    if (state.appAccessToken) headers['X-App-Token'] = state.appAccessToken;
    if (state.geminiApiKey) headers['X-Gemini-Api-Key'] = state.geminiApiKey;
    dom.aiAssistModal.hidden = false;
    dom.aiOutputBox.textContent = '正在分析…';
    try {
      const resp = await fetch(`${base}/v1/ai/assist`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mode,
          text,
          context,
          bookTitle: book?.title || '',
          chapterTitle: ch?.title || ''
        })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        dom.aiOutputBox.textContent = data.error || data.message || `请求失败 (HTTP ${resp.status})`;
        return;
      }
      dom.aiOutputBox.textContent = data.result;
    } catch (err) {
      dom.aiOutputBox.textContent = `网络错误：${err.message}`;
    }
  };

  if (dom.btnAiAssist && dom.aiAssistModal) {
    dom.btnAiAssist.addEventListener('click', () => {
      dom.aiAssistModal.hidden = false;
      dom.aiOutputBox.textContent = '选择上方功能开始分析';
    });
    document.getElementById('btn-close-ai-assist')?.addEventListener('click', () => {
      dom.aiAssistModal.hidden = true;
    });
    dom.aiAssistModal.addEventListener('click', (e) => {
      if (e.target === dom.aiAssistModal) dom.aiAssistModal.hidden = true;
    });
    document.getElementById('btn-ai-summary')?.addEventListener('click', () => {
      const book = getActiveBook();
      const ch = book?.chapters?.[book.progress?.chapterIndex || 0];
      const text = (ch?.content || '').trim();
      if (!text) {
        dom.aiAssistModal.hidden = false;
        dom.aiOutputBox.textContent = '当前章节暂无可供分析的文字内容（纯有声书暂不支持 AI 摘要）';
        return;
      }
      callAiAssist('summary', text);
    });
    document.getElementById('btn-ai-recap')?.addEventListener('click', () => {
      const book = getActiveBook();
      if (!book) return;
      const idx = book.progress?.sentenceIndex || 0;
      const readText = state.sentences.slice(Math.max(0, idx - 25), idx + 1).join('\n');
      const recapText = (readText || book.chapters[book.progress.chapterIndex || 0]?.content || '').trim();
      if (!recapText) {
        dom.aiAssistModal.hidden = false;
        dom.aiOutputBox.textContent = '当前章节暂无可供分析的文字内容（纯有声书暂不支持前情回顾）';
        return;
      }
      callAiAssist('recap', recapText);
    });
  }

  // Selection floating toolbar: 划线笔记 & AI 释义
  const hideSelectionBar = () => {
    if (dom.selectionToolbar) dom.selectionToolbar.hidden = true;
    state.selectedHighlight = null;
  };
  document.addEventListener('selectionchange', () => {
    if (!dom.selectionToolbar || !dom.readerContent) return;
    const sel = window.getSelection();
    const txt = sel ? sel.toString().trim() : '';
    if (!txt || txt.length > 500 || !sel.rangeCount) {
      hideSelectionBar();
      return;
    }
    const range = sel.getRangeAt(0);
    if (!dom.readerContent.contains(range.commonAncestorContainer)) {
      hideSelectionBar();
      return;
    }
    const rect = range.getBoundingClientRect();
    const anchorEl = range.startContainer.nodeType === 1
      ? range.startContainer
      : range.startContainer.parentElement;
    const sentEl = anchorEl?.closest?.('.sentence');
    state.selectedHighlight = {
      text: txt,
      chapterIndex: sentEl ? Number(sentEl.dataset.chapterIndex) : (getActiveBook()?.progress?.chapterIndex || 0),
      sentenceIndex: sentEl ? Number(sentEl.dataset.index) : (getActiveBook()?.progress?.sentenceIndex || 0),
      context: sentEl?.textContent || ''
    };
    const left = Math.max(12, Math.min(window.innerWidth - 180, rect.left + rect.width / 2 - 80));
    const top = Math.max(66, rect.top - 44);
    dom.selectionToolbar.style.left = `${left}px`;
    dom.selectionToolbar.style.top = `${top}px`;
    dom.selectionToolbar.hidden = false;
  });

  document.getElementById('btn-sel-highlight')?.addEventListener('click', async () => {
    const info = state.selectedHighlight;
    const book = getActiveBook();
    if (!info || !book) return;
    const ch = book.chapters[info.chapterIndex];
    book.bookmarks = book.bookmarks || [];
    book.bookmarks.unshift({
      kind: 'highlight',
      chapterIndex: info.chapterIndex,
      chapterTitle: ch?.title || '',
      sentenceIndex: info.sentenceIndex,
      label: `第 ${info.sentenceIndex + 1} 句`,
      snippet: info.text
    });
    await dbPutBookMeta(book);
    renderBookmarks(book);
    const el = dom.readerContent.querySelector(
      `.sentence[data-chapter-index="${info.chapterIndex}"][data-index="${info.sentenceIndex}"]`
    );
    if (el) el.classList.add('is-highlighted');
    window.getSelection()?.removeAllRanges();
    hideSelectionBar();
    showToast('已保存划线笔记');
  });

  document.getElementById('btn-sel-define')?.addEventListener('click', () => {
    const info = state.selectedHighlight;
    if (!info) return;
    window.getSelection()?.removeAllRanges();
    hideSelectionBar();
    callAiAssist('define', info.text, info.context);
  });

  // Helper: pick active voiceId for caching/export
  const resolveVoiceForSentence = (text) => {
    if (state.selectedVoiceURI.startsWith('ai-free:')) {
      let v = state.selectedVoiceURI.replace('ai-free:', '');
      if (!v.startsWith('fish:') && !v.startsWith('gemini:') && /[\u4e00-\u9fa5]/.test(text) && v.startsWith('en-') && !v.includes('Multilingual')) {
        v = EN_MALE_VOICES.has(v) ? 'en-US-AndrewMultilingualNeural' : 'en-US-AvaMultilingualNeural';
      }
      return v;
    }
    const hasZh = /[\u4e00-\u9fa5]/.test(text);
    const hasEn = /[a-zA-Z]/.test(text);
    return !hasZh && hasEn ? 'en-US-AriaNeural' : 'zh-CN-XiaoxiaoNeural';
  };

  // Offline cache current chapter (serial to avoid rate-limit storms)
  if (dom.btnCacheChapter) {
    dom.btnCacheChapter.addEventListener('click', async () => {
      if (state.cachingChapter) {
        state.cacheAbortController?.abort();
        state.cachingChapter = false;
        dom.cacheChapterLabel.textContent = '缓存本章';
        showToast('已取消缓存');
        return;
      }
      const book = getActiveBook();
      if (!book || book.type !== 'tts' || !state.sentences.length) return;
      state.cachingChapter = true;
      const ac = new AbortController();
      state.cacheAbortController = ac;
      const chIdx = book.progress.chapterIndex || 0;
      const total = state.sentences.length;
      let done = 0;
      for (const s of state.sentences) {
        if (ac.signal.aborted) break;
        dom.cacheChapterLabel.textContent = `${done}/${total}`;
        try {
          await fetchFreeAiTTSBuffer(s, resolveVoiceForSentence(s), ac.signal, {
            bookId: book.id,
            chapterIndex: chIdx
          });
          done += 1;
        } catch {
          if (ac.signal.aborted) break;
          showToast(`缓存中断（已完成 ${done}/${total}）`);
          break;
        }
      }
      state.cachingChapter = false;
      state.cacheAbortController = null;
      dom.cacheChapterLabel.textContent = done === total ? '已缓存' : '缓存本章';
      if (done === total) showToast(`本章 ${total} 句已离线缓存`);
    });
  }

  // Export current chapter as WAV audiobook file
  if (dom.btnExportChapter) {
    dom.btnExportChapter.addEventListener('click', async () => {
      const book = getActiveBook();
      if (!book || book.type !== 'tts' || !state.sentences.length) return;
      const chIdx = book.progress.chapterIndex || 0;
      const ch = book.chapters[chIdx];
      const ctx = ensureAudioContext();
      if (!ctx) {
        showToast('当前浏览器不支持音频解码导出');
        return;
      }
      showToast(`正在合成并导出《${ch.title}》…`);
      const decodedList = [];
      try {
        for (let i = 0; i < state.sentences.length; i++) {
          const s = state.sentences[i];
          const buf = await fetchFreeAiTTSBuffer(s, resolveVoiceForSentence(s), null, {
            bookId: book.id,
            chapterIndex: chIdx
          });
          decodedList.push(await ctx.decodeAudioData(buf.slice(0)));
        }
        const wavBlob = mergeAudioBuffersToWav(decodedList, 24000, 220);
        await downloadOrShareBlob(wavBlob, `${book.title}-${ch.title}.wav`);
        showToast('章节 WAV 音频已导出');
      } catch (err) {
        showToast(`导出失败：${err.message || '请稍后重试'}`);
      }
    });
  }

  // Jump back to active sentence
  if (dom.btnJumpCurrent) {
    dom.btnJumpCurrent.addEventListener('click', () => {
      const book = getActiveBook();
      if (book?.type === 'tts') {
        state.userScrolledAway = false;
        highlightSentence(book.progress.sentenceIndex || 0, true, book.progress.chapterIndex || 0);
        dom.btnJumpCurrent.hidden = true;
      }
    });
  }

  // Settings & Sync Modal
  const refreshCacheStats = async () => {
    const el = document.getElementById('tts-cache-stats');
    if (!el) return;
    const stats = await dbGetTtsCacheStats();
    const mb = (stats.totalBytes / (1024 * 1024)).toFixed(1);
    el.textContent = `已缓存 ${stats.count} 条 · ${mb} MB`;
  };

  const renderCleanupRules = () => {
    const list = document.getElementById('cleanup-rule-list');
    if (!list) return;
    list.innerHTML = '';
    const rules = state.cleanupConfig.rules || [];
    if (!rules.length) {
      const empty = document.createElement('li');
      empty.className = 'hint-text';
      empty.textContent = '暂无自定义替换规则';
      list.appendChild(empty);
      return;
    }
    rules.forEach((r, idx) => {
      const li = document.createElement('li');
      li.className = 'cleanup-rule-item';
      const label = document.createElement('span');
      label.textContent = `${r.isRegex ? '[正则] ' : ''}${r.pattern} → ${r.replacement || '(删除)'}`;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ghost-btn';
      del.textContent = '删除';
      del.addEventListener('click', () => {
        state.cleanupConfig.rules.splice(idx, 1);
        state.ttsPrefetchCache.clear();
        saveSettings();
        renderCleanupRules();
      });
      li.append(label, del);
      list.appendChild(li);
    });
  };

  const syncSettingsModalUI = () => {
    document.getElementById('chk-skip-urls').checked = Boolean(state.cleanupConfig.skipUrls);
    document.getElementById('chk-skip-footnotes').checked = Boolean(state.cleanupConfig.skipFootnotes);
    document.getElementById('chk-skip-decorators').checked = Boolean(state.cleanupConfig.skipDecorators);
    document.getElementById('chk-voice-boost').checked = Boolean(state.voiceBoost);
    document.getElementById('chk-skip-silence').checked = Boolean(state.skipSilence);
    document.getElementById('select-skip-seconds').value = String(state.skipSeconds || 15);
    document.getElementById('webdav-url').value = state.webdav.url || '';
    document.getElementById('webdav-user').value = state.webdav.user || '';
    document.getElementById('webdav-pass').value = state.webdav.pass || '';
    document.getElementById('setting-app-token').value = state.appAccessToken || '';
    document.getElementById('setting-gemini-key').value = state.geminiApiKey || '';
    document.getElementById('setting-fish-key').value = state.fishApiKey || '';
    renderCleanupRules();
    refreshCacheStats();
  };

  if (dom.btnOpenSettings && dom.settingsModal) {
    dom.btnOpenSettings.addEventListener('click', () => {
      syncSettingsModalUI();
      dom.settingsModal.hidden = false;
    });
    document.getElementById('btn-close-settings')?.addEventListener('click', () => {
      dom.settingsModal.hidden = true;
    });
    dom.settingsModal.addEventListener('click', (e) => {
      if (e.target === dom.settingsModal) dom.settingsModal.hidden = true;
    });
    document.querySelectorAll('.settings-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.stab;
        document.querySelectorAll('.settings-tab').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.settings-pane').forEach((p) => p.classList.toggle('active', p.id === `spane-${target}`));
        if (target === 'audio') refreshCacheStats();
      });
    });

    // Export / Import JSON backup
    document.getElementById('btn-export-backup')?.addEventListener('click', () => {
      const payload = buildBackupPayload(state.books, {
        theme: state.theme,
        speed: state.speed,
        volume: state.volume,
        fontSize: state.fontSize,
        cleanupConfig: state.cleanupConfig,
        voiceBoost: state.voiceBoost,
        skipSilence: state.skipSilence,
        skipSeconds: state.skipSeconds
      });
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      downloadOrShareBlob(blob, `moyun-backup-${new Date().toISOString().slice(0, 10)}.json`).catch(() => {});
      showToast('已导出 JSON 备份');
    });

    const backupInput = document.getElementById('backup-file-input');
    document.getElementById('btn-import-backup')?.addEventListener('click', () => backupInput?.click());
    backupInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const remote = JSON.parse(await file.text());
        const merged = mergeBackupPayload(state.books, remote);
        for (const b of merged.books) {
          if (b.type !== 'audio') await dbPutBook(b);
        }
        state.books = await dbGetAllBooks();
        renderLibrary();
        showToast(`已恢复（新增 ${merged.addedCount}，更新 ${merged.updatedCount}）`);
      } catch (err) {
        showToast(`恢复失败：${err.message}`);
      }
    });

    // WebDAV Sync
    const saveWebDavFields = () => {
      state.webdav = {
        url: document.getElementById('webdav-url').value.trim(),
        user: document.getElementById('webdav-user').value.trim(),
        pass: document.getElementById('webdav-pass').value
      };
      saveSettings();
    };
    const proxyBase = CF_TTS_ENDPOINT.replace(/\/v1\/audio\/speech$/, '');
    document.getElementById('btn-webdav-save')?.addEventListener('click', () => {
      saveWebDavFields();
      showToast('WebDAV 配置已保存');
    });
    document.getElementById('btn-webdav-push')?.addEventListener('click', async () => {
      saveWebDavFields();
      if (!state.webdav.url) {
        showToast('请先填写 WebDAV 文件 URL');
        return;
      }
      try {
        const payload = buildBackupPayload(state.books, {
          theme: state.theme,
          speed: state.speed,
          fontSize: state.fontSize,
          cleanupConfig: state.cleanupConfig
        });
        const resp = await webdavRequest({
          url: state.webdav.url,
          username: state.webdav.user,
          password: state.webdav.pass,
          method: 'PUT',
          body: JSON.stringify(payload),
          proxyBase,
          appToken: state.appAccessToken
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        showToast('WebDAV 上传同步成功');
      } catch (err) {
        showToast(`上传失败：${err.message}`);
      }
    });
    document.getElementById('btn-webdav-pull')?.addEventListener('click', async () => {
      saveWebDavFields();
      if (!state.webdav.url) {
        showToast('请先填写 WebDAV 文件 URL');
        return;
      }
      try {
        const resp = await webdavRequest({
          url: state.webdav.url,
          username: state.webdav.user,
          password: state.webdav.pass,
          method: 'GET',
          proxyBase,
          appToken: state.appAccessToken
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const remote = await resp.json();
        const merged = mergeBackupPayload(state.books, remote);
        for (const b of merged.books) {
          if (b.type !== 'audio') await dbPutBook(b);
        }
        state.books = await dbGetAllBooks();
        renderLibrary();
        showToast(`同步合并完成（新增 ${merged.addedCount}，更新 ${merged.updatedCount}）`);
      } catch (err) {
        showToast(`拉取失败：${err.message}`);
      }
    });

    // Cleanup rules
    ['chk-skip-urls', 'chk-skip-footnotes', 'chk-skip-decorators'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', () => {
        state.cleanupConfig.skipUrls = document.getElementById('chk-skip-urls').checked;
        state.cleanupConfig.skipFootnotes = document.getElementById('chk-skip-footnotes').checked;
        state.cleanupConfig.skipDecorators = document.getElementById('chk-skip-decorators').checked;
        state.ttsPrefetchCache.clear();
        saveSettings();
      });
    });
    document.getElementById('btn-add-rule')?.addEventListener('click', () => {
      const pattern = document.getElementById('rule-pattern').value.trim();
      const replacement = document.getElementById('rule-replacement').value;
      const isRegex = document.getElementById('rule-is-regex').checked;
      if (!pattern) return;
      if (isRegex) {
        try { new RegExp(pattern); } catch {
          showToast('正则表达式语法无效');
          return;
        }
      }
      state.cleanupConfig.rules.push({ enabled: true, pattern, replacement, isRegex });
      document.getElementById('rule-pattern').value = '';
      document.getElementById('rule-replacement').value = '';
      state.ttsPrefetchCache.clear();
      saveSettings();
      renderCleanupRules();
    });

    // Audio & Offline
    document.getElementById('chk-voice-boost')?.addEventListener('change', (e) => {
      state.voiceBoost = e.target.checked;
      if (state.voiceBoostChain) state.voiceBoostChain.setEnabled(state.voiceBoost);
      const nativeBridge = getNativeIosBridge();
      if (nativeBridge) {
        try {
          nativeBridge.postMessage({ type: 'setNativeVoiceBoost', enabled: Boolean(state.voiceBoost) });
        } catch (_) {}
      }
      saveSettings();
    });
    document.getElementById('chk-skip-silence')?.addEventListener('change', (e) => {
      state.skipSilence = e.target.checked;
      saveSettings();
    });
    document.getElementById('select-skip-seconds')?.addEventListener('change', (e) => {
      state.skipSeconds = Number(e.target.value) || 15;
      saveSettings();
    });
    document.getElementById('btn-clear-tts-cache')?.addEventListener('click', async () => {
      await dbClearTtsCache();
      state.ttsPrefetchCache.clear();
      await refreshCacheStats();
      showToast('已清空离线语音缓存');
    });

    // Security & Keys
    document.getElementById('btn-save-security')?.addEventListener('click', () => {
      state.appAccessToken = document.getElementById('setting-app-token').value.trim();
      state.geminiApiKey = document.getElementById('setting-gemini-key').value.trim();
      state.fishApiKey = document.getElementById('setting-fish-key').value.trim();
      state.geminiFallbackUntil = 0;
      state.geminiFallbackNotifiedAt = 0;
      saveSettings();
      dom.settingsModal.hidden = true;
      showToast('已保存口令与密钥配置');
    });
  }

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
    let touchStartY = 0;
    const markUserScrolledAway = () => {
      if (state.isPlaying && getActiveBook()?.type === 'tts') {
        state.userScrolledAway = true;
        if (dom.btnJumpCurrent) dom.btnJumpCurrent.hidden = false;
      }
    };
    dom.readerView.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches[0]) touchStartY = e.touches[0].clientY;
    }, { passive: true });
    dom.readerView.addEventListener('touchmove', (e) => {
      if (e.touches && e.touches[0] && Math.abs(e.touches[0].clientY - touchStartY) > 10) {
        markUserScrolledAway();
      }
    }, { passive: true });
    dom.readerView.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > 0) markUserScrolledAway();
    }, { passive: true });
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
          book.progress.updatedAt = Date.now();
          const loaded = state.loadedChapters.get(visibleIdx);
          if (loaded) state.sentences = loaded;
          updateTTSProgressUI(0, state.sentences.length);
          clearTimeout(state.scrollSaveTimer);
          state.scrollSaveTimer = setTimeout(() => {
            renderLibrary();
            dbSaveProgress(book.id, book.progress);
          }, 300);
        }

        // 长书 DOM 窗口回收 + 「回到当前句」浮动胶囊
        pruneDistantChapterBlocks();
        if (dom.btnJumpCurrent) {
          const activeEl = dom.readerContent.querySelector('.sentence.active');
          if (activeEl) {
            const ar = activeEl.getBoundingClientRect();
            const vr = dom.readerView.getBoundingClientRect();
            const outOfView = ar.bottom < vr.top + 40 || ar.top > vr.bottom - 40;
            const awayFromCenter = Math.abs((ar.top + ar.bottom) / 2 - (vr.top + vr.bottom) / 2) > vr.height * 0.28;
            if (state.isPlaying && Date.now() - state.lastProgrammaticScrollAt > 700 && (outOfView || awayFromCenter)) {
              state.userScrolledAway = true;
            }
            const shouldShow = (state.isPlaying && state.userScrolledAway) || outOfView;
            dom.btnJumpCurrent.hidden = !shouldShow;
          } else {
            dom.btnJumpCurrent.hidden = !(state.isPlaying && state.userScrolledAway);
          }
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

  wireEvents();

  let books = [];
  try {
    books = await Promise.race([
      dbGetAllBooks(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('DB_UPGRADE_BLOCKED')), 4000))
    ]);
    if (!books.length) {
      for (const sample of SAMPLE_BOOKS) {
        await dbPutBook(sample);
      }
      books = [...SAMPLE_BOOKS];
    }
  } catch (err) {
    if (err?.message === 'DB_UPGRADE_BLOCKED') {
      showToast('检测到旧标签页占用书库，已先加载默认书籍；关闭旧标签后刷新即可同步');
    }
    books = [...SAMPLE_BOOKS];
  }
  state.books = books;

  const initialId =
    state.books.find((b) => b.id === state.activeBookId)?.id || state.books[0]?.id || null;
  await selectBook(initialId, false);

  const isCustomAppScheme = location.protocol === 'moyun:' || location.protocol === 'capacitor:';
  if ('serviceWorker' in navigator && !isCustomAppScheme) {
    navigator.serviceWorker.register('./sw.js?v=29').then((reg) => {
      reg.update().catch(() => {});
    }).catch(() => {});
  }

  window.__moyunNativeAudioEvent = (raw) => {
    const ev = typeof raw === 'string' ? JSON.parse(raw) : (raw || {});
    const meta = state.nativeActiveAudio;
    if (!meta || ev.sessionId !== meta.sessionId || ev.sessionId !== state.ttsSessionId) return;
    if (ev.type === 'started') {
      if (ev.duration) startSentenceProgressAnim(meta.chapterIdx, meta.index, ev.duration);
    } else if (ev.type === 'ended') {
      if (state.isPlaying) speakFromSentence(meta.index + 1);
    } else if (ev.type === 'error') {
      if (state.isPlaying) {
        const book = getActiveBook();
        const text = state.sentences[meta.index] || '';
        const nativeBridge = getNativeIosBridge();
        if (nativeBridge && text && !meta.usedSpeechFallback) {
          meta.usedSpeechFallback = true;
          showToast('云端音频解码失败，已切换本机原生语音');
          nativeBridge.postMessage({
            type: 'speakNativeText',
            text,
            lang: /[\u4e00-\u9fa5]/.test(text) ? 'zh-CN' : 'en-US',
            rate: state.speed,
            volume: state.isMuted ? 0 : state.volume,
            sessionId: meta.sessionId
          });
        } else {
          stopPlayback();
          showToast(ev.message ? `播放失败：${ev.message}` : '音频播放失败');
        }
      }
    }
  };

  window.__moyunNativeCommand = async (raw) => {
    const cmd = typeof raw === 'string' ? JSON.parse(raw) : (raw || {});
    const type = cmd.type;
    const book = getActiveBook();
    if (type === 'play') {
      if (!state.isPlaying) startPlayback();
    } else if (type === 'pause') {
      if (state.isPlaying) stopPlayback();
    } else if (type === 'toggle') {
      togglePlayPause();
    } else if (type === 'nextChapter' && book) {
      await jumpToChapter((book.progress.chapterIndex || 0) + 1, state.isPlaying);
    } else if (type === 'prevChapter' && book) {
      await jumpToChapter((book.progress.chapterIndex || 0) - 1, state.isPlaying);
    } else if (type === 'skipForward') {
      skipStep(1);
    } else if (type === 'skipBackward') {
      skipStep(-1);
    } else if (type === 'selectBook' && cmd.bookId) {
      await selectBook(cmd.bookId, cmd.autoPlay !== false);
    } else if (type === 'selectChapter' && book && Number.isInteger(cmd.chapterIndex)) {
      await jumpToChapter(cmd.chapterIndex, cmd.autoPlay !== false);
    } else if (type === 'setSpeed' && Number.isFinite(Number(cmd.speed))) {
      const s = Math.round(Math.max(0.5, Math.min(3.0, Number(cmd.speed))) * 100) / 100;
      state.speed = s;
      dom.btnSpeed.textContent = `${Number.isInteger(s) ? s.toFixed(1) : s}x`;
      saveSettings();
      if (book?.type === 'audio') {
        state.audioEl.playbackRate = s;
      } else if (book?.type === 'tts' && state.isPlaying) {
        speakFromSentence(book.progress.sentenceIndex || 0);
      }
      syncNativeNowPlaying();
    }
  };
  syncNativeLibrary();
  syncNativeNowPlaying();
}

init();
