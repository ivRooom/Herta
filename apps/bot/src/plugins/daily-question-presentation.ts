/**
 * Shared full-text presentation for daily participation questions.
 *
 * Guarantee: the FULL prompt and ALL option labels are readable in the
 * text (content + embeds) of the SAME message that carries the answer
 * buttons, even if every attached image fails to load. Nothing is ever
 * truncated with slice/ellipsis: text either fits in `content`
 * (<= 2000 chars, measured AFTER escaping/decoration) or whole units
 * (prompt, one option, ...) are packed into embed descriptions of the
 * same message. A single unit longer than an embed description is split
 * only at grapheme boundaries (Intl.Segmenter), never mid-grapheme.
 *
 * Escaping approach (documented, tested): poster-controlled text is
 * escaped per line so Markdown cannot hide or reformat it away —
 * backslash first, then ` * _ ~ | and [ ] are backslash-escaped, a
 * leading `>` (quote) or `#`/`-`/`+` list/heading marker at a line start
 * is escaped, triple backticks therefore can never open a code block,
 * and `@` / `<@...>` style mentions get a zero-width space inserted so
 * they render as inert text (allowedMentions:{parse:[]} is still set by
 * callers as a second layer). Newlines and the text itself are preserved.
 */

export const DISCORD_CONTENT_LIMIT = 2000;
export const DISCORD_EMBED_DESCRIPTION_LIMIT = 4096;
export const DISCORD_EMBED_FIELD_VALUE_LIMIT = 1024;
export const DISCORD_EMBED_TOTAL_LIMIT = 6000;
export const DISCORD_BUTTON_LABEL_LIMIT = 80;
export const EMBED_COLOR = 0xb9a2ff;

export const CIRCLED_NUMBERS = ['①', '②', '③', '④'] as const;

const graphemeSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter('ja', { granularity: 'grapheme' })
    : null;

export function graphemesOf(value: string): string[] {
  if (graphemeSegmenter) return [...graphemeSegmenter.segment(value)].map((s) => s.segment);
  // Fallback: code-point iteration (surrogate-pair safe, but may split
  // ZWJ sequences — only used where Intl.Segmenter is unavailable).
  return [...value];
}

export function graphemeLength(value: string): number {
  return graphemesOf(value).length;
}

/** Split into chunks of at most `maxLength` UTF-16 units, grapheme-safe. */
export function splitGraphemeSafe(value: string, maxLength: number): string[] {
  if (maxLength <= 0) throw new Error('splitGraphemeSafe: maxLength must be positive');
  const chunks: string[] = [];
  let current = '';
  for (const g of graphemesOf(value)) {
    if (current && current.length + g.length > maxLength) {
      chunks.push(current);
      current = '';
    }
    // A single grapheme longer than maxLength cannot be split safely;
    // it is emitted whole (Discord counts it as-is) rather than broken.
    current += g;
  }
  if (current || !chunks.length) chunks.push(current);
  return chunks;
}

