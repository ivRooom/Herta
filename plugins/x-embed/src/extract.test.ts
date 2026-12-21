import { describe, expect, it } from 'vitest';
import { extractTweetRefs, parseTweetUrl } from './extract.js';

describe('extractTweetRefs', () => {
  it('x.com / twitter.com のステータスURLを抽出する', () => {
    expect(extractTweetRefs('見て https://x.com/jack/status/20 これ')).toEqual([
      { tweetId: '20', screenName: 'jack', url: 'https://x.com/jack/status/20' },
    ]);
    expect(extractTweetRefs('https://twitter.com/BarackObama/status/266031293945503744')).toEqual([
      {
        tweetId: '266031293945503744',
        screenName: 'BarackObama',
        url: 'https://x.com/BarackObama/status/266031293945503744',
      },
    ]);
  });

  it('複数URLを出現順に抽出し、同一ツイートは重複排除する', () => {
    const refs = extractTweetRefs(
      'https://x.com/a_user/status/111 と https://x.com/b_user/status/222 と https://twitter.com/a_user/status/111',
    );
    expect(refs.map((ref) => ref.tweetId)).toEqual(['111', '222']);
  });

  it('<URL> 形式 (埋め込み抑制記法) は展開しない', () => {
    expect(extractTweetRefs('<https://x.com/jack/status/20>')).toEqual([]);
  });

  it('||URL|| 形式 (スポイラー) は展開しない', () => {
    expect(extractTweetRefs('||https://x.com/jack/status/20||')).toEqual([]);
    expect(
      extractTweetRefs('||内緒 https://x.com/jack/status/20 || 外 https://x.com/jack/status/21'),
    ).toEqual([{ tweetId: '21', screenName: 'jack', url: 'https://x.com/jack/status/21' }]);
  });

  it('プロフィール等の非ステータスURLは対象外', () => {
    expect(extractTweetRefs('https://x.com/jack')).toEqual([]);
    expect(extractTweetRefs('https://x.com/jack/status/')).toEqual([]);
    expect(extractTweetRefs('https://example.com/jack/status/20')).toEqual([]);
  });

  it('代替ドメイン (fxtwitter等) は対象外', () => {
    expect(extractTweetRefs('https://fxtwitter.com/jack/status/20')).toEqual([]);
    expect(extractTweetRefs('https://vxtwitter.com/jack/status/20')).toEqual([]);
    expect(extractTweetRefs('https://fixupx.com/jack/status/20')).toEqual([]);
    expect(extractTweetRefs('https://fixvx.com/jack/status/20')).toEqual([]);
  });

  it("'!' 等の末尾句読点が長く繰り返されても正しく抽出する (ReDoS 回帰)", () => {
    const bangs = '!'.repeat(10_000);
    expect(extractTweetRefs(`すごい https://x.com/jack/status/20${bangs}`)).toEqual([
      { tweetId: '20', screenName: 'jack', url: 'https://x.com/jack/status/20' },
    ]);
    expect(extractTweetRefs(`https://x.com/jack/status/20${')!'.repeat(5_000)}`)).toEqual([
      { tweetId: '20', screenName: 'jack', url: 'https://x.com/jack/status/20' },
    ]);
    // URL の無い長大な '!' の繰り返しでも走査が破綻しない
    expect(extractTweetRefs(bangs.repeat(5))).toEqual([]);
    expect(extractTweetRefs(`${bangs} https://x.com/jack/status/21 ${bangs}`)).toEqual([
      { tweetId: '21', screenName: 'jack', url: 'https://x.com/jack/status/21' },
    ]);
  });

  it('末尾の句読点や括弧をURLに含めない', () => {
    expect(extractTweetRefs('(https://x.com/jack/status/20)')).toEqual([
      { tweetId: '20', screenName: 'jack', url: 'https://x.com/jack/status/20' },
    ]);
    expect(extractTweetRefs('https://x.com/jack/status/20/photo/1?s=20')).toEqual([
      { tweetId: '20', screenName: 'jack', url: 'https://x.com/jack/status/20' },
    ]);
  });
});

describe('parseTweetUrl', () => {
  it('www / mobile サブドメインを許容する', () => {
    expect(parseTweetUrl('https://www.twitter.com/jack/status/20')?.tweetId).toBe('20');
    expect(parseTweetUrl('https://mobile.twitter.com/jack/status/20')?.tweetId).toBe('20');
  });

  it('不正なURLは null', () => {
    expect(parseTweetUrl('not a url')).toBeNull();
    expect(parseTweetUrl('https://x.com/jack/status/abc')).toBeNull();
  });

  it('句読点の繰り返しの後に続く文字がある場合は末尾除去しない (従来の正規表現と同じ意味論)', () => {
    // 旧実装 /[)\].,!?;:'"]+$/ では末尾が対象外文字なら何も削れず、ID として不正になり null
    expect(parseTweetUrl(`https://x.com/jack/status/20${'!'.repeat(10_000)}x`)).toBeNull();
    expect(parseTweetUrl(`https://x.com/jack/status/20${'!'.repeat(10_000)}`)).toEqual({
      tweetId: '20',
      screenName: 'jack',
      url: 'https://x.com/jack/status/20',
    });
  });
});

describe('extractTweetRefs (山括弧除去の線形化)', () => {
  it('閉じ括弧の無い "<" の長い繰り返しでも完了し、後続のURLを抽出できる', () => {
    const content = `${'<'.repeat(100_000)} https://x.com/jack/status/20`;
    expect(extractTweetRefs(content)).toEqual([
      { tweetId: '20', screenName: 'jack', url: 'https://x.com/jack/status/20' },
    ]);
  });

  it('空白を含む <...> は記法として除去しない', () => {
    expect(extractTweetRefs('< https://x.com/jack/status/20 >')).toEqual([
      { tweetId: '20', screenName: 'jack', url: 'https://x.com/jack/status/20' },
    ]);
  });
});
