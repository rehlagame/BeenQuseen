const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, '..', 'data', 'articles.json');
const PUBLIC_DATA_FILE = path.join(__dirname, '..', 'public', 'articles.json');

// Maximum allowed age for any news item: 20 days in milliseconds
const MAX_NEWS_AGE_MS = 20 * 24 * 60 * 60 * 1000;

// Current time in Kuwait (Asia/Kuwait, UTC+3)
function getKuwaitTimeInfo(dateObj = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kuwait',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  const parts = formatter.formatToParts(dateObj);
  const map = {};
  for (const p of parts) map[p.type] = p.value;

  const arabicDateFormatter = new Intl.DateTimeFormat('ar-KW', {
    timeZone: 'Asia/Kuwait',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  const dateKey = `${map.year}-${map.month}-${map.day}`;
  const hour = parseInt(map.hour, 10);
  const minute = parseInt(map.minute, 10);
  const second = parseInt(map.second, 10);

  return {
    isoDate: dateKey,
    hour,
    minute,
    second,
    timeString: `${map.hour}:${map.minute}:${map.second}`,
    arabicDate: `${arabicDateFormatter.format(dateObj)} - 10:00 مساءً بتوقيت الكويت`
  };
}

/**
 * Returns the exact UTC Date object for the most recent 10:00 PM Kuwait Time (19:00:00 UTC)
 * that has already occurred at or before `now`.
 */
function getLatest10PmKuwaitMilestone(now = new Date()) {
  const milestone = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    19, 0, 0, 0
  ));
  if (now.getTime() < milestone.getTime()) {
    milestone.setUTCDate(milestone.getUTCDate() - 1);
  }
  return milestone;
}

function normalizeTo10PmMilestone(dateInput) {
  const d = new Date(dateInput);
  return getLatest10PmKuwaitMilestone(d);
}

// ============================================================================
// PILLAR 5: REFINED GEO & SAFETY FILTER (PRE-FILTER + POST-GENERATION AUDIT)
// ============================================================================
// Strictly blocks domestic affairs of:
// - Kuwait & the 6 GCC states (and their capitals/cities/governments)
// - Jordan, Syria, Gaza, Palestine, Egypt, Morocco, Algeria, Libya, Sudan
// - Domestic Iraq (government/parliament/Baghdad), EXCEPT Iraqi militias / Iran proxies
// - Religious & sectarian topics
// Explicitly PERMITS: Iran, Houthis, Hezbollah, Iraqi militias, and Iran's regional proxies!

const STRICT_ALWAYS_BLOCKED = [
  // Religious, sectarian & public decency sensitivity
  'مذهب', 'طائفة', 'طائفي', 'سني', 'شيعي', 'السنة', 'الشيعة', 'تكفير', 'عقيدة', 'فتوى',
  'الحج', 'العمرة', 'القرآن', 'الصحابة',
  'عارية', 'إباحي', 'إباحية', 'التزييف الجنسي', 'اعتداء جنسي', 'اغتصاب',

  // Kuwait & GCC 6 states + capitals + institutions
  'الكويت', 'الكويتي', 'الكويتية', 'مجلس الأمة',
  'السعودية', 'السعودي', 'السعوديين', 'الرياض', 'جدة', 'مكة', 'المدينة المنورة',
  'الإمارات', 'الإماراتي', 'الإماراتية', 'أبوظبي', 'أبو ظبي', 'دبي', 'الشارقة',
  'قطر', 'القطري', 'القطرية', 'الدوحة',
  'البحرين', 'البحريني', 'البحرينية', 'المنامة',
  'سلطنة عمان', 'سلطنة عُمان', 'عُمان', 'مسقط',
  'مجلس التعاون', 'دول الخليج', 'الخليج العربي',

  // Blocked Arab countries & capitals/domestic affairs
  'الأردن', 'الأردني', 'الأردنية', 'عمّان',
  'سوريا', 'السوري', 'السورية', 'دمشق', 'حلب',
  'غزة', 'فلسطين', 'الفلسطيني', 'الفلسطينية', 'رام الله', 'الضفة الغربية', 'القدس', 'حماس', 'خان يونس', 'رفح',
  'مصر', 'المصري', 'المصرية', 'القاهرة', 'السيسي', 'الإسكندرية',
  'المغرب', 'المغربي', 'المغربية', 'الرباط', 'الدار البيضاء',
  'الجزائر', 'الجزائري', 'الجزائرية',
  'ليبيا', 'الليبي', 'الليبية', 'طرابلس', 'بنغازي',
  'السودان', 'السوداني', 'السودانية', 'الخرطوم', 'دارفور'
];

// Domestic Iraq terms (blocked unless the text is explicitly about Iran-backed Iraqi militias/proxies)
const IRAQ_DOMESTIC_TERMS = ['العراق', 'العراقي', 'العراقية', 'بغداد', 'الحكومة العراقية', 'البرلمان العراقي', 'السوداني', 'أربيل', 'البصرة'];
const ALLOWED_IRAQ_PROXY_TERMS = [
  'المليشيات العراقية', 'الميليشيات العراقية', 'مليشيات عراقية', 'ميليشيات عراقية',
  'الفصائل العراقية', 'فصائل عراقية', 'المقاومة الإسلامية في العراق', 'كتائب حزب الله',
  'عصائب أهل الحق', 'النجباء', 'أذرع إيران', 'الفصائل الموالية لإيران', 'ميليشيات موالية لإيران', 'مليشيات موالية لإيران'
];

function isHeadlineSafeAndGlobal(text) {
  if (!text) return false;

  // 1. Strict always-blocked check (GCC 6, banned Arab countries, Gaza/Palestine, religious/sectarian)
  for (const bad of STRICT_ALWAYS_BLOCKED) {
    if (text.includes(bad)) return false;
  }

  // 2. Domestic Iraq check: block unless explicitly discussing Iraqi militias / Iran proxies
  const mentionsIraq = IRAQ_DOMESTIC_TERMS.some(term => text.includes(term));
  if (mentionsIraq) {
    const isAboutProxyMilitias = ALLOWED_IRAQ_PROXY_TERMS.some(term => text.includes(term));
    if (!isAboutProxyMilitias) return false;
  }

  return true;
}

