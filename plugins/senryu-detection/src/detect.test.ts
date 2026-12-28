import { describe, expect, it } from 'vitest';
import { FIVE_SEVEN_FIVE_PATTERN, TANKA_PATTERN, detectVerse } from './detect.js';
import type { MorphologicalAnalyzer } from './tokenizer.js';

const stubAnalyzer = (
  morphemes: { surface: string; reading?: string }[],
): MorphologicalAnalyzer => ({
  tokenize: async () => morphemes,
});

describe('detectVerse 肯定例 (設計書 §3.6)', () => {
  it('俳句 (古典): 古池や蛙飛び込む水の音 = フルイケヤ(5)／カエルトビコム(7)／ミズノオト(5)', async () => {
    const result = await detectVerse('古池や蛙飛び込む水の音');
    expect(result.matched).toBe(true);
    if (!result.matched) return;
    expect(result.detection.kind).toBe('five-seven-five');
    expect(result.detection.pattern).toEqual([5, 7, 5]);
    expect(result.detection.totalMora).toBe(17);
    // kuromoji の第一読みでは 蛙 = カエル (設計書の想定読み カワズ と同じ 3 音)。
    expect(result.detection.reading).toBe('フルイケヤカエルトビコムミズノオト');
    expect(result.detection.phrases.map((p) => p.text)).toEqual(['古池や', '蛙飛び込む', '水の音']);
    expect(result.detection.phrases.map((p) => p.moraCount)).toEqual([5, 7, 5]);
  }, 30_000);

  it('川柳 (自作): ガチャ回し推しが出るまで寝不足だ = ガチャマワシ(5)／オシガデルマデ(7)／ネブソクダ(5)', async () => {
    const result = await detectVerse('ガチャ回し推しが出るまで寝不足だ');
    expect(result.matched).toBe(true);
    if (!result.matched) return;
    // 「ガチャ」は IPADIC に読みが無いが、カタカナのみの形態素は表層形が読みになる。
    expect(result.detection.reading).toBe('ガチャマワシオシガデルマデネブソクダ');
    expect(result.detection.phrases.map((p) => p.text)).toEqual([
      'ガチャ回し',
      '推しが出るまで',
      '寝不足だ',
    ]);
  }, 30_000);

  it('行内の空白で区切られた表記も検出する', async () => {
    const result = await detectVerse('古池や 蛙飛び込む 水の音');
    expect(result.matched).toBe(true);
  }, 30_000);

  it('末尾の句読点はモーラ 0 として最後の句に付ける', async () => {
    const result = await detectVerse('古池や蛙飛び込む水の音。');
    expect(result.matched).toBe(true);
    if (!result.matched) return;
    expect(result.detection.phrases[2]?.text).toBe('水の音。');
  }, 30_000);

  it('季語判定の差し込み口 (S3) の結果が検出結果へ載る', async () => {
    const result = await detectVerse('古池や蛙飛び込む水の音', {
      seasonWordDetector: { detectSeasonWords: () => ['蛙'] },
    });
    expect(result.matched).toBe(true);
    if (!result.matched) return;
    expect(result.detection.seasonWords).toEqual(['蛙']);
  }, 30_000);
});

describe('detectVerse 否定例 (設計書 §3.6)', () => {
  it('最重要の回帰例: ガチャ結果確認したらこんなだった = 5-7-6 の 18 音なので検出しない', async () => {
    // ガチャ(2) ケッカ(3) = 5 ／ カクニン(4) シタラ(3) = 7 ／ コンナ(3) ダッタ(3) = 6
    const result = await detectVerse('ガチャ結果確認したらこんなだった');
    expect(result).toEqual({ matched: false, reason: 'mora-mismatch' });
  }, 30_000);

  it('総音数 16 音以下の文は検出しない (今日はとてもいい天気ですね = 14 音)', async () => {
    const result = await detectVerse('今日はとてもいい天気ですね');
    expect(result).toEqual({ matched: false, reason: 'mora-mismatch' });
  }, 30_000);

  it('総音数 18 音以上の文は検出しない (この文章は十七音にはならない = 19 音)', async () => {
    const result = await detectVerse('この文章は十七音にはならない');
    expect(result).toEqual({ matched: false, reason: 'mora-mismatch' });
  }, 30_000);

  it('別読みでのみ 17 音になる文は検出しない (明日から旅行に行くのが楽しみだ: 第一読み アシタ では 18 音、アス 読みなら 17 音)', async () => {
    const result = await detectVerse('明日から旅行に行くのが楽しみだ');
    expect(result).toEqual({ matched: false, reason: 'mora-mismatch' });
  }, 30_000);

  it('総音数 17 でも区切りが形態素の途中なら検出しない (ストロベリーケーキを買ってきたよね: ストロベリー = 6 音で 5 音目が途中)', async () => {
    const result = await detectVerse('ストロベリーケーキを買ってきたよね');
    expect(result).toEqual({ matched: false, reason: 'boundary-mismatch' });
  }, 30_000);

  it('境界判定はスタブ解析器でも同じ (モーラ 6/6/5 の形態素列は 5 音目が境界にならない)', async () => {
    const analyzer = stubAnalyzer([
      { surface: 'ストロベリー', reading: 'ストロベリー' },
      { surface: 'ケーキを買っ', reading: 'ケーキヲカッ' },
      { surface: 'てきたよね', reading: 'テキタヨネ' },
    ]);
    const result = await detectVerse('ストロベリーケーキを買ってきたよ', { analyzer });
    expect(result).toEqual({ matched: false, reason: 'boundary-mismatch' });
  });

  it('読みが確定できない形態素を含む文は検出しない', async () => {
    const analyzer = stubAnalyzer([
      { surface: '古池', reading: 'フルイケ' },
      { surface: 'や', reading: 'ヤ' },
      { surface: '謎語', reading: undefined },
    ]);
    const result = await detectVerse('古池や謎語', { analyzer });
    expect(result).toEqual({ matched: false, reason: 'unknown-reading' });
  });
});