export function escapeDiscordText(value: string): string {
  return value
    .split('\n')
    .map((line) => {
      let out = line
        .replace(/\\/g, '\\\\')
        .replace(/([`*_~|\[\]])/g, '\\$1')
        // Mentions: keep them readable but inert.
        .replace(/@/g, '@\u200b')
        .replace(/<(@|#|@&)/g, '<\u200b$1');
      // Line-leading block markers (quote / heading / list) would
      // otherwise swallow or reformat the line.
      out = out.replace(/^(\s*)([>#])/, '$1\\$2').replace(/^(\s*)([-+])(\s)/, '$1\\$2$3');
      return out;
    })
    .join('\n');
}

export interface PresentationOption {
  id: string;
  label: string;
}

export interface PlainEmbed {
  color?: number;
  title?: string;
  description?: string;
  fields?: { name: string; value: string; inline?: boolean }[];
  image?: { url: string };
}

export interface DailyQuestionPresentationInput {
  /** Bot-generated header lines (trusted; NOT escaped). Joined with \n. */
  headerLines: string[];
  prompt: string;
  options: PresentationOption[];
  format: 'choice2' | 'choice3' | 'choice4' | 'image_choice' | 'audio_choice' | 'free_text';
  maxTextLength: number;
  /** Per-option suffix shown after the label, e.g. （正解） / （あなたの回答）. */
  optionSuffixes?: (string | null | undefined)[];
  /** Extra whole units (already-plain poster text; escaped here), e.g. the member's free-text answer in a review. */
  extraUnits?: { heading: string; text: string }[];
  /** Attachment file name of a poster/card image shown via an image-only embed. Never carries the prompt text. */
  imageAttachmentName?: string | null;
}

export interface DailyQuestionPresentation {
  content: string;
  embeds: PlainEmbed[];
}

/** The readable units, in order: prompt unit, option units, extras. */
export function presentationUnits(input: DailyQuestionPresentationInput): string[] {
  const units: string[] = [`❓ 問題\n${escapeDiscordText(input.prompt)}`];
  if (input.format === 'free_text') {
    units.push(`✍ 回答方法\n下のボタンから最大${input.maxTextLength}文字で回答してください`);
  } else {
    input.options.forEach((option, i) => {
      const suffix = input.optionSuffixes?.[i] ? ` ${input.optionSuffixes[i]}` : '';
      units.push(
        `${CIRCLED_NUMBERS[i] ?? `${i + 1}.`} ${escapeDiscordText(option.label)}${suffix}`,
      );
    });
  }
  for (const extra of input.extraUnits ?? []) {
    units.push(`${extra.heading}\n${escapeDiscordText(extra.text)}`);
  }
  return units;
}

function embedTotalLength(embeds: PlainEmbed[]): number {
  return embeds.reduce(
    (sum, e) =>
      sum +
      (e.title?.length ?? 0) +
      (e.description?.length ?? 0) +
      (e.fields ?? []).reduce((s, f) => s + f.name.length + f.value.length, 0),
    0,
  );
}

/** Validate a FINAL payload against every Discord limit this flow uses. Throws on violation — never truncates. */
export function validatePresentation(p: DailyQuestionPresentation): void {
  if (p.content.length > DISCORD_CONTENT_LIMIT)
    throw new Error(
      `DailyQuestionPresentation: content ${p.content.length} > ${DISCORD_CONTENT_LIMIT}`,
    );
  for (const e of p.embeds) {
    if (e.description && e.description.length > DISCORD_EMBED_DESCRIPTION_LIMIT)
      throw new Error('DailyQuestionPresentation: embed description too long');
    for (const f of e.fields ?? [])
      if (f.value.length > DISCORD_EMBED_FIELD_VALUE_LIMIT)
        throw new Error('DailyQuestionPresentation: embed field value too long');
  }
  if (embedTotalLength(p.embeds) > DISCORD_EMBED_TOTAL_LIMIT)
    throw new Error('DailyQuestionPresentation: embed total too long');
  if (p.embeds.length > 10) throw new Error('DailyQuestionPresentation: too many embeds');
}

export function buildDailyQuestionPresentation(
  input: DailyQuestionPresentationInput,
): DailyQuestionPresentation {
  const header = input.headerLines.join('\n');
  const units = presentationUnits(input);
  const imageEmbed: PlainEmbed[] = input.imageAttachmentName
    ? [{ color: EMBED_COLOR, image: { url: `attachment://${input.imageAttachmentName}` } }]
    : [];

  const fullContent = [header, ...units].filter((s) => s.length).join('\n\n');
  if (fullContent.length <= DISCORD_CONTENT_LIMIT) {
    const presentation = { content: fullContent, embeds: imageEmbed };
    validatePresentation(presentation);
    return presentation;
  }

  // Over the content limit: header stays in content; prompt + options move
  // into embeds of the same message, packed as whole units. A unit longer
  // than one description is grapheme-split across consecutive descriptions.
  if (header.length > DISCORD_CONTENT_LIMIT)
    throw new Error('DailyQuestionPresentation: header alone exceeds content limit');
  const embeds: PlainEmbed[] = [];
  let current = '';
  const flush = () => {
    if (current) embeds.push({ color: EMBED_COLOR, description: current });
    current = '';
  };
  for (const unit of units) {
    const pieces =
      unit.length <= DISCORD_EMBED_DESCRIPTION_LIMIT
        ? [unit]
        : splitGraphemeSafe(unit, DISCORD_EMBED_DESCRIPTION_LIMIT);
    for (const piece of pieces) {
      const candidate = current ? `${current}\n\n${piece}` : piece;
      if (candidate.length <= DISCORD_EMBED_DESCRIPTION_LIMIT) current = candidate;
      else {
        flush();
        current = piece;
      }
    }
  }
  flush();
  const presentation = { content: header, embeds: [...embeds, ...imageEmbed] };
  validatePresentation(presentation);
  return presentation;
}

/** Header lines for a fresh (unanswered) question, preserving the previous wording. */
export function questionHeaderLines(question: {
  slot: 'daily' | 'bonus' | 'rescue';
  closesAt: string;
  format: DailyQuestionPresentationInput['format'];
  maxTextLength: number;
  scoring: string;
}): string[] {
  const title =
    question.slot === 'bonus'
      ? '🎭 ボーナス問題'
      : question.slot === 'rescue'
        ? '🆘 追加問題'
        : '🧠 今日の問題';
  const deadline = `締切：<t:${Math.floor(Date.parse(question.closesAt) / 1000)}:f>`;
  const rules = `最初の回答で確定します。${question.format === 'free_text' ? `最大${question.maxTextLength}文字。` : ''}${question.scoring === 'instant' ? '即時採点します。' : '確定後に結果を確認できます。'}`;
  return [title, deadline, rules];
}

/** Button label for choice index i: the unified circled number only (full label text lives in the message text). */
export function choiceButtonLabel(index: number): string {
  const label = CIRCLED_NUMBERS[index];
  if (!label) throw new Error(`choiceButtonLabel: no circled number for index ${index}`);
  return label;
}