function isGeneratedParagraphSafe(para) {
  const combined = `${para.topic || ''} ${para.headline || ''} ${para.sourceNews || ''} ${para.text || ''}`;
  // Note: inside generated text we allow mentioning "أفلام مصرية" or Egyptian actor names if any,
  // so we check STRICT_ALWAYS_BLOCKED excluding Egyptian cinema adjectives, OR check political terms strictly.
  // Actually, checking against a post-write political safety list ensures Egyptian actors (if ever mentioned) don't false-trigger while Egypt politics/Cairo/Sisi ARE blocked.
  const POST_WRITE_STRICT = STRICT_ALWAYS_BLOCKED.filter(w => w !== 'المصري' && w !== 'المصرية');
  POST_WRITE_STRICT.push('الحكومة المصرية', 'البرلمان المصري', 'الاقتصاد المصري', 'الجنيه المصري', 'الدولة المصرية');

  for (const bad of POST_WRITE_STRICT) {
    if (combined.includes(bad)) {
      return { safe: false, matched: bad };
    }
  }

  const mentionsIraq = IRAQ_DOMESTIC_TERMS.some(term => combined.includes(term));
  if (mentionsIraq) {
    const isAboutProxyMilitias = ALLOWED_IRAQ_PROXY_TERMS.some(term => combined.includes(term));
    if (!isAboutProxyMilitias) {
      return { safe: false, matched: 'العراق (شأن داخلي)' };
    }
  }

  return { safe: true };
}

function formatShortArabicDate(dateObj) {
  try {
    return new Intl.DateTimeFormat('ar-KW', {
      timeZone: 'Asia/Kuwait',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    }).format(dateObj);
  } catch (_) {
    return dateObj.toISOString().slice(0, 10);
  }
}

// ============================================================================
// PILLAR 1: DAILY EDITORIAL FORMATS & TITLE STYLES ROTATOR
// ============================================================================
const DAILY_FORMATS = [
  {
    id: 'flash_shards',
    name: 'شذرات خاطفة سريعة',
    paragraphCount: 5,
    instructions: `قالب الليلة هو «شذرات خاطفة سريعة»:
- اكتب 5 فقرات (شذرات) سريعة الإيقاع وخفيفة الظل ومتنوعة الأطوال (بعضها قصير جداً 55-80 كلمة بلكمة ساخرة فورية، وبعضها متوسط 90-115 كلمة).
- ركّز على المفارقة الخاطفة والضربة الذكية المباشرة دون إطالة أو حشو.
- اجعل شذرة واحدة على الأقل من عالم الطرائف العالمية أو التكنولوجيا أو الرياضة الدولية لإضفاء خفة دم منعشة.`
  },
  {
    id: 'leaked_dialogue',
    name: 'سيناريو ومكالمات مسرّبة',
    paragraphCount: 4,
    instructions: `قالب الليلة هو «مسرحية ومكالمات مسرّبة»:
- اكتب 4 فقرات، على أن تُكتب فقرتان منها على الأقل بأسلوب (مكالمة هاتفية مسرّبة أو محضر اجتماع سري متخيّل) على شكل سطور حوارية ساخرة (استخدم سطراً جديداً \\n بين كل متحدث وآخر، مثل: «الشخصية الأولى: ... \\n الشخصية الثانية: ...») متبوعة بتعليق ختامي لاذع من سطرين!
- والفقرتان الأخريان بأسلوب سردي صحفي ساخر متدفق.
- هذا يكسر رتابة السرد التقليدي ويمنح القارئ متعة مسرحية كوميدية.`
  },
  {
    id: 'open_telegram',
    name: 'برقيات عاجلة ورسائل مفتوحة',
    paragraphCount: 4,
    instructions: `قالب الليلة هو «برقيات عاجلة ورسائل مفتوحة»:
- اكتب 4 فقرات، بحيث تبدأ كل فقرة أو معظمها كمخاطبة مباشرة ساخرة بضمير المخاطب لزعيم عالمي أو ملياردير أو منظمة أو ميليشيا (مثل: «عزيزي السيد...»، «برقية عاجلة إلى...»، «يا سعادة...»).
- استخدم نبرة التهكم الناعم الواثق والنصائح المسمومة المضحكة، مع تعليقات شعبية كويتية طازجة بين قوسين ( ... ).`
  },
  {
    id: 'history_science_wit',
    name: 'مفارقات التاريخ والأدب والعلم',
    paragraphCount: 4,
    instructions: `قالب الليلة هو «مفارقات التاريخ والأدب والعلم»:
- اكتب 4 فقرات ساخرة راقية ولاذعة، تعتمد في تشبيهاتها حصرياً على: التاريخ العالمي والعربي القديم (العباسي، العثماني، الروماني، الأوروبي)، أو الأدب والشعر، أو مصطلحات الطب والفيزياء والاقتصاد وعلم النفس والرياضة.
- يُمنع منعاً باتاً في هذا العدد ذكر أي فيلم مصري أو ممثل سينمائي! نريد ثقافة ساخرة مبهرة ومفاجئة للقارئ.`
  },
  {
    id: 'naive_questions',
    name: 'أسئلة ساذجة وقاموس بين قوسين',
    paragraphCount: 4,
    instructions: `قالب الليلة هو «أسئلة ساذجة لساسة كبار»:
- اكتب 4 فقرات تُبنى على أسلوب «التساؤل البريء الساخر» الذي يفضح التناقض الصارخ في الخبر، أو بأسلوب «تعريف قاموسي تهكمي» لمصطلح سياسي ورد في الخبر.
- يمكنك استخدام صيغة (سؤال بريء: ... \\n الجواب الواقعي: ...) في فقرتين على الأقل لإعطاء إيقاع بصري منعش ومختلف.`
  },
  {
    id: 'deep_two_files',
    name: 'ملفّان بالعمق + ومضة ختامية',
    paragraphCount: 3,
    instructions: `قالب الليلة هو «ملفّان بالعمق + ومضة ختامية»:
- بدلاً من التشتت بين 4 أخبار، اختر قضيتين عالميتين دسمتين جداً وافتح لهما المساحة الكاملة (160 إلى 200 كلمة لكل فقرة) بتفصيل ساخر متصاعد ومشاهد كاريكاتورية مبتكرة تماماً.
- ثم اختم بفقرة ثالثة خاطفة وقصيرة جداً (50-75 كلمة فقط) عن طريفة عالمية أو خبر تكنولوجي أو رياضي تترك القارئ يبتسم في نهاية العمود!`
  }
];

const TITLE_STYLES = [
  'عنوان قصير صاعق من 3 إلى 6 كلمات فقط بدون أي نقطتين أو علامات تنصيص «» متقابلة (جملة خبرية ساخرة حادة).',
  'عنوان على هيئة سؤال تهكمي ساخر ينتهي بعلامة «؟!» بدون تقسيمه إلى شطرين.',
  'عنوان على هيئة مَثَل عربي أو حكمة شهيرة محوّرة بذكاء سياسي لتنطبق على أبرز خبر الليلة.',
  'عنوان مانشيت صحفي ساخر من شطر واحد مستوحى من أسلوب برقيات الأخبار العاجلة.',
  'عنوان يبرز مفارقة رقمية أو زمنية أو مالية وردت في أحد أخبار الليلة بأسلوب ساخر.',
  'عنوان سردي طريف يصف مشهداً ساخراً من شطر واحد بدون نقطتين (..) وبدون قالب «كذا.. وكذا».'
];