describe('detectVerse 短歌形 (31 音) の扱い', () => {
  // 設計書 §3.6 の短歌例は「君の幸せを」の句が 8 音で合計 32 音だったため、
  // kuromoji 実測で 31 音 (5/12/17/24 が境界) を確認した文へ差し替えた。
  const TANKA_TEXT = '月が出る空を見ながら願うのだ君の幸せいつも祈るよ';

  it('既定パターン (五七五のみ) では 31 音形は検出しない (有効化は S3)', async () => {
    const result = await detectVerse(TANKA_TEXT);
    expect(result).toEqual({ matched: false, reason: 'mora-mismatch' });
  }, 30_000);

  it('短歌パターンを有効化すると検出できる (ツキガデル(5)／ソラヲミナガラ(7)／ネガウノダ(5)／キミノシアワセ(7)／イツモイノルヨ(7))', async () => {
    const result = await detectVerse(TANKA_TEXT, {
      patterns: [FIVE_SEVEN_FIVE_PATTERN, TANKA_PATTERN],
    });
    expect(result.matched).toBe(true);
    if (!result.matched) return;
    expect(result.detection.kind).toBe('tanka');
    expect(result.detection.totalMora).toBe(31);
    expect(result.detection.phrases.map((p) => p.text)).toEqual([
      '月が出る',
      '空を見ながら',
      '願うのだ',
      '君の幸せ',
      'いつも祈るよ',
    ]);
    expect(result.detection.phrases.map((p) => p.moraCount)).toEqual([5, 7, 5, 7, 7]);
  }, 30_000);

  it('短歌肯定例から 1 音増やした文 (32 音) は検出しない', async () => {
    const result = await detectVerse('月が出る空を見ながら願うのだ君の幸せいつも祈るよね', {
      patterns: [FIVE_SEVEN_FIVE_PATTERN, TANKA_PATTERN],
    });
    expect(result).toEqual({ matched: false, reason: 'mora-mismatch' });
  }, 30_000);

  it('短歌肯定例から 1 音減らした文 (30 音) は検出しない', async () => {
    const result = await detectVerse('月が出る空を見ながら願うのだ君の幸せいつも祈る', {
      patterns: [FIVE_SEVEN_FIVE_PATTERN, TANKA_PATTERN],
    });
    expect(result).toEqual({ matched: false, reason: 'mora-mismatch' });
  }, 30_000);

  it('総音数 31 でも区切りが形態素の途中なら検出しない (スタブ: 6/6/5/7/7 は 5 音目が境界にならない)', async () => {
    const analyzer = stubAnalyzer([
      { surface: 'ああああああ', reading: 'アアアアアア' },
      { surface: 'いいいいいい', reading: 'イイイイイイ' },
      { surface: 'ううううう', reading: 'ウウウウウ' },
      { surface: 'えええええええ', reading: 'エエエエエエエ' },
      { surface: 'おおおおおおお', reading: 'オオオオオオオ' },
    ]);
    const result = await detectVerse(
      'ああああああいいいいいいうううううえええええええおおおおおおお',
      {
        analyzer,
        patterns: [FIVE_SEVEN_FIVE_PATTERN, TANKA_PATTERN],
      },
    );
    expect(result).toEqual({ matched: false, reason: 'boundary-mismatch' });
  });
});

