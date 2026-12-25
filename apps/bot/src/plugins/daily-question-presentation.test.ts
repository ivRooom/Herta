import { describe, expect, it } from 'vitest';
import {
  buildDailyQuestionPresentation,
  choiceButtonLabel,
  escapeDiscordText,
  graphemeLength,
  splitGraphemeSafe,
  validatePresentation,
  type DailyQuestionPresentationInput,
} from './daily-question-presentation.js';

const base: DailyQuestionPresentationInput = {
  headerLines: [
    '🧠 今日の問題',
    '締切：<t:1793458740:f>',
    '最初の回答で確定します。即時採点します。',
  ],
  prompt: '架空の質問です。答えはどれですか？',
  options: [
    { id: 'a', label: 'りんご' },
    { id: 'b', label: 'みかん' },
  ],
  format: 'choice2',
  maxTextLength: 500,
};
const allText = (p: ReturnType<typeof buildDailyQuestionPresentation>) =>
  [p.content, ...p.embeds.map((e) => e.description ?? '')].join('\n');

describe('daily question presentation (full-text guarantee)', () => {
  it('short question: everything in content, no embeds, no duplication', () => {
    const p = buildDailyQuestionPresentation(base);
    expect(p.embeds).toEqual([]);
    expect(p.content).toContain('架空の質問です');
    expect(p.content).toContain('① りんご');
    expect(p.content).toContain('② みかん');
    expect(p.content).toContain('<t:1793458740:f>');
    expect(p.content).toContain('即時採点します');
    expect(p.content.length).toBeLessThanOrEqual(2000);
    expect(() => validatePresentation(p)).not.toThrow();
  });

  it('preserves newlines in the prompt', () => {
    const p = buildDailyQuestionPresentation({ ...base, prompt: '1行目\n2行目\n3行目が質問' });
    expect(p.content).toContain('1行目\n2行目\n3行目が質問');
  });

  it('1000-code-point prompt + 4x80-code-point options: all tails present, limits hold', () => {
    const prompt = '説'.repeat(990) + '末尾の質問文です';
    const options = ['甲', '乙', '丙', '丁'].map((n, i) => ({
      id: `o${i}`,
      label: '選'.repeat(70) + `末尾${n}です`,
    }));
    const p = buildDailyQuestionPresentation({
      ...base,
      prompt,
      options,
      format: 'choice4',
    });
    const text = allText(p);
    expect(text).toContain('末尾の質問文です');
    for (const n of ['甲', '乙', '丙', '丁']) expect(text).toContain(`末尾${n}です`);
    expect(p.content.length).toBeLessThanOrEqual(2000);
    for (const e of p.embeds) expect((e.description ?? '').length).toBeLessThanOrEqual(4096);
    expect(() => validatePresentation(p)).not.toThrow();
    // No truncation markers were introduced by the builder.
    expect(text).not.toContain('…');
  });

  it('emoji / combining characters are counted and split grapheme-safely', () => {
    const family = '👨‍👩‍👧‍👦'; // one grapheme, many code units
    const prompt = family.repeat(300) + 'が'.repeat(100) + '最後の質問';
    const p = buildDailyQuestionPresentation({ ...base, prompt });
    expect(allText(p)).toContain('最後の質問');
    expect(graphemeLength(family)).toBe(1);
    const chunks = splitGraphemeSafe(family.repeat(50), 30);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(30 + family.length - 1);
      // No chunk starts/ends inside the ZWJ sequence: each chunk is whole families.
      expect(c.replaceAll(family, '')).toBe('');
    }
  });

  it('escapes Markdown, spoilers, code blocks and mentions without hiding text', () => {
    const raw = '**太字** ||ネタバレ|| ```code``` @everyone <@123456> \n> 引用行';
    const escaped = escapeDiscordText(raw);
    expect(escaped).not.toContain('||');
    expect(escaped).not.toContain('```');
    expect(escaped).not.toContain('@everyone');
    expect(escaped).toContain('太字');
    expect(escaped).toContain('ネタバレ');
    expect(escaped).toContain('引用行');
    const p = buildDailyQuestionPresentation({ ...base, prompt: raw });
    expect(allText(p)).toContain('ネタバレ');
  });

  it('just under the 2000 limit stays in content; just over moves whole units to embeds', () => {
    const exact = buildDailyQuestionPresentation({ ...base, prompt: 'あ'.repeat(1500) });
    expect(exact.content.length).toBeLessThanOrEqual(2000);
    const over = buildDailyQuestionPresentation({ ...base, prompt: 'あ'.repeat(1950) });
    expect(over.content).toBe(base.headerLines.join('\n'));
    expect(over.embeds.length).toBeGreaterThanOrEqual(1);
    expect(allText(over)).toContain('あ'.repeat(1950));
    expect(() => validatePresentation(over)).not.toThrow();
  });

  it('free_text: no options section, input-limit wording present', () => {
    const p = buildDailyQuestionPresentation({
      ...base,
      format: 'free_text',
      options: [],
      maxTextLength: 300,
      headerLines: [
        '🧠 今日の問題',
        '締切：<t:1793458740:f>',
        '最初の回答で確定します。最大300文字。確定後に結果を確認できます。',
      ],
    });
    expect(p.content).toContain('最大300文字');
    expect(p.content).toContain('回答方法');
    expect(p.content).not.toContain('①');
  });

  it('poster image: image embed carries no prompt text (no double-posting)', () => {
    const p = buildDailyQuestionPresentation({ ...base, imageAttachmentName: 'heroimg.webp' });
    expect(p.embeds).toHaveLength(1);
    expect(p.embeds[0]!.image?.url).toBe('attachment://heroimg.webp');
    expect(p.embeds[0]!.description).toBeUndefined();
    expect(p.content).toContain('架空の質問です');
  });

  it('pending wording is caller-controlled via header lines', () => {
    const p = buildDailyQuestionPresentation({
      ...base,
      headerLines: ['回答済みです。結果確定をお待ちください。'],
    });
    expect(p.content).toContain('結果確定をお待ちください');
    expect(p.content).toContain('架空の質問です');
  });

  it('button labels are the unified circled numbers within the 80-char limit', () => {
    expect([0, 1, 2, 3].map(choiceButtonLabel)).toEqual(['①', '②', '③', '④']);
    for (let i = 0; i < 4; i++) expect(choiceButtonLabel(i).length).toBeLessThanOrEqual(80);
    expect(() => choiceButtonLabel(4)).toThrow();
  });
});