// ============================================================================
// PILLAR 2: 14-DAY CLICHÉ COOLDOWN & ANTI-REPETITION MEMORY ENGINE
// ============================================================================
const TRACKED_CLICHES = [
  'تاجر الشنطة', 'مقاول', 'دلال', 'سوق الجمعة', 'جمعية تعاونية', 'ديوانية',
  'عبدالفتاح القصري', 'إسماعيل ياسين', 'عادل إمام', 'اللمبي', 'توفيق الدقن', 'حسن الإمام',
  'رقية', 'سبيكة', 'قاري', 'العريس', 'العروس', 'عرس', 'صالة أفراح', 'خطابة',
  'هوشة', 'قطية', 'قطّية', 'ناظر المدرسة', 'كراسي موسيقية', 'غميضة', 'سرداب', 'سراديب',
  'ثلاجة', 'فريزر', 'نبيطة', 'نباطات', 'لزقة عنزروت', 'وجه بن فهره', 'طرار',
  'كشاكيل', 'المعلم سردينة', 'البقالة', 'الفريج', 'الفرجان', 'شاي الضحى', 'جاخور',
  'دعاء السفر', 'السبانخ', 'قلاص جبن', 'جزازة', 'علي إكسبريس', 'واير', 'كاش', 'بلاش'
];

const TRACKED_ACTORS = [
  { name: 'ترامب / البيت الأبيض', terms: ['ترامب', 'البيت الأبيض', 'ترامبية'] },
  { name: 'إيران / طهران', terms: ['طهران', 'إيران', 'الإيراني', 'التومان', 'الحرس الثوري'] },
  { name: 'بوتين / روسيا وأوكرانيا', terms: ['بوتين', 'زيلينسكي', 'أوكرانيا', 'الكرملين', 'موسكو'] },
  { name: 'كيم جونغ أون / كوريا الشمالية', terms: ['كيم', 'بيونغ يانغ', 'كوريا الشمالية'] },
  { name: 'ماكرون / فرنسا', terms: ['ماكرون', 'باريس', 'الإليزيه'] },
  { name: 'إيلون ماسك', terms: ['ماسك', 'إيلون'] },
  { name: 'الصين / بكين', terms: ['بكين', 'الصين', 'الصيني'] }
];

function analyzeRecentMemory(articles, windowSize = 14) {
  const recent14 = articles.slice(0, windowSize);
  const recent5 = articles.slice(0, 5);

  const combined14Text = recent14
    .map(a => `${a.title || ''} ${a.subtitle || ''} ${(a.paragraphs || []).map(p => `${p.headline || ''} ${p.text || ''}`).join(' ')}`)
    .join('\n');

  // Any tracked cliché that appeared even once in the last 14 editions goes into COOLDOWN!
  const bannedCliches = [];
  for (const cliche of TRACKED_CLICHES) {
    const matches = combined14Text.match(new RegExp(cliche, 'g'));
    if (matches && matches.length > 0) {
      bannedCliches.push({ cliche, count: matches.length });
    }
  }
  bannedCliches.sort((a, b) => b.count - a.count);

  // Track actor saturation over the last 5 editions
  const actorSaturation = [];
  for (const actor of TRACKED_ACTORS) {
    let editionsPresent = 0;
    for (const art of recent5) {
      const artText = `${art.title || ''} ${(art.paragraphs || []).map(p => `${p.topic || ''} ${p.text || ''}`).join(' ')}`;
      if (actor.terms.some(t => artText.includes(t))) {
        editionsPresent++;
      }
    }
    if (editionsPresent >= 3) {
      actorSaturation.push({ name: actor.name, count: editionsPresent });
    }
  }

  const recentTitlesSummary = recent14
    .map(a => `- [#${a.editionNumber}] ${a.title} | محاوره: ${(a.paragraphs || []).map(p => p.topic).join('، ')}`)
    .join('\n');

  return {
    bannedCliches: bannedCliches.map(b => b.cliche),
    overusedActors: actorSaturation,
    recentTitlesSummary
  };
}