describe('detectVerse 除外条件 (設計書 §3.5 のうちコア判定分)', () => {
  it('URL を含む文は解析前に除外する', async () => {
    const result = await detectVerse('古池や蛙飛び込む水の音 https://example.com');
    expect(result).toEqual({ matched: false, reason: 'contains-url' });
  });

  it('メンションを含む文は除外する', async () => {
    const result = await detectVerse('<@100000000000000001> 古池や蛙飛び込む水の音');
    expect(result).toEqual({ matched: false, reason: 'contains-mention' });
  });

  it('コード記法を含む文は除外する', async () => {
    const result = await detectVerse('`古池や蛙飛び込む水の音`');
    expect(result).toEqual({ matched: false, reason: 'contains-code' });
  });

  it('スポイラーを含む文は除外する', async () => {
    const result = await detectVerse('||古池や蛙飛び込む水の音||');
    expect(result).toEqual({ matched: false, reason: 'contains-spoiler' });
  });

  it('数字を含む文は除外する (数字の読みは文脈依存で不安定なため)', async () => {
    const result = await detectVerse('3連で推しが出るまで回した');
    expect(result).toEqual({ matched: false, reason: 'contains-digit' });
  });

  it('英字主体の文は除外する', async () => {
    const result = await detectVerse('this is a pen and that is a book');
    expect(result).toEqual({ matched: false, reason: 'latin-dominant' });
  });

  it('絵文字のみの文は除外する', async () => {
    const result = await detectVerse('😀😀😀😀😀😀');
    expect(result).toEqual({ matched: false, reason: 'emoji-or-symbol-only' });
  });

  it('改行を含む文は連結せず除外する', async () => {
    const result = await detectVerse('古池や\n蛙飛び込む水の音');
    expect(result).toEqual({ matched: false, reason: 'multiline' });
  });

  it('短すぎる文は解析しない', async () => {
    const result = await detectVerse('あ');
    expect(result).toEqual({ matched: false, reason: 'too-short' });
  });

  it('長すぎる文は解析しない', async () => {
    const result = await detectVerse('あ'.repeat(61));
    expect(result).toEqual({ matched: false, reason: 'too-long' });
  });
});

describe('detectVerse 除外語 (S7a2)', () => {
  // 古池や(5)／蛙飛び込む(7)／水の音(5) の 17 音。スタブ解析器で形態素列を固定する。
  const classicMorphemes = [
    { surface: '古池', reading: 'フルイケ' },
    { surface: 'や', reading: 'ヤ' },
    { surface: '蛙', reading: 'カエル', basicForm: '蛙' },
    { surface: '飛び込む', reading: 'トビコム' },
    { surface: '水', reading: 'ミズ' },
    { surface: 'の', reading: 'ノ' },
    { surface: '音', reading: 'オト' },
  ];

  it('除外語に基本形が一致する形態素を含む 17 音文は excluded-word で不成立になる', async () => {
    const result = await detectVerse('古池や蛙飛び込む水の音', {
      analyzer: stubAnalyzer(classicMorphemes),
      exclusionWords: new Set(['蛙']),
    });
    expect(result).toEqual({ matched: false, reason: 'excluded-word' });
  });

  it('除外語が無ければ従来どおり成立する', async () => {
    const result = await detectVerse('古池や蛙飛び込む水の音', {
      analyzer: stubAnalyzer(classicMorphemes),
    });
    expect(result.matched).toBe(true);
    const withEmpty = await detectVerse('古池や蛙飛び込む水の音', {
      analyzer: stubAnalyzer(classicMorphemes),
      exclusionWords: new Set(),
    });
    expect(withEmpty.matched).toBe(true);
  });

  it('照合は表層形ではなく基本形で行う (さくら → 桜)', async () => {
    const morphemes = classicMorphemes.map((morpheme) =>
      morpheme.surface === '蛙'
        ? { surface: 'さくら', reading: 'サクラ', basicForm: '桜' }
        : morpheme,
    );
    const byBasicForm = await detectVerse('古池やさくら飛び込む水の音', {
      analyzer: stubAnalyzer(morphemes),
      exclusionWords: new Set(['桜']),
    });
    expect(byBasicForm).toEqual({ matched: false, reason: 'excluded-word' });
    // 表層形 (さくら) だけでは除外されない
    const bySurface = await detectVerse('古池やさくら飛び込む水の音', {
      analyzer: stubAnalyzer(morphemes),
      exclusionWords: new Set(['さくら']),
    });
    expect(bySurface.matched).toBe(true);
  });
});

describe('detectVerse fail-soft', () => {
  it('解析器が例外を投げても例外を外へ出さず不成立を返す', async () => {
    const analyzer: MorphologicalAnalyzer = {
      tokenize: async () => {
        throw new Error('dictionary load failed');
      },
    };
    const result = await detectVerse('古池や蛙飛び込む水の音', { analyzer });
    expect(result).toEqual({ matched: false, reason: 'analyzer-error' });
  });
});