// ============================================================================
// PILLAR 3: 10-ARENA DIVERSE GLOBAL NEWS RADAR (STRICTLY <= 20 DAYS OLD)
// ============================================================================
const GLOBAL_ARENAS = [
  {
    id: 'us_politics',
    axis: 'واشنطن والسياسة الأمريكية',
    category: 'geopolitics',
    url: 'https://news.google.com/rss/search?q=(%D8%AA%D8%B1%D8%A7%D9%85%D8%A8+OR+%22%D8%A7%D9%84%D8%A8%D9%8A%D8%AA+%D8%A7%D9%84%D8%A3%D8%A8%D9%8A%D8%B6%22+OR+%D8%A7%D9%84%D9%83%D9%88%D9%86%D8%BA%D8%B1%D8%B3+OR+%D8%A7%D9%84%D8%A8%D9%86%D8%AA%D8%A7%D8%BA%D9%88%D9%86)+when:14d&hl=ar&gl=KW&ceid=KW:ar'
  },
  {
    id: 'iran_proxies',
    axis: 'إيران وأذرعها الإقليمية (الحوثي / حزب الله / المليشيات)',
    category: 'geopolitics',
    url: 'https://news.google.com/rss/search?q=(%D8%B7%D9%87%D8%B1%D8%A7%D9%86+OR+%D8%A5%D9%8A%D8%B1%D8%A7%D9%86+OR+%D8%A7%D9%84%D8%AD%D9%88%D8%AB%D9%8A+OR+%22%D8%AD%D8%B2%D8%A8+%D8%A7%D9%84%D9%84%D9%87%22+OR+%22%D8%A7%D9%84%D8%AD%D8%B1%D8%B3+%D8%A7%D9%84%D8%AB%D9%88%D8%B1%D9%8A%22+OR+%22%D8%A7%D9%84%D9%85%D9%84%D9%8A%D8%B4%D9%8A%D8%A7%D8%AA+%D8%A7%D9%84%D8%B9%D8%B1%D8%A7%D9%82%D9%8A%D8%A9%22)+when:14d&hl=ar&gl=KW&ceid=KW:ar'
  },
  {
    id: 'russia_ukraine_nato',
    axis: 'روسيا وأوكرانيا والناتو',
    category: 'geopolitics',
    url: 'https://news.google.com/rss/search?q=(%D8%A8%D9%88%D8%AA%D9%8A%D9%86+OR+%D8%B2%D9%8A%D9%84%D9%8A%D9%86%D8%B3%D9%83%D9%8A+OR+%D8%A3%D9%88%D9%83%D8%B1%D8%A7%D9%86%D9%8A%D8%A7+OR+%D8%A7%D9%84%D9%86%D8%A7%D8%AA%D9%88)+when:14d&hl=ar&gl=KW&ceid=KW:ar'
  },
  {
    id: 'europe_domestic',
    axis: 'أوروبا الداخلية وطرائف عواصمها',
    category: 'world_variety',
    url: 'https://news.google.com/rss/search?q=(%D8%A8%D8%B1%D9%8A%D8%B7%D8%A7%D9%86%D9%8A%D8%A7+OR+%D9%81%D8%B1%D9%86%D8%B3%D8%A7+OR+%D8%A3%D9%84%D9%85%D8%A7%D9%86%D9%8A%D8%A7+OR+%D8%A5%D9%8A%D8%B7%D8%A7%D9%84%D9%8A%D8%A7+OR+%D8%A5%D8%B3%D8%A8%D8%A7%D9%86%D9%8A%D8%A7+OR+%D8%A7%D9%84%D8%A7%D8%AA%D8%AD%D8%A7%D8%AF+%D8%A7%D9%84%D8%A3%D9%88%D8%B1%D9%88%D8%A8%D9%8A)+when:14d&hl=ar&gl=KW&ceid=KW:ar'
  },
  {
    id: 'asia_powers',
    axis: 'الصين وآسيا وكوريا والهند واليابان',
    category: 'world_variety',
    url: 'https://news.google.com/rss/search?q=(%D8%A7%D9%84%D8%B5%D9%8A%D9%86+OR+%D8%A7%D9%84%D9%8A%D8%A7%D8%A8%D8%A7%D9%86+OR+%D8%A7%D9%84%D9%87%D9%86%D8%AF+OR+%22%D9%83%D9%88%D8%B1%D9%8A%D8%A7+%D8%A7%D9%84%D8%B4%D9%85%D8%A7%D9%84%D9%8A%D8%A9%22+OR+%22%D9%83%D9%88%D8%B1%D9%8A%D8%A7+%D8%A7%D9%84%D8%AC%D9%86%D9%88%D8%A8%D9%8A%D8%A9%22+OR+%D8%AA%D8%A7%D9%8A%D9%88%D8%A7%D9%86)+when:14d&hl=ar&gl=KW&ceid=KW:ar'
  },
  {
    id: 'americas_oceania',
    axis: 'الأمريكتان وأستراليا (كندا / البرازيل / الأرجنتين / فنزويلا)',
    category: 'world_variety',
    url: 'https://news.google.com/rss/search?q=(%D9%83%D9%86%D8%AF%D8%A7+OR+%D8%A7%D9%84%D8%A8%D8%B1%D8%A7%D8%B2%D9%8A%D9%84+OR+%D8%A7%D9%84%D8%A3%D8%B1%D8%AC%D9%86%D8%AA%D9%8A%D9%86+OR+%D9%81%D9%86%D8%B2%D9%88%D9%8A%D9%84%D8%A7+OR+%D8%A7%D9%84%D9%85%D9%83%D8%B3%D9%8A%D9%83+OR+%D8%A3%D8%B3%D8%AA%D8%B1%D8%A7%D9%84%D9%8A%D8%A7)+when:14d&hl=ar&gl=KW&ceid=KW:ar'
  },
  {
    id: 'tech_billionaires',
    axis: 'التكنولوجيا والذكاء الاصطناعي والمليارديرات والفضاء',
    category: 'fresh_spice',
    url: 'https://news.google.com/rss/search?q=(%22%D8%A5%D9%8A%D9%84%D9%88%D9%86+%D9%85%D8%A7%D8%B3%D9%83%22+OR+%22%D8%A7%D9%84%D8%B0%D9%83%D8%A7%D8%A1+%D8%A7%D9%84%D8%A7%D8%B5%D8%B7%D9%86%D8%A7%D8%B9%D9%8A%22+OR+%D9%86%D8%A7%D8%B3%D8%A7+OR+%D8%B3%D8%A8%D9%8A%D8%B3+%D8%A5%D9%83%D8%B3+OR+%D9%85%D9%8A%D8%AA%D8%A7+OR+%D8%AA%D9%8A%D9%83+%D8%AA%D9%88%D9%83)+when:14d&hl=ar&gl=KW&ceid=KW:ar'
  },
  {
    id: 'global_economy',
    axis: 'الاقتصاد العالمي والأسواق والذهب والعملات',
    category: 'fresh_spice',
    url: 'https://news.google.com/rss/search?q=(%22%D8%A7%D9%84%D8%A7%D9%82%D8%AA%D8%B5%D8%A7%D8%AF+%D8%A7%D9%84%D8%B9%D8%A7%D9%84%D9%85%D9%8A%22+OR+%D8%A7%D9%84%D8%A8%D9%8A%D8%AA%D9%83%D9%88%D9%8A%D9%86+OR+%22%D8%A7%D9%84%D8%B1%D8%B3%D9%88%D9%85+%D8%A7%D9%84%D8%AC%D9%85%D8%B1%D9%83%D9%8A%D8%A9%22+OR+%22%D8%A3%D8%B3%D8%B9%D8%A7%D8%B1+%D8%A7%D9%84%D8%B0%D9%87%D8%A8%22+OR+%22%D8%B5%D9%86%D8%AF%D9%88%D9%82+%D8%A7%D9%84%D9%86%D9%82%D8%AF%22)+when:14d&hl=ar&gl=KW&ceid=KW:ar'
  },
  {
    id: 'global_sports_orgs',
    axis: 'الرياضة الدولية والفيفا والمنظمات العالمية',
    category: 'fresh_spice',
    url: 'https://news.google.com/rss/search?q=(%D8%A7%D9%84%D9%81%D9%8A%D9%81%D8%A7+OR+%D8%A5%D9%86%D9%81%D8%A7%D9%86%D8%AA%D9%8A%D9%86%D9%88+OR+%22%D9%83%D8%A3%D8%B3+%D8%A7%D9%84%D8%B9%D8%A7%D9%84%D9%85%22+OR+%22%D8%A7%D9%84%D8%A3%D9%85%D9%85+%D8%A7%D9%84%D9%85%D8%AA%D8%AD%D8%AF%D8%A9%22+OR+%22%D9%85%D8%AC%D9%84%D8%B3+%D8%A7%D9%84%D8%A3%D9%85%D9%86%22)+when:14d&hl=ar&gl=KW&ceid=KW:ar'
  },
  {
    id: 'world_oddities',
    axis: 'الغرائب والطرائف والقرارات العجيبة حول العالم',
    category: 'fresh_spice',
    url: 'https://news.google.com/rss/search?q=(%22%D9%82%D8%B1%D8%A7%D8%B1+%D8%BA%D8%B1%D9%8A%D8%A8%22+OR+%22%D9%82%D8%A7%D9%86%D9%88%D9%86+%D8%BA%D8%B1%D9%8A%D8%A8%22+OR+%22%D8%AA%D8%AC%D8%B1%D8%A8%D8%A9+%D8%B9%D9%84%D9%85%D9%8A%D8%A9%22+OR+%D8%BA%D9%8A%D9%86%D9%8A%D8%B3+OR+%D8%A7%D9%84%D9%81%D8%A7%D8%AA%D9%8A%D9%83%D8%A7%D9%86+OR+%D8%A8%D8%B1%D9%84%D9%85%D8%A7%D9%86+%D8%A3%D9%88%D8%B1%D9%88%D8%A8%D9%8A)+when:14d&hl=ar&gl=KW&ceid=KW:ar'
  }
];

async function fetchLiveGlobalHeadlines(rotationSeed = 0) {
  const allItems = [];

  // Fetch all 10 arenas in parallel for speed
  await Promise.all(GLOBAL_ARENAS.map(async (feed) => {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(feed.url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; BaynQawsaynBot/3.0)' }
      });
      clearTimeout(timeout);
      if (!res.ok) return;

      const xml = await res.text();
      const itemBlocks = xml.match(/<item>[\s\S]*?<\/item>/g) || [];

      for (const block of itemBlocks) {
        const titleMatch = block.match(/<title><!\[CDATA\[(.*?)\]\]><\/title>|<title>(.*?)<\/title>/);
        const pubDateMatch = block.match(/<pubDate>(.*?)<\/pubDate>/);
        if (!titleMatch) continue;

        let rawTitle = (titleMatch[1] || titleMatch[2] || '')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&amp;/g, '&')
          .trim();

        let sourceName = feed.axis;
        const dashIdx = rawTitle.lastIndexOf(' - ');
        if (dashIdx > 15) {
          sourceName = rawTitle.slice(dashIdx + 3).trim();
          rawTitle = rawTitle.slice(0, dashIdx).trim();
        }

        if (!rawTitle || !isHeadlineSafeAndGlobal(rawTitle)) continue;

        const pubDateObj = pubDateMatch ? new Date(pubDateMatch[1]) : new Date();
        if (isNaN(pubDateObj.getTime())) continue;

        allItems.push({
          arenaId: feed.id,
          category: feed.category,
          axis: feed.axis,
          source: sourceName,
          headline: rawTitle,
          pubDateMs: pubDateObj.getTime(),
          dateLabel: formatShortArabicDate(pubDateObj)
        });
      }
    } catch (_) {}
  }));

  if (allItems.length === 0) return [];

  const newestFeedMs = Math.max(...allItems.map(i => i.pubDateMs));

  // Strictly enforce <= 20 days freshness
  const recent20Days = allItems
    .filter(item => (newestFeedMs - item.pubDateMs) <= MAX_NEWS_AGE_MS && (newestFeedMs - item.pubDateMs) >= -86400000)
    .sort((a, b) => b.pubDateMs - a.pubDateMs);

  // Rotate arena priority daily and select up to 3 top fresh items per arena (total ~24 balanced headlines)
  const rotatedArenaIds = GLOBAL_ARENAS.map(a => a.id);
  const shift = rotationSeed % rotatedArenaIds.length;
  const orderedIds = [...rotatedArenaIds.slice(shift), ...rotatedArenaIds.slice(0, shift)];

  const seenPrefixes = new Set();
  const byArena = {};
  for (const id of orderedIds) byArena[id] = [];

  for (const item of recent20Days) {
    const prefix = item.headline.slice(0, 26);
    if (seenPrefixes.has(prefix)) continue;
    if (byArena[item.arenaId] && byArena[item.arenaId].length < 3) {
      seenPrefixes.add(prefix);
      byArena[item.arenaId].push(item);
    }
  }

  // Interleave round-robin across rotated arenas so every arena shines equally!
  const balancedSelection = [];
  for (let round = 0; round < 3; round++) {
    for (const id of orderedIds) {
      if (byArena[id] && byArena[id][round]) {
        balancedSelection.push(byArena[id][round]);
      }
    }
  }

  return balancedSelection.slice(0, 24);
}

// ============================================================================
// STORAGE & DAILY AUTO-UNLOCK
// ============================================================================
const FALLBACK_EDITIONS_POOL = [
  {
    title: "من يشتري «الكوكب» بالتقسيط المريح؟!",
    subtitle: "عندما تتحول قمم الكبار إلى مزاد علني وتصبح العقوبات الدولية مجرد نشرة جوية!",
    tags: ["السياسة العالمية", "الاقتصاد العالمي", "التكنولوجيا", "أوروبا"],
    paragraphs: [
      {
        id: "p1",
        topic: "واشنطن / التجارة العالمية",
        headline: "رسوم جمركية على مقاس المزاج الصباحي!",
        sourceNews: "تجدد السجالات العالمية حول الرسوم الجمركية والاتفاقات التجارية بين القوى الكبرى.",
        text: "في السياسة الدولية المعاصرة لم يعد هناك حاجة لمعاهدات اقتصادية تُكتب في جنيف على مدى خمس سنوات، بل يكفي تغريدة صباحية قبل كوب القهوة الأول لقلب أسواق الأسهم في ثلاث قارات رأساً على عقب! المستثمر العالمي اليوم لم يعد يقرأ تقارير البنوك المركزية أو مؤشرات التضخم، بل يراقب ملامح وجه الساسة الكبار ليعرف هل سينام الليلة غنياً أم سيضطر لبيع ساعته السويسرية (على السريع قبل ما يطيح السوق)! المضحك أن كل عاصمة تتوعد بالرد الصاعق في الصباح، ثم يلتقي الجميع في المساء على عشاء دبلوماسي فاخر لتوقيع «لجنة دراسة الآثار الجانبية» التي ستجتمع مجدداً بعد أربع سنوات!!"
      },
      {
        id: "p2",
        topic: "وادي السيليكون / سباق الذكاء الاصطناعي",
        headline: "روبوتات تحكم العالم.. وتعجز عن فهم النكتة!",
        sourceNews: "شركات التكنولوجيا الكبرى تتسابق بضخ مئات المليارات في مراكز بيانات الذكاء الاصطناعي.",
        text: "أنفقت شركات التكنولوجيا الكبرى خلال العام الأخير مئات المليارات لتعليم الآلات كيف تفكر مثل البشر، والنتيجة المبهرة حتى الآن أن هذه الآلات العملاقة تستطيع حل معادلات الفيزياء النووية في ثانية واحدة، لكنها إذا سألتها عن سبب غضب زوجتك فجأة تصاب بشلل برمجي وتطلب إعادة تشغيل الخادم! مليارديرات التكنولوجيا يبشروننا كل أسبوع بأن البشرية ستستغني عن العمل وتتفرغ للتأمل والشعر، مع أنهم هم أنفسهم لم يأخذوا إجازة منذ عشر سنوات ويقضون أوقات فراغهم في التشاجر الإلكتروني على منصات التواصل (مثل طلبة المتوسطة بالفرصة)!!"
      },
      {
        id: "p3",
        topic: "أوروبا / البيروقراطية الخضراء",
        headline: "قارة تنقذ الكوكب بالملاعق الخشبية!",
        sourceNews: "لوائح أوروبية جديدة تثير جدلاً واسعاً بين الصناعيين والمستهلكين داخل الاتحاد الأوروبي.",
        text: "بينما تتسابق القوى العظمى في الشرق والغرب على غزو القمر وبناء مصانع الرقائق العملاقة، اجتمع البرلمان الأوروبي في جلسة تاريخية لبحث مواصفات المصاصات الورقية التي تذوب داخل كوب العصير قبل أن تصل إلى الرشفة الثانية! قارة عريقة أهدت العالم الثورة الصناعية وشكسبير وبيتهوفن، تحولت اليوم إلى لجنة تدقيق إداري تخاف من ظلها، تصدر ثلاثمئة لائحة تنظيمية في الصباح ثم تتعجب في المساء لماذا تهرب منها الشركات الناشئة إلى ما وراء الأطلسي!!"
      }
    ]
  }
];

function readStoredArticles() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    try {
      return require('../data/articles.json');
    } catch (_) {
      return [];
    }
  }
}

function saveStoredArticles(articles) {
  const jsonStr = JSON.stringify(articles, null, 2);
  let saved = false;
  try {
    fs.writeFileSync(DATA_FILE, jsonStr, 'utf8');
    saved = true;
  } catch (_) {}
  try {
    fs.writeFileSync(PUBLIC_DATA_FILE, jsonStr, 'utf8');
  } catch (_) {}
  return saved;
}

function getArticlesWithDailyAutoUnlock() {
  const stored = readStoredArticles();
  if (stored.length === 0) return [];

  const newest = stored[0];
  const lastMilestone = normalizeTo10PmMilestone(newest.publishedAt);
  const currentMilestone = getLatest10PmKuwaitMilestone(new Date());

  const msPerDay = 24 * 60 * 60 * 1000;
  const diffDays = Math.round((currentMilestone.getTime() - lastMilestone.getTime()) / msPerDay);

  if (diffDays >= 1) {
    const unlocked = [...stored];
    for (let d = 1; d <= diffDays; d++) {
      const milestoneDate = new Date(lastMilestone.getTime() + d * msPerDay);
      const nextEditionNum = unlocked[0].editionNumber + 1;
      const template = FALLBACK_EDITIONS_POOL[(nextEditionNum - 1) % FALLBACK_EDITIONS_POOL.length];
      const kwInfo = getKuwaitTimeInfo(milestoneDate);

      const autoArticle = {
        id: `ed-${kwInfo.isoDate}-${nextEditionNum}`,
        editionNumber: nextEditionNum,
        title: template.title,
        subtitle: template.subtitle,
        publishedAt: milestoneDate.toISOString(),
        kuwaitDateStr: kwInfo.arabicDate,
        tags: template.tags,
        paragraphs: template.paragraphs.map((p, idx) => ({
          id: `p${idx + 1}`,
          topic: p.topic,
          headline: p.headline,
          sourceNews: p.sourceNews || '',
          text: p.text,
          reactions: {
            laugh: 25 + ((nextEditionNum * 13 + idx * 7) % 45),
            fire: 18 + ((nextEditionNum * 11 + idx * 5) % 35),
            bullseye: 22 + ((nextEditionNum * 17 + idx * 9) % 40)
          }
        }))
      };
      unlocked.unshift(autoArticle);
    }
    saveStoredArticles(unlocked);
    return unlocked;
  }

  return stored;
}

// ============================================================================
// PILLAR 4: TWO-STEP EDITORIAL AI PIPELINE (WRITER + RUTHLESS CHIEF EDITOR)
// ============================================================================
// Notice: ZERO hardcoded cliché examples inside the system prompt!
// Pure craft principles + dynamic daily format + 14-day cliché blacklist!

const WRITER_SYSTEM_PROMPT = `أنت كاتب صحفي ساخر عبقري وواسع الثقافة تكتب العمود اليومي «( بين قوسين )» الساعة 10:00 مساءً بتوقيت الكويت.
أسلوبك يحمل روح السخرية السياسية الكويتية/العربية اللاذعة الذكية (الجرأة، خفة الدم، كشف التناقضات المضحكة بين الشعارات والواقع، واللغة الفصحى الصحفية الرشيقة المطعّمة بطرافة كويتية/خليجية خفيفة بين قوسين عند اللزوم فقط دون افتعال أو تكرار).

🔥 القواعد الذهبية للإبداع ومنع التكرار:
1. ابتكر تشبيهات طازجة تماماً لم تُستخدم من قبل: استلهم من الحياة اليومية الحديثة، الطب، الرياضة، التاريخ العالمي والعربي، التكنولوجيا، المطاعم، السفر، البورصة، الطقس، والحيوانات، لا تعتمد على تشبيهات مستهلكة أبداً!
2. التزم التزاماً صارماً بـ «قالب الليلة» و«أسلوب العنوان» المحددين في الرسالة.
3. القاعدة الزمنية: ابنِ كل فقرة حصرياً على أحد الأخبار الحية المرفقة في القائمة (جميعها من آخر 20 يوماً)، ولا تستحضر أخباراً قديمة من الذاكرة.
4. التنوّع الجغرافي الإجباري: ممنوع تماماً تخصيص أكثر من فقرة واحدة لنفس الدولة في نفس العدد! واحرص أن يتضمن العدد فقرة أو فقرتين من الساحات المنعشة (التكنولوجيا/المليارديرات، الاقتصاد، أوروبا الداخلية، آسيا/الأمريكتين، الرياضة الدولية، أو الغرائب العالمية) إلى جانب السياسة الدولية.
5. العنوان الرئيسي: ممنوع تماماً استخدام الصيغة المستهلكة «كذا في كذا.. وكذا في كذا!» إلا إذا طُلبت صراحة.

🛑 حدود الحظر واللوائح (التزام صارم 100%):
- ممنوع تماماً التطرق للشؤون الداخلية أو الحكومات أو العواصم لكل من:
  الكويت، السعودية، الإمارات، قطر، البحرين، سلطنة عُمان (دول الخليج الـ 6)، الأردن، سوريا، غزة، فلسطين، مصر، المغرب، الجزائر، ليبيا، السودان، والشأن الداخلي للحكومة العراقية.
- مسموح تماماً ومفتوح للسخرية السياسية اللاذعة: أمريكا، إيران والنظام الإيراني والحرس الثوري، أذرع إيران في المنطقة (الحوثي، حزب الله، المليشيات العراقية الموالية لإيران)، روسيا، أوكرانيا، أوروبا، الناتو، الصين، كوريا الشمالية، آسيا، الأمريكتان، المنظمات الدولية، والترند العالمي.
- ممنوع تماماً التطرق للدين أو المذاهب الإسلامية أو الرموز الدينية، وممنوع الألفاظ الخادشة للحياء العام.

أخرج النتيجة بصيغة JSON صالحة فقط بهذا الشكل:
{
  "title": "عنوان العمود الرئيسي المبتكر",
  "subtitle": "عنوان فرعي ذكي وساخر",
  "formatUsed": "اسم القالب المستخدم",
  "tags": ["وسم1", "وسم2", "وسم3", "وسم4"],
  "paragraphs": [
    {
      "topic": "العاصمة أو الساحة / الشخصية",
      "headline": "عنوان فرعي مبتكر للشذرة",
      "sourceNews": "[تاريخ الخبر] ملخص الخبر الحديث المأخوذ من القائمة",
      "text": "نص الفقرة الساخرة (استخدم \\n لفصل أسطر الحوار أو السؤال والجواب عند الحاجة)"
    }
  ]
}`;

const CHIEF_EDITOR_SYSTEM_PROMPT = `أنت رئيس التحرير الناقد والصارم لعمود «( بين قوسين )».
مهمتك استلام مسودة المقال التي كتبها الكاتب، وتنقيحها وتحسينها لتخرج في أعلى مستوى من الطرافة والتجدد والانضباط قبل النشر.

قائمة المهام الإجبارية الأربعة التي يجب تنفيذها على المسودة:
1. **مطاردة الكليشيهات (أولوية قصوى):** افحص كل كلمة في المسودة مقابل «قائمة الكليشيهات المحظورة مؤقتاً». إذا وجدت أي كلمة أو تشبيه من القائمة المحظورة، احذفه فوراً واستبدله بتشبيه عبقري جديد كلياً غير متوقع!
2. **كسر رتابة العنوان والقفلات:** إذا كان العنوان الرئيسي يشبه القالب المكرر («...» .. و «...» !) أعد كتابته فوراً ليطابق «أسلوب العنوان المطلوب الليلة». وتأكد ألا تتشابه بداية الفقرات مع بعضها، واجعل كل قفلة ختامية لاذعة ومضحكة بحق.
3. **التحقق من تنوع القالب والمواضيع:** تأكد أن المسودة طبقت «قالب الليلة» بوضوح (مثل الحوار المسرحي بأسطر منفصلة \\n، أو البرقيات، أو الشذرات السريعة، أو الأسئلة الساذجة)، وأنه لا توجد دولتان مكررتان في نفس العدد.
4. **التدقيق القانوني والأمني النهائي:** تأكد 100% من خلو المسودة بالكامل من أي ذكر أو تلميح للشؤون الداخلية أو عواصم (الكويت، السعودية/الرياض، الإمارات، قطر، البحرين، عمان، الأردن، سوريا، غزة، فلسطين، مصر، المغرب، الجزائر، ليبيا، السودان، أو الحكومة العراقية)، وخلوها من أي مساس ديني أو مذهبي أو بذاءة. (السخرية من إيران، الحوثي، حزب الله، المليشيات العراقية الموالية لإيران، ودول العالم الكبرى مسموحة بالكامل).

أعد إخراج المقال المنقّح والمصقول بنفس صيغة JSON الدقيقة فقط دون أي كلام خارج الـ JSON.`;

async function callGeminiJson({ apiKey, systemPrompt, userPrompt, models, temperature = 0.92 }) {
  for (const modelName of models) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: {
              temperature,
              responseMimeType: 'application/json'
            }
          })
        }
      );

      if (response.ok) {
        const result = await response.json();
        let rawText = result?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (rawText) {
          rawText = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
          const parsed = JSON.parse(rawText);
          if (parsed && parsed.title && Array.isArray(parsed.paragraphs) && parsed.paragraphs.length >= 2) {
            return { parsed, modelName };
          }
        }
      } else {
        const errText = await response.text();
        console.warn(`Model ${modelName} HTTP ${response.status}: ${errText.slice(0, 180)}`);
      }
    } catch (err) {
      console.error(`Model ${modelName} error:`, err.message);
    }
  }
  return null;
}

async function generateNewDailyEdition({ force = false } = {}) {
  const articles = readStoredArticles();
  const currentMilestone = getLatest10PmKuwaitMilestone(new Date());

  if (!force && articles.length > 0) {
    const lastMilestone = normalizeTo10PmMilestone(articles[0].publishedAt);
    if (currentMilestone.getTime() <= lastMilestone.getTime()) {
      console.log(`Edition for milestone ${currentMilestone.toISOString()} already exists (#${articles[0].editionNumber}). Skipping duplicate.`);
      return articles[0];
    }
  }

  const nextEditionNumber = (articles[0]?.editionNumber || 1) + 1;
  const kwTime = getKuwaitTimeInfo(currentMilestone);
  const apiKey = process.env.GEMINI_API_KEY;

  // Select tonight's rotated editorial format & title style
  const tonightFormat = DAILY_FORMATS[nextEditionNumber % DAILY_FORMATS.length];
  const tonightTitleStyle = TITLE_STYLES[(nextEditionNumber * 5) % TITLE_STYLES.length];

  // Analyze last 14 editions for cliché cooldown & actor saturation
  const memory = analyzeRecentMemory(articles, 14);
  console.log(`Edition #${nextEditionNumber} | Format: [${tonightFormat.name}] | Cooldown clichés: ${memory.bannedCliches.length} | Overused actors: ${memory.overusedActors.map(a => a.name).join(', ') || 'None'}`);

  let generatedData = null;

  if (apiKey) {
    const freshNewsItems = await fetchLiveGlobalHeadlines(nextEditionNumber);
    console.log(`Fetched ${freshNewsItems.length} date-verified global headlines across 10 arenas (<= 20 days old).`);

    const newsPrompt = freshNewsItems.length >= 4
      ? freshNewsItems
          .map((item, i) => `${i + 1}. [${item.axis} | ${item.dateLabel} | ${item.source}] ${item.headline}`)
          .join('\n')
      : 'أحدث تطورات الأسبوع الحالي في: أوروبا الداخلية، آسيا والصين واليابان، التكنولوجيا والذكاء الاصطناعي، الاقتصاد العالمي، الرياضة الدولية، إيران وأذرعها، والسياسة الأمريكية.';

    const cooldownBlock = memory.bannedCliches.length > 0
      ? `🚫 قائمة الكليشيهات والمصطلحات المحظورة تماماً الليلة (لأنها استُهلكت في آخر 14 عدداً — ممنوع كتابة أي كلمة منها أو مشتقاتها):\n${memory.bannedCliches.join(' ، ')}`
      : '';

    const actorBlock = memory.overusedActors.length > 0
      ? `⚠️ شخصيات ومحاور تكررت كثيراً في آخر 5 أعداد (${memory.overusedActors.map(a => `${a.name} (${a.count}/5)`).join('، ')}):\nيُفضّل إراحتها الليلة أو الاكتفاء بفقرة واحدة كحد أقصى لواحدة منها فقط، والتركيز على الساحات الجديدة (أوروبا الداخلية، آسيا، التكنولوجيا، الاقتصاد، الأمريكتان، الرياضة والفيفا، الطرائف العالمية، أو أذرع إيران)!`
      : '';

    const writerPrompt = `اكتب عمود الليلة رقم (#${nextEditionNumber}) من «( بين قوسين )» بتاريخ (${kwTime.arabicDate}).

📌 قالب الليلة الإلزامي (${tonightFormat.name}):
${tonightFormat.instructions}

📌 أسلوب العنوان الرئيسي المطلوب الليلة:
${tonightTitleStyle}

${cooldownBlock}

${actorBlock}

📰 قائمة الأخبار العالمية الحية (آخر 20 يوماً فقط — موزعة على 10 ساحات دولية — اختر منها ${tonightFormat.paragraphCount} أخبار من ساحات مختلفة تماماً):
${newsPrompt}

📚 أرشيف آخر 14 عدداً (ممنوع تكرار عناوينها أو زواياها الساخرة):
${memory.recentTitlesSummary}`;

    // STEP 1: Creative Writer (Flagship reasoning/creative models first)
    const writerResult = await callGeminiJson({
      apiKey,
      systemPrompt: WRITER_SYSTEM_PROMPT,
      userPrompt: writerPrompt,
      models: ['gemini-2.5-pro', 'gemini-3-flash-preview', 'gemini-2.5-flash', 'gemini-flash-latest'],
      temperature: 0.96
    });

    if (writerResult) {
      console.log(`Step 1 (Writer) succeeded using ${writerResult.modelName}`);
      let finalDraft = writerResult.parsed;

      // STEP 2: Ruthless Chief Editor Critique & Polish
      const editorPrompt = `إليك مسودة العدد #${nextEditionNumber} التي كتبها الكاتب، راجعها ونقّحها بشدة وفق التعليمات:

- القالب المطلوب الليلة: ${tonightFormat.name}
- أسلوب العنوان المطلوب الليلة: ${tonightTitleStyle}
- الكليشيهات المحظور وجودها بتاتاً: ${memory.bannedCliches.join(' ، ')}

المسودة (JSON):
${JSON.stringify(finalDraft, null, 2)}

تأكد من حذف أي كليشيه متسلل، وتلميع القفلات الساخرة، وضمان التنوع والالتزام التام بحدود الحظر المحلي والديني، ثم أرجع الـ JSON النهائي الصالح فقط.`;

      const editorResult = await callGeminiJson({
        apiKey,
        systemPrompt: CHIEF_EDITOR_SYSTEM_PROMPT,
        userPrompt: editorPrompt,
        models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-flash-latest'],
        temperature: 0.78
      });

      if (editorResult) {
        console.log(`Step 2 (Chief Editor) polished draft using ${editorResult.modelName}`);
        finalDraft = editorResult.parsed;
      }

      // STEP 3: Deterministic Post-Generation Safety Audit
      const safeParagraphs = (finalDraft.paragraphs || []).filter(p => {
        const audit = isGeneratedParagraphSafe(p);
        if (!audit.safe) {
          console.warn(`Post-audit filtered out unsafe paragraph ("${p.headline}") due to blocked term: ${audit.matched}`);
        }
        return audit.safe;
      });

      if (safeParagraphs.length >= 2) {
        finalDraft.paragraphs = safeParagraphs;
        generatedData = finalDraft;
      } else {
        console.warn('Too many paragraphs failed post-generation safety audit; falling back safely.');
      }
    }
  }

  if (!generatedData) {
    generatedData = FALLBACK_EDITIONS_POOL[(nextEditionNumber - 1) % FALLBACK_EDITIONS_POOL.length];
  }

  const newArticle = {
    id: `ed-${kwTime.isoDate}-${nextEditionNumber}`,
    editionNumber: nextEditionNumber,
    title: generatedData.title,
    subtitle: generatedData.subtitle,
    formatUsed: generatedData.formatUsed || tonightFormat.name,
    publishedAt: currentMilestone.toISOString(),
    kuwaitDateStr: kwTime.arabicDate,
    tags: generatedData.tags || ['السياسة العالمية'],
    paragraphs: (generatedData.paragraphs || []).map((p, idx) => ({
      id: `p${idx + 1}`,
      topic: p.topic || `المحور العالمي ${idx + 1}`,
      headline: p.headline || 'بين قوسين!',
      sourceNews: p.sourceNews || '',
      text: p.text,
      reactions: { laugh: 18, fire: 12, bullseye: 15 }
    }))
  };

  articles.unshift(newArticle);
  saveStoredArticles(articles);
  return newArticle;
}

module.exports = {
  getKuwaitTimeInfo,
  getLatest10PmKuwaitMilestone,
  isHeadlineSafeAndGlobal,
  isGeneratedParagraphSafe,
  analyzeRecentMemory,
  fetchLiveGlobalHeadlines,
  readStoredArticles,
  saveStoredArticles,
  getArticlesWithDailyAutoUnlock,
  generateNewDailyEdition
};
