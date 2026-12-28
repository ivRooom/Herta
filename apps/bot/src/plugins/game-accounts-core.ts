import type {
  BuildScoreFormulaCatalogueEntry,
  BuildScoreTargetProfile,
  GameAccountListEntry,
  GameAccountsRequestInput,
  GameRankingAxis,
  GameRankingEntry,
  GameRankingFormula,
  GameScoreFormula,
  HoyolabEndgameEntry,
  HoyolabProgressSnapshot,
  IvrmGameAccountsResult,
  ShowcaseCharacterScore,
} from './game-accounts-ivrm.js';

/** Web (ivrm-web) のゲームアカウント登録画面。本人向け導線は常にここへ寄せる。 */
export const MEMBER_GAME_ACCOUNTS_URL = 'https://member.ivrm.jp/profile';

export interface GameDefinition {
  code: string;
  name: string;
  /** スコアの呼称 (原神=聖遺物、スタレ=遺物、ZZZ=ドライブディスク)。 */
  scoreLabel: string;
  /** Enka ショーケース取得に対応しているか (鳴潮・NTE は UID 登録のみ)。 */
  showcaseSupported: boolean;
}

export const GAME_DEFINITIONS: readonly GameDefinition[] = [
  { code: 'genshin', name: '原神', scoreLabel: '聖遺物スコア', showcaseSupported: true },
  {
    code: 'starrail',
    name: '崩壊：スターレイル',
    scoreLabel: '遺物スコア',
    showcaseSupported: true,
  },
  {
    code: 'zzz',
    name: 'ゼンレスゾーンゼロ',
    scoreLabel: 'ドライブディスクスコア',
    showcaseSupported: true,
  },
  {
    code: 'endfield',
    name: 'アークナイツ：エンドフィールド',
    scoreLabel: '装備スコア',
    showcaseSupported: true,
  },
  { code: 'wuthering', name: '鳴潮', scoreLabel: 'スコア', showcaseSupported: false },
  { code: 'nte', name: 'NTE', scoreLabel: 'スコア', showcaseSupported: false },
];

export const GAME_CHOICES = GAME_DEFINITIONS.map((game) => ({
  name: game.name,
  value: game.code,
}));

export function gameDefinition(gameCode: string): GameDefinition | undefined {
  return GAME_DEFINITIONS.find((game) => game.code === gameCode);
}

export function gameName(gameCode: string): string {
  return gameDefinition(gameCode)?.name ?? gameCode;
}

export function scoreLabel(gameCode: string): string {
  return gameDefinition(gameCode)?.scoreLabel ?? 'スコア';
}

export function isShowcaseSupported(gameCode: string): boolean {
  return gameDefinition(gameCode)?.showcaseSupported ?? false;
}

/**
 * HoYoLAB 戦績 (探索度) に対応しているか。API の progress アクションが
 * 受け付けるのは原神・崩壊：スターレイル・ゼンレスゾーンゼロで、他タイトルは
 * 422 (progress_not_supported) を返す。表示側も同じ集合で先に案内する。
 */
const PROGRESS_SUPPORTED_GAMES: ReadonlySet<string> = new Set(['genshin', 'starrail', 'zzz']);

export function isProgressSupported(gameCode: string): boolean {
  return PROGRESS_SUPPORTED_GAMES.has(gameCode);
}

const jstDateTimeFormatter = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** ISO 8601 を JST 表記にする。未取得・不正値は「未取得」。 */
export function formatJstDateTime(iso: string | null | undefined): string {
  if (!iso) return '未取得';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '未取得';
  return `${jstDateTimeFormatter.format(date)} (JST)`;
}

const ROLL_STAT_LABELS: Record<string, string> = {
  critRate: '会心率',
  critDmg: '会心ダメージ',
  atkPercent: '攻撃力%',
  atk: '攻撃力',
  hpPercent: 'HP%',
  hp: 'HP',
  defPercent: '防御力%',
  def: '防御力',
  energyRecharge: '元素チャージ効率',
  elementalMastery: '元素熟知',
  spd: '速度',
  effectHitRate: '効果命中',
  effectRes: '効果抵抗',
  breakEffect: '撃破特効',
  healingBoost: '治癒バフ',
};

/** 表示順の優先度: 会心系を先頭に固定し、同順位はロール数の多い順にする。 */
const ROLL_STAT_PRIORITY: Record<string, number> = { critRate: 0, critDmg: 1 };

function sortedRollEntries(rolls: Record<string, number>): [string, number][] {
  return Object.entries(rolls)
    .filter(([, count]) => count > 0)
    .sort(
      (a, b) =>
        b[1] - a[1] ||
        (ROLL_STAT_PRIORITY[a[0]] ?? 2) - (ROLL_STAT_PRIORITY[b[0]] ?? 2) ||
        a[0].localeCompare(b[0]),
    );
}

export function formatRolls(rolls: Record<string, number>): string {
  const entries = sortedRollEntries(rolls);
  if (entries.length === 0) return '有効ロールなし';
  return entries.map(([stat, count]) => `${ROLL_STAT_LABELS[stat] ?? stat}×${count}`).join('・');
}

/**
 * スコア表示用の短縮ラベル。Embed のフィールドは文字数制限が厳しいため、
 * 部位別内訳ではこちらを使う。情報 (有効ロールの種類と回数) は落とさない。
 */
const ROLL_STAT_SHORT_LABELS: Record<string, string> = {
  critRate: '率',
  critDmg: 'ダメ',
  atkPercent: '攻撃%',
  atk: '攻撃',
  hpPercent: 'HP%',
  hp: 'HP',
  defPercent: '防御%',
  def: '防御',
  energyRecharge: 'チャージ',
  elementalMastery: '熟知',
  spd: '速度',
  effectHitRate: '命中',
  effectRes: '抵抗',
  breakEffect: '撃破',
  healingBoost: '治癒',
};

export function formatRollsShort(rolls: Record<string, number>): string {
  const entries = sortedRollEntries(rolls);
  if (entries.length === 0) return '有効ロールなし';
  return entries
    .map(([stat, count]) => `${ROLL_STAT_SHORT_LABELS[stat] ?? stat}×${count}`)
    .join('・');
}

/**
 * スコア凡例 (短縮ラベルのうち自明でないものだけ)。Embed ごとに1回だけ
 * フッターへ入れる。原神は元素系の短縮が多いので専用の凡例を持つ。
 */
export function scoreRollLegend(gameCode: string): string {
  return gameCode === 'genshin'
    ? '率=会心率・ダメ=会心ダメージ・チャージ=元素チャージ効率・熟知=元素熟知'
    : '率=会心率・ダメ=会心ダメージ';
}

/**
 * 部位名。API の artifactScore.perPiece はスロット情報を持たず、ゲーム内の
 * 部位順 (Enka の並び) で返るため、並び順から部位名を割り当てる。
 * 原神・スタレは固定順、ZZZ はディスク番号、エンドフィールドは装備番号。
 */
const SCORE_PIECE_LABELS: Record<string, readonly string[]> = {
  genshin: ['花', '羽', '砂', '杯', '冠'],
  starrail: ['頭', '腕', '胴', '脚', '球', '縄'],
};

export function scorePieceLabel(gameCode: string, index: number): string {
  const labels = SCORE_PIECE_LABELS[gameCode];
  if (labels) return labels[index] ?? `部位${index + 1}`;
  if (gameCode === 'zzz') return `ディスク${index + 1}`;
  if (gameCode === 'endfield') return `装備${index + 1}`;
  return `部位${index + 1}`;
}

/** スコアバーの満点 (合計 CV の現実的な上限)。原神は5部位、他は6部位相当。 */
export const SCORE_BAR_MAX: Record<string, number> = {
  genshin: 250,
  starrail: 300,
  zzz: 300,
  endfield: 200,
};
export const SCORE_BAR_DEFAULT_MAX = 250;
export const SCORE_BAR_SEGMENTS = 10;

/** 合計スコアをブロック文字のバーにする (例: ▰▰▰▰▰▰▱▱▱▱)。 */
export function formatScoreBar(total: number, gameCode: string): string {
  const max = SCORE_BAR_MAX[gameCode] ?? SCORE_BAR_DEFAULT_MAX;
  const ratio = Math.min(1, Math.max(0, total / max));
  const filled = Math.round(ratio * SCORE_BAR_SEGMENTS);
  return '▰'.repeat(filled) + '▱'.repeat(SCORE_BAR_SEGMENTS - filled);
}

export const PERCENT_BAR_SEGMENTS = 10;

/** 探索度 (%) をスコアと同じブロック文字のバーにする。範囲外は丸める。 */
export function formatPercentBar(percent: number): string {
  const ratio = Math.min(1, Math.max(0, percent / 100));
  const filled = Math.round(ratio * PERCENT_BAR_SEGMENTS);
  return '▰'.repeat(filled) + '▱'.repeat(PERCENT_BAR_SEGMENTS - filled);
}

/** 探索度 (%) の数値表記。小数1桁までだが、整数なら小数部を落とす。 */
export function formatPercent(percent: number): string {
  return Number.isInteger(percent) ? `${percent}` : percent.toFixed(1);
}

/** ivrm-web 連携の失敗状態を、本人向けの案内文へ変換する。 */
export function formatGameAccountsError(
  result: Exclude<IvrmGameAccountsResult, { status: 'ok' }>,
): string {
  switch (result.status) {
    case 'not-linked':
      return `ivrm-webの会員連携が見つかりません。先に ${MEMBER_GAME_ACCOUNTS_URL} へDiscordでログインして会員登録を済ませてください。その後はこのコマンドでも登録できます。`;
    case 'not-found':
      return result.error === 'game_not_found'
        ? 'そのゲームは連携対象外です。対応タイトルは /game link の選択肢から選んでください。'
        : 'そのゲームのUIDはまだ登録されていません。/game link で登録してください。';
    case 'invalid-input':
      return result.field
        ? `入力を確認してください（${result.field}：${result.message}）`
        : `入力を確認してください（${result.message}）`;
    case 'card-unavailable':
      return 'カード画像は現在表示できません。';
    case 'ranking-card-unavailable':
      return 'ランキング画像は現在表示できません。';
    case 'progress-unsupported':
      return 'そのゲームは探索度表示に未対応です。対応しているのは原神・崩壊：スターレイル・ゼンレスゾーンゼロです。';
    case 'ineligible-guild':
      return 'このサーバーはivrm-webの会員情報連携の対象外です。';
    case 'unconfigured':
      return 'ivrm-webの会員情報連携は未設定です。管理者に連携設定を確認してください。';
    case 'unavailable':
      return 'ivrm-webへ現在接続できません。少し待ってからお試しください。';
  }
}

// ---------------------------------------------------------------------------
// Embed ペイロード生成 (#909)。平文の羅列では分かりにくいという Owner
// フィードバックを受け、/game の結果表示を Discord Embed に寄せる。
// core は discord.js に依存しない純粋層なので、EmbedBuilder ではなく
// APIEmbed 互換のプレーンオブジェクトを返し、プラグイン側がそのまま
// `embeds` に渡す (fortune は EmbedBuilder 利用だが、結果は同形)。
// ---------------------------------------------------------------------------

export interface GameEmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

export interface GameEmbed {
  title?: string;
  description?: string;
  color: number;
  fields?: GameEmbedField[];
  footer?: { text: string };
}

/** ポータル (member.ivrm.jp) のミント系アクセントに寄せた基調色。 */
export const EMBED_COLOR_PRIMARY = 0x34d399;
/** 成功 (登録・解除の完了など) は基調のミントで示す。 */
export const EMBED_COLOR_SUCCESS = EMBED_COLOR_PRIMARY;
/** エラーは赤系で明確に分ける。 */
export const EMBED_COLOR_ERROR = 0xed4245;
/** 解除確認など、注意を促す場面はアンバー。 */
export const EMBED_COLOR_WARNING = 0xf0b232;
/** キャンセルなど中立的な通知はグレー。 */
export const EMBED_COLOR_NEUTRAL = 0x9aa5b1;

// Discord の Embed 制限。純粋関数側で必ずこの範囲に収める。
export const MAX_EMBED_TITLE_CHARS = 256;
export const MAX_EMBED_DESCRIPTION_CHARS = 4096;
export const MAX_EMBED_FIELD_NAME_CHARS = 256;
export const MAX_EMBED_FIELD_VALUE_CHARS = 1024;
export const MAX_EMBED_FOOTER_CHARS = 2048;
export const MAX_EMBED_FIELDS = 25;
export const MAX_EMBED_TOTAL_CHARS = 6000;

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 1)}…`;
}

/** Embed 全体の文字数 (Discord の 6000 字制限の数え方に合わせた合計)。 */
export function embedCharacterCount(embed: GameEmbed): number {
  let total = (embed.title?.length ?? 0) + (embed.description?.length ?? 0);
  total += embed.footer?.text.length ?? 0;
  for (const field of embed.fields ?? []) total += field.name.length + field.value.length;
  return total;
}

export type NoticeTone = 'success' | 'error' | 'warning' | 'neutral';

const NOTICE_COLORS: Record<NoticeTone, number> = {
  success: EMBED_COLOR_SUCCESS,
  error: EMBED_COLOR_ERROR,
  warning: EMBED_COLOR_WARNING,
  neutral: EMBED_COLOR_NEUTRAL,
};

/** 短い通知文を色分けした小さな Embed にする。 */
export function buildNoticeEmbed(description: string, tone: NoticeTone): GameEmbed {
  return {
    description: truncate(description, MAX_EMBED_DESCRIPTION_CHARS),
    color: NOTICE_COLORS[tone],
  };
}

/** 連携エラーは現行の文言そのままを赤い Embed で出す。 */
export function buildGameAccountsErrorEmbed(
  result: Exclude<IvrmGameAccountsResult, { status: 'ok' }>,
): GameEmbed {
  return buildNoticeEmbed(formatGameAccountsError(result), 'error');
}

export function buildLinkSuccessEmbed(
  result: Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'link' }>,
): GameEmbed {
  const name = gameName(result.account.gameCode);
  const lines = ['Webのマイページにも反映されます。'];
  if (!isShowcaseSupported(result.account.gameCode)) {
    lines.push('このタイトルはショーケース取得に未対応のため、UIDの登録のみ行いました。');
  } else if (result.showcase.status === 'ok' && result.showcase.fetchedAt) {
    lines.push(`ショーケースを取得しました（${formatJstDateTime(result.showcase.fetchedAt)}）。`);
  } else {
    lines.push(
      `ショーケースはまだ取得できていません（状態：${result.showcase.status}）。時間をおいて /game score で確認してください。`,
    );
  }
  return {
    title: truncate(
      `✅ ${name} のUID（${result.account.uid}）を登録しました`,
      MAX_EMBED_TITLE_CHARS,
    ),
    description: truncate(lines.join('\n'), MAX_EMBED_DESCRIPTION_CHARS),
    color: EMBED_COLOR_SUCCESS,
  };
}

export function buildUnlinkSuccessEmbed(gameCode: string): GameEmbed {
  return {
    title: truncate(`🗑️ ${gameName(gameCode)} のUID登録を解除しました`, MAX_EMBED_TITLE_CHARS),
    description: 'Webのマイページにも反映されます。',
    color: EMBED_COLOR_SUCCESS,
  };
}

export function buildUnlinkConfirmEmbed(gameCode: string): GameEmbed {
  const name = gameName(gameCode);
  return {
    title: truncate(`⚠️ ${name} のUID登録の解除`, MAX_EMBED_TITLE_CHARS),
    description: `${name} のUID登録を解除します。Webのマイページからも消えます。よろしいですか？`,
    color: EMBED_COLOR_WARNING,
  };
}

export function buildUnlinkCancelledEmbed(gameCode: string): GameEmbed {
  return buildNoticeEmbed(`${gameName(gameCode)} のUID登録の解除をキャンセルしました。`, 'neutral');
}

function buildListField(account: GameAccountListEntry): GameEmbedField {
  const lines = [`UID ${account.uid}`];
  if (!isShowcaseSupported(account.gameCode)) lines.push('ショーケース未対応（UID登録のみ）');
  else if (account.showcaseFetchedAt)
    lines.push(`最終同期：${formatJstDateTime(account.showcaseFetchedAt)}`);
  else lines.push('最終同期：未取得');
  return {
    name: truncate(gameName(account.gameCode), MAX_EMBED_FIELD_NAME_CHARS),
    value: truncate(lines.join('\n'), MAX_EMBED_FIELD_VALUE_CHARS),
  };
}

export function buildListEmbed(
  result: Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'list' }>,
): GameEmbed {
  const title = '🎮 登録済みのゲームアカウント';
  if (result.accounts.length === 0)
    return {
      title,
      description: `登録済みのゲームアカウントはありません。/game link で登録するか、${MEMBER_GAME_ACCOUNTS_URL} のマイページから登録してください。`,
      color: EMBED_COLOR_PRIMARY,
    };
  const description = '登録内容はWebのマイページと同期しています。';
  // スコア用と同じく、Embed 全体の文字数予算 (6000) を追跡する。
  // UID が極端に長い場合でも Discord に拒否されないようにするため。
  const fields: GameEmbedField[] = [];
  let usedChars = title.length + description.length;
  let omitted = 0;
  for (let index = 0; index < result.accounts.length; index += 1) {
    const field = buildListField(result.accounts[index]!);
    const remainingAfter = result.accounts.length - index - 1;
    // 最後の1枠は「ほか N 件」フィールドのために空けておく。
    const fillsLastSlot = fields.length + 1 >= MAX_EMBED_FIELDS && remainingAfter > 0;
    if (
      fillsLastSlot ||
      usedChars + field.name.length + field.value.length > MAX_EMBED_TOTAL_CHARS
    ) {
      omitted = result.accounts.length - index;
      break;
    }
    fields.push(field);
    usedChars += field.name.length + field.value.length;
  }
  if (omitted > 0) {
    const omissionField: GameEmbedField = {
      name: `…ほか ${omitted} 件のアカウント`,
      value: '表示しきれない分はWebのマイページで確認してください。',
    };
    if (
      fields.length < MAX_EMBED_FIELDS &&
      usedChars + omissionField.name.length + omissionField.value.length <= MAX_EMBED_TOTAL_CHARS
    ) {
      fields.push(omissionField);
    }
  }
  return { title, description, color: EMBED_COLOR_PRIMARY, fields };
}

function buildCharacterScoreField(
  gameCode: string,
  character: ShowcaseCharacterScore,
  formula: GameScoreFormula = 'cv',
): GameEmbedField {
  const label = character.name ?? `キャラクターID ${character.id}`;
  if (!character.artifactScore)
    return {
      name: truncate(`${label} Lv.${character.level}`, MAX_EMBED_FIELD_NAME_CHARS),
      value: 'スコアなし',
    };
  if (formula === 'rolls') return buildCharacterRollsField(gameCode, character);
  if (formula === 'role') return buildCharacterRoleField(gameCode, character);
  const lines = [formatScoreBar(character.artifactScore.total, gameCode)];
  if (character.artifactScore.perPiece.length === 0) {
    lines.push('部位別の内訳はありません');
  } else {
    character.artifactScore.perPiece.forEach((piece, index) => {
      lines.push(
        `${scorePieceLabel(gameCode, index)} CV ${piece.cv.toFixed(1)}（${formatRollsShort(piece.rolls)}）`,
      );
    });
  }
  return {
    name: truncate(
      `${label} Lv.${character.level} ・ スコア ${character.artifactScore.total.toFixed(1)}`,
      MAX_EMBED_FIELD_NAME_CHARS,
    ),
    value: truncate(lines.join('\n'), MAX_EMBED_FIELD_VALUE_CHARS),
  };
}

/** 1部位あたりのロール数の上限 (カード側の ROLLS 合計/9 と同じ)。 */
export const SCORE_ROLLS_PER_PIECE_MAX = 9;

/** ロール系スコア (有効ロール数・ロール最適化) のバーをロール上限で割る。 */
export function formatRollsBar(total: number, pieceCount: number): string {
  const max = SCORE_ROLLS_PER_PIECE_MAX * Math.max(1, pieceCount);
  const ratio = Math.min(1, Math.max(0, total / max));
  const filled = Math.round(ratio * SCORE_BAR_SEGMENTS);
  return '▰'.repeat(filled) + '▱'.repeat(SCORE_BAR_SEGMENTS - filled);
}

/** 有効ロール数の合計 (ランキングの rolls 方式と同じ数え方)。 */
export function scoreRollsTotal(character: ShowcaseCharacterScore): number | null {
  if (!character.artifactScore) return null;
  let total = 0;
  for (const piece of character.artifactScore.perPiece) {
    for (const count of Object.values(piece.rolls)) total += count;
  }
  return total;
}

function buildCharacterRollsField(
  gameCode: string,
  character: ShowcaseCharacterScore,
): GameEmbedField {
  const label = character.name ?? `キャラクターID ${character.id}`;
  const score = character.artifactScore!;
  const total = scoreRollsTotal(character) ?? 0;
  const lines = [formatRollsBar(total, score.perPiece.length)];
  if (score.perPiece.length === 0) {
    lines.push('部位別の内訳はありません');
  } else {
    score.perPiece.forEach((piece, index) => {
      const pieceTotal = Object.values(piece.rolls).reduce((sum, count) => sum + count, 0);
      lines.push(
        `${scorePieceLabel(gameCode, index)} ${pieceTotal} ロール（${formatRollsShort(piece.rolls)}）`,
      );
    });
  }
  return {
    name: truncate(
      `${label} Lv.${character.level} ・ 有効ロール数 ${total}`,
      MAX_EMBED_FIELD_NAME_CHARS,
    ),
    value: truncate(lines.join('\n'), MAX_EMBED_FIELD_VALUE_CHARS),
  };
}

const SCORE_ROLE_LABELS: Record<string, string> = {
  attacker: 'アタッカー',
  subAttacker: 'サブアタッカー',
  supporter: 'サポーター',
  sustain: 'サステイン',
};

export function scoreRoleLabel(role: string): string {
  return Object.hasOwn(SCORE_ROLE_LABELS, role) ? (SCORE_ROLE_LABELS[role] as string) : role;
}

function buildCharacterRoleField(
  gameCode: string,
  character: ShowcaseCharacterScore,
): GameEmbedField {
  const label = character.name ?? `キャラクターID ${character.id}`;
  const roleScore = character.artifactScore?.roleScore;
  if (!roleScore) {
    return {
      name: truncate(
        `${label} Lv.${character.level} ・ ロール最適化 未計算`,
        MAX_EMBED_FIELD_NAME_CHARS,
      ),
      value: 'ロール最適化スコアはまだ計算されていません。ショーケースの再取得後に表示されます。',
    };
  }
  const lines = [
    `役割：${scoreRoleLabel(roleScore.role)}`,
    formatRollsBar(roleScore.total, roleScore.perPiece.length),
  ];
  if (roleScore.perPiece.length === 0) {
    lines.push('部位別の内訳はありません');
  } else {
    roleScore.perPiece.forEach((value, index) => {
      lines.push(`${scorePieceLabel(gameCode, index)} ${value.toFixed(1)}`);
    });
  }
  return {
    name: truncate(
      `${label} Lv.${character.level} ・ ロール最適化 ${roleScore.total.toFixed(1)}`,
      MAX_EMBED_FIELD_NAME_CHARS,
    ),
    value: truncate(lines.join('\n'), MAX_EMBED_FIELD_VALUE_CHARS),
  };
}

export function buildScoreEmbed(
  result: Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'score' }>,
): GameEmbed {
  const name = gameName(result.gameCode);
  const title = truncate(`🎮 ${name}の${scoreLabel(result.gameCode)}`, MAX_EMBED_TITLE_CHARS);
  if (!result.hasSnapshot || result.characters.length === 0)
    return {
      title,
      description: truncate(
        `${name} のショーケースはまだ取得できていません（状態：${result.showcaseStatus ?? '未取得'}）。/game link で登録し直すか、${MEMBER_GAME_ACCOUNTS_URL} のマイページで同期してください。`,
        MAX_EMBED_DESCRIPTION_CHARS,
      ),
      color: EMBED_COLOR_NEUTRAL,
    };
  // スコアがあるキャラが1人でもいれば、短縮ラベルの凡例をフッターに1回だけ入れる。
  const hasAnyScore = result.characters.some((character) => character.artifactScore);
  const footerText = truncate(
    hasAnyScore
      ? `UID ${result.uid} ・ 取得：${formatJstDateTime(result.fetchedAt)} ・ 凡例：${scoreRollLegend(result.gameCode)}`
      : `UID ${result.uid} ・ 取得：${formatJstDateTime(result.fetchedAt)}`,
    MAX_EMBED_FOOTER_CHARS,
  );
  const fields: GameEmbedField[] = [];
  let usedChars = title.length + footerText.length;
  let omitted = 0;
  for (let index = 0; index < result.characters.length; index += 1) {
    const field = buildCharacterScoreField(result.gameCode, result.characters[index]!);
    const remainingAfter = result.characters.length - index - 1;
    // 最後の1枠は「ほか N 件」フィールドのために空けておく。
    const fillsLastSlot = fields.length + 1 >= MAX_EMBED_FIELDS && remainingAfter > 0;
    if (
      fillsLastSlot ||
      usedChars + field.name.length + field.value.length > MAX_EMBED_TOTAL_CHARS
    ) {
      omitted = result.characters.length - index;
      break;
    }
    fields.push(field);
    usedChars += field.name.length + field.value.length;
  }
  if (omitted > 0) {
    const omissionField: GameEmbedField = {
      name: `…ほか ${omitted} 件のキャラクター`,
      value: '表示しきれない分はWebのマイページで確認してください。',
    };
    if (
      fields.length < MAX_EMBED_FIELDS &&
      usedChars + omissionField.name.length + omissionField.value.length <= MAX_EMBED_TOTAL_CHARS
    ) {
      fields.push(omissionField);
    }
  }
  return { title, color: EMBED_COLOR_PRIMARY, fields, footer: { text: footerText } };
}

/**
 * カード切替 UI (#1147 S3c) の対象キャラ数上限。API の一括カード生成
 * (GAME_CARD_MAX_BATCH) と同じ 6 に揃える。
 */
export const SCORE_SWITCHER_MAX_CHARACTERS = 6;

/**
 * カード切替 UI の対象はスコアが付いたキャラだけ (カードはスコア付き
 * キャラにしか生成されない)。ショーケース順のまま上限件数に切る。
 */
export function scoreSwitcherCharacters(
  result: Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'score' }>,
): ShowcaseCharacterScore[] {
  return result.characters
    .filter((character) =>
      character.cardAvailable !== undefined
        ? character.cardAvailable
        : character.artifactScore !== null,
    )
    .slice(0, SCORE_SWITCHER_MAX_CHARACTERS);
}

/**
 * 1体分だけのスコア Embed。カード画像に添える小さい Embed と、画像が
 * 使えない場合のフォールバック表示を兼ねる。フッターには切替 UI の
 * 位置 (n / 総数) も入れる。対象キャラが結果に無い場合は null。
 */
export function buildScoreCharacterEmbed(
  result: Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'score' }>,
  characterId: string,
  formula: GameScoreFormula = 'cv',
  state?: ScoreViewState,
): GameEmbed | null {
  if (!result.hasSnapshot) return null;
  const character = result.characters.find((entry) => entry.id === characterId);
  if (!character) return null;
  const name = gameName(result.gameCode);
  const title = truncate(`🎮 ${name}の${scoreLabel(result.gameCode)}`, MAX_EMBED_TITLE_CHARS);
  const switcher = scoreSwitcherCharacters(result);
  const position = switcher.findIndex((entry) => entry.id === characterId);
  const footerParts = [`UID ${result.uid}`, `取得：${formatJstDateTime(result.fetchedAt)}`];
  // The roll legend explains the short labels in the CV / rolls fields;
  // the role field shows plain per-piece values instead.
  if (character.artifactScore && formula !== 'role')
    footerParts.push(`凡例：${scoreRollLegend(result.gameCode)}`);
  if (formula !== 'cv') footerParts.push(`計算方法：${scoreFormulaLabel(formula)}`);
  if (position >= 0 && switcher.length > 1)
    footerParts.push(`${position + 1} / ${switcher.length}`);
  const fields = [buildCharacterScoreField(result.gameCode, character, formula)];
  // #3385 S6: the embed also carries the API's build-score
  // block and the selected target profile. #3508: whenever the
  // character has a build score the block is always carried —
  // the headline gate was abolished with the toggle. Characters
  // without a build score keep the exact pre-S6 single-field
  // shape.
  if (character.buildScore)
    fields.push(
      ...buildScoreCharacterFields(result.gameCode, character, state ?? SCORE_VIEW_DEFAULT_STATE),
    );
  return {
    title,
    color: EMBED_COLOR_PRIMARY,
    fields,
    footer: { text: truncate(footerParts.join(' ・ '), MAX_EMBED_FOOTER_CHARS) },
  };
}

/**
 * カード主表示のときの要約 Embed (#1295 H-1)。PNG ビルドカードが
 * 主表示なので、テキスト側はキャラ名・見出しスコア・選択中の
 * 計算基準と設定版だけに絞る。部位別の内訳などの詳細は詳細表示
 * (buildScoreDetailEmbed) に集約し、ここには一切出さない。
 * 従来スコア (CV 等) の値も見出しがビルドスコアのときは併記し、
 * 旧 score をビルドスコアで上書きしない。計算基準の表示名は
 * API 応答 (カタログ / buildScore.formula) からだけ組み立て、
 * Bot 側に方式名・係数を複製しない。対象キャラが無い場合は null。
 * state は呼び出し側との互換のため引数として残すが、選択ラベルは
 * API ブロック (buildScore.selection) から組み立てるため未使用 (#1305)。
 */
export function buildScoreCardSummaryEmbed(
  result: Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'score' }>,
  characterId: string,
  formula: GameScoreFormula = 'cv',
  _state?: ScoreViewState,
): GameEmbed | null {
  if (!result.hasSnapshot) return null;
  const character = result.characters.find((entry) => entry.id === characterId);
  if (!character) return null;
  const name = gameName(result.gameCode);
  const title = truncate(`🎮 ${name}の${scoreLabel(result.gameCode)}`, MAX_EMBED_TITLE_CHARS);
  const label = character.name ?? `キャラクターID ${character.id}`;
  const buildScore = character.buildScore ?? null;
  // #3508: whenever a build score exists it is the headline —
  // the legacy headline was abolished so the card PNG (which
  // draws the build-score view) and the text can never disagree.
  // Characters without a build score keep the legacy field.
  const buildHeadline = buildScore !== null;
  // The legacy headline reuses the full character field's name
  // verbatim, so the summary shows exactly the same score label
  // and value as the text view for the selected formula (CV /
  // rolls / role) — never a differently computed number.
  let fieldName: string;
  if (buildScore && buildScore.kind === 'score' && buildScore.total !== null) {
    fieldName = `${label} Lv.${character.level} ・ ビルドスコア ${buildScore.total.toFixed(1)}`;
  } else if (buildScore && buildScore.kind === 'contribution_only') {
    fieldName = `${label} Lv.${character.level} ・ 装備寄与（スコア換算なし）`;
  } else {
    fieldName = buildCharacterScoreField(result.gameCode, character, formula).name;
  }
  const lines: string[] = [];
  // The legacy score stays visible next to a build headline so the
  // build score never silently replaces it (#3385 invariant).
  if (buildHeadline && character.artifactScore) {
    lines.push(`従来スコア ${character.artifactScore.total.toFixed(1)}`);
  }
  if (buildScore) {
    // #1305 S8-HERTA: Member と同じ「自動（方式名）」「手動（方式名）」
    // の1文字列形式とし、決定理由は別行で出す (監査 R-11)。ラベルは
    // API ブロック (buildScore.selection) から組み立てる。見出しは
    // #3508 以降ビルドスコアが常時見出し (field name) になるため、
    // B 側にあった「見出しでない場合の total 行」は重複するので入れない。
    lines.push(
      `計算基準：${buildScoreSelectionLabel(buildScore, result.buildScoreFormulas ?? [])} ・ 設定版 ${buildScore.settingsVersion}`,
    );
    if (buildScore.selection.state !== 'manual')
      lines.push(`決定理由：${buildScoreReasonLabel(buildScore.selection.reason)}`);
    if (buildScore.selection.provisional) lines.push('計算基準は暫定表示です');
  }
  // #3508: no 計算方法 line — the legacy formula no longer
  // drives anything in this view (its select was removed), so
  // naming it would suggest a choice that does not exist.
  if (lines.length === 0) lines.push('詳細は「詳細表示」で確認できます');
  const switcher = scoreSwitcherCharacters(result);
  const position = switcher.findIndex((entry) => entry.id === characterId);
  const footerParts = [`UID ${result.uid}`, `取得：${formatJstDateTime(result.fetchedAt)}`];
  if (position >= 0 && switcher.length > 1)
    footerParts.push(`${position + 1} / ${switcher.length}`);
  return {
    title,
    color: EMBED_COLOR_PRIMARY,
    fields: [
      {
        name: truncate(fieldName, MAX_EMBED_FIELD_NAME_CHARS),
        value: truncate(lines.join('\n'), MAX_EMBED_FIELD_VALUE_CHARS),
      },
    ],
    footer: { text: truncate(footerParts.join(' ・ '), MAX_EMBED_FOOTER_CHARS) },
  };
}

export function buildUnsupportedScoreEmbed(gameCode: string): GameEmbed {
  return buildNoticeEmbed(
    `${gameName(gameCode)} はショーケース取得に未対応のため、スコアを表示できません。UIDの登録・確認は /game list を使ってください。`,
    'neutral',
  );
}

// ---------------------------------------------------------------------------
// スコア計算方法の語彙 (#1366 S2/S3)。#3508 で切替 UI
// (StringSelectMenu) は廃止し、計算方法は計算基準に一本化した。
// この語彙は、ビルドスコアを持たないキャラの従来テキスト表示と、
// 旧メッセージの formula 付き custom id の解釈のために残す
// (API の formula パラメータ自体も互換のため存続する)。
// ランキングの formula (cv/rolls) とは別物で、こちらにはロール最適化
// (role) がある。
// ---------------------------------------------------------------------------

export const SCORE_FORMULA_OPTIONS: readonly {
  value: GameScoreFormula;
  label: string;
  description: string;
}[] = [
  { value: 'cv', label: '会心値 (CV)', description: '会心率×2＋会心ダメージの合計' },
  { value: 'rolls', label: '有効ロール数', description: '有効サブステに乗ったロール数の合計' },
  {
    value: 'role',
    label: 'ロール最適化',
    description: 'キャラの役割に合った有効サブステで計算',
  },
];

export const SCORE_DEFAULT_FORMULA: GameScoreFormula = 'cv';

export function scoreFormulaLabel(formula: GameScoreFormula): string {
  return SCORE_FORMULA_OPTIONS.find((option) => option.value === formula)?.label ?? formula;
}

export function isScoreFormula(value: string): value is GameScoreFormula {
  return SCORE_FORMULA_OPTIONS.some((option) => option.value === value);
}

/**
 * card アクションの入力。formula は常時明示する (API の既定は cv だが、
 * 表示中の計算方法と要求がずれないよう状態をそのまま送る)。
 * #3508 以降、状態がある場合は目標モード (と対象ビルド) を常時
 * 送る: API は buildFormula の存在でビルドスコア描画に切り替わる
 * ため、見出しが従来表示だった頃の「build のときだけ送る」ゲート
 * は、カードだけ CV のままになる食い違いの原因だった。見出しは
 * ビルドスコアに一本化されたので、ゲートは廃止した。
 */
export function scoreCardRequestInput(
  gameCode: string,
  characterId: string,
  formula: GameScoreFormula,
  state?: ScoreViewState,
  targetBuildId?: string | null,
): GameAccountsRequestInput {
  const input: GameAccountsRequestInput = { action: 'card', gameCode, characterId, formula };
  if (state) {
    // The build-score selection rides along so the card's
    // buildScore block matches the embed's (#3385 S6).
    input.buildFormula = state.buildFormula;
    input.buildScoreMode = state.mode;
    if (targetBuildId) input.buildScoreBuild = targetBuildId;
  }
  return input;
}

// ---------------------------------------------------------------------------
// ビルドスコア表示 (#3385 S6)。API の buildScore (計算基準の選択・
// 理由・暫定表示・合計・部位別寄与) と、公開設定がある場合だけ
// 返る目標プロファイルを表示する。係数・計算ロジックは Bot に
// 複製しない: ここにあるのは API 応答の整形だけであり、目標値は
// S3 の公開設定から API 経由で届いたもの以外は一切扱わない。
// ---------------------------------------------------------------------------

/**
 * スコア表示の状態。customId 内の短いトークンで保持し、個人設定
 * へは保存しない (従来の formula と同じ扱い)。
 */
export interface ScoreViewState {
  /** 計算基準: "auto" またはカタログの方式 ID。 */
  buildFormula: string;
  view: 'card' | 'detail';
  mode: 'normal' | 'hard';
  /** 目標ビルドの index (モード内、1 始まり)。0 は自動選択。 */
  buildIndex: number;
  /**
   * 見出し種別。#3508 でビルドスコアに一本化され、常に 'build'。
   * 型とトークンの桁は旧メッセージ互換のために残す ('legacy' は
   * 過去のトークン・状態にだけ現れ、表示は build に倒れる)。
   */
  headline: 'legacy' | 'build';
}

/** 状態が既定値かどうか。既定では customId は従来形式のままにする。 */
export function isScoreViewDefaultState(state: ScoreViewState): boolean {
  return (
    state.buildFormula === 'auto' &&
    state.view === 'card' &&
    state.mode === 'normal' &&
    state.buildIndex === 0 &&
    state.headline === 'build'
  );
}

// #3508: the headline is always the build score (the legacy
// headline toggle was abolished), so the default state carries
// headline 'build'. Tokens written before #3508 may still carry
// 'l'; parsing normalises them to 'build' (see
// parseScoreViewStateToken), and the token writer always emits
// 'b', so old messages converge to the unified view on the
// first interaction.
export const SCORE_VIEW_DEFAULT_STATE: ScoreViewState = {
  buildFormula: 'auto',
  view: 'card',
  mode: 'normal',
  buildIndex: 0,
  headline: 'build',
};

/**
 * 状態トークン `x<bf><v><m><b><k>` (6 文字)。bf は方式の
 * カタログ index + 1 を base36 で表したもの (0 = auto)、
 * v は c/d、m は n/h、b はビルド index (base36、0 = 自動)、
 * k は l/b (見出し種別)。方式 ID そのものは長いため index 化
 * し、カタログ順は API のコード固定順で安定している。
 */
export function scoreViewStateToken(
  state: ScoreViewState,
  catalogue: readonly BuildScoreFormulaCatalogueEntry[],
): string {
  const index =
    state.buildFormula === 'auto'
      ? 0
      : catalogue.findIndex((entry) => entry.id === state.buildFormula) + 1;
  return [
    'x',
    index.toString(36),
    state.view === 'detail' ? 'd' : 'c',
    state.mode === 'hard' ? 'h' : 'n',
    state.buildIndex.toString(36),
    // #3508: the headline is unified to the build score; the
    // token always writes 'b'.
    'b',
  ].join('');
}

export function parseScoreViewStateToken(
  token: string,
  catalogue: readonly BuildScoreFormulaCatalogueEntry[],
): ScoreViewState | null {
  if (!/^x[0-9a-z][cd][nh][0-9a-z][lb]$/.test(token)) return null;
  const index = parseInt(token[1] as string, 36);
  const buildFormula = index === 0 ? 'auto' : catalogue[index - 1]?.id;
  if (!buildFormula) return null;
  return {
    buildFormula,
    view: token[2] === 'd' ? 'detail' : 'card',
    mode: token[3] === 'h' ? 'hard' : 'normal',
    buildIndex: parseInt(token[4] as string, 36),
    // #3508: a pre-unification 'l' token still parses, but the
    // headline is always the build score now.
    headline: 'build',
  };
}

type ScoreResultData = Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'score' }>;

/**
 * 計算基準の選択状態を Member と同じ1文字列で表す (#1305
 * S8-HERTA、監査 R-11): 「自動（方式名）」「手動（方式名）」。
 * 暫定 (ゲーム既定フォールバック) のときは方式名ではなく
 * 「ゲーム既定・暫定」と明示する。決定理由はこの文字列には
 * 含めず、呼び出し側が別行で出す。方式名は API 応答
 * (buildScore.formula / カタログ) からのみ取り、Bot 側に
 * 方式名・係数を複製しない。
 */
export function buildScoreSelectionLabel(
  buildScore: NonNullable<ShowcaseCharacterScore['buildScore']>,
  catalogue?: readonly BuildScoreFormulaCatalogueEntry[],
): string {
  if (buildScore.kind === 'contribution_only') return '装備寄与（スコア式なし）';
  const label =
    buildScore.formula?.labelJa ??
    catalogue?.find((entry) => entry.id === buildScore.selection.formulaId)?.labelJa ??
    buildScore.selection.formulaId ??
    '方式不明';
  if (buildScore.selection.state === 'manual') return `手動（${label}）`;
  if (buildScore.selection.provisional) return '自動（ゲーム既定・暫定）';
  return `自動（${label}）`;
}

/**
 * D-11 (Kanata 決定 2026-12-27) の「軸」キー: 方式 ID の
 * ゲーム・系統プレフィックスを除いた残りから、チャージ複合
 * バリアント (_er) を基本軸へ寄せたもの。例: genshin.jabrek.def_pct
 * / genshin.relicer.def / genshin.relicer.def_er は全て軸 def、
 * genshin.relicer.def_only / def_only_er は軸 def_only。
 * ID の構造だけから導くもので、係数・方式名は扱わない。
 */
function buildScoreFormulaAxisKey(formulaId: string): string {
  const rest = formulaId.split('.').slice(2).join('.');
  return rest.replace(/_er$/, '').replace(/_pct$/, '');
}

/**
 * 計算基準セレクトの選択肢: 自動選択 + API カタログ (最大25件)。
 * 既定 (axisOnly なし) はカタログ全件。axisOnly のときは D-11 に
 * 従い軸ごとに1件だけを残し、同じ軸では固定値込み (relicer 系)
 * を標準として優先する。簡易系など標準でない方式は詳細表示側
 * (全件) のセレクトから切り替えられる。
 */
export function buildScoreFormulaOptions(
  result: ScoreResultData,
  options?: { axisOnly?: boolean },
): { value: string; label: string; description: string }[] {
  const catalogue = result.buildScoreFormulas ?? [];
  let entries = catalogue;
  if (options?.axisOnly) {
    const byAxis = new Map<string, BuildScoreFormulaCatalogueEntry>();
    for (const entry of catalogue) {
      const axis = buildScoreFormulaAxisKey(entry.id);
      const current = byAxis.get(axis);
      if (!current || (current.family !== 'relicer' && entry.family === 'relicer')) {
        byAxis.set(axis, entry);
      }
    }
    entries = catalogue.filter((entry) => byAxis.get(buildScoreFormulaAxisKey(entry.id)) === entry);
  }
  return [
    {
      value: 'auto',
      label: '自動選択',
      description: 'キャラ・役割・運営設定から自動で選ぶ',
    },
    ...entries.map((entry) => ({
      value: entry.id,
      label: entry.labelJa,
      description: `計算基準 v${entry.version}`,
    })),
  ].slice(0, 25);
}

/**
 * /game score の formula autocomplete 候補 (#1305 S8-HERTA)。
 * ゲームのカタログ (API 応答由来) を日本語名・方式 ID の部分一致
 * (大小文字を区別しない) で絞り、自動選択を先頭に置いて最大25件。
 * ゲーム未指定・未対応のときは方式を提示せず、ゲーム選択を促す
 * 案内候補 (値は auto で、選んでも自動選択として安全) だけを返す。
 * カタログが空 (API 未取得) のときも同様に案内だけを返す。
 */
export function buildScoreFormulaAutocompleteChoices(
  catalogue: readonly BuildScoreFormulaCatalogueEntry[] | null,
  focused: string,
): { name: string; value: string }[] {
  if (!catalogue || catalogue.length === 0) {
    return [{ name: 'ゲームを選ぶと計算基準の候補が表示されます', value: 'auto' }];
  }
  const query = focused.trim().toLowerCase();
  const matches = catalogue.filter(
    (entry) =>
      query.length === 0 ||
      entry.labelJa.toLowerCase().includes(query) ||
      entry.id.toLowerCase().includes(query),
  );
  return [
    { name: '自動選択', value: 'auto' },
    ...matches.map((entry) => ({ name: entry.labelJa, value: entry.id })),
  ].slice(0, 25);
}

export function isBuildScoreFormulaValue(result: ScoreResultData, value: string): boolean {
  return value === 'auto' || (result.buildScoreFormulas ?? []).some((entry) => entry.id === value);
}

const BUILD_SCORE_REASON_LABELS: Record<string, string> = {
  manual: '手動選択',
  admin_character: '運営設定（キャラ別）',
  character_definition: 'キャラ定義',
  role_profile: 'ロール・プロファイル',
  game_default: 'ゲーム既定',
};

export function buildScoreReasonLabel(reason: string): string {
  return BUILD_SCORE_REASON_LABELS[reason] ?? reason;
}

const TARGET_STAT_LABELS: Record<string, string> = {
  maxHp: 'HP',
  atk: '攻撃力',
  def: '防御力',
  speed: '速度',
  spd: '速度',
  critRate: '会心率',
  critDmg: '会心ダメージ',
  energyRecharge: 'チャージ効率',
  elementalMastery: '元素熟知',
  breakEffect: '撃破特効',
  effectHitRate: '効果命中',
  effectRes: '効果抵抗',
  healingBonus: '治癒効果',
  hpPercent: 'HP%',
  atkPercent: '攻撃力%',
  defPercent: '防御力%',
  hp: 'HP',
  elementalDmg: '属性ダメージ',
  pen: '貫通値',
  penRatio: '貫通率',
  anomalyProficiency: '異常マスタリー',
};

export function targetStatLabel(statId: string): string {
  return TARGET_STAT_LABELS[statId] ?? statId;
}

function formatTargetValue(value: number | null, unit: string): string {
  if (value === null) return '—';
  if (unit === 'percent') return `${Number.isInteger(value) ? value : value.toFixed(1)}pt`;
  return Math.round(value).toLocaleString('ja-JP');
}

const TARGET_STATUS_LABELS: Record<string, string> = {
  achieved: '達成',
  short: '不足',
  excess: '超過',
  out_of_range: '範囲外',
  unavailable: '判定不可',
};

/** そのモードの目標プロファイル (API の返却順)。 */
export function scoreTargetProfiles(
  character: ShowcaseCharacterScore,
  mode: 'normal' | 'hard',
): BuildScoreTargetProfile[] {
  return (character.targetProfiles ?? []).filter((profile) => profile.mode === mode);
}

function autoTargetProfile(candidates: BuildScoreTargetProfile[]): BuildScoreTargetProfile | null {
  if (candidates.length === 0) return null;
  const weaponRank = (profile: BuildScoreTargetProfile): number =>
    profile.weaponMatch === 'matched' ? 0 : profile.weaponMatch === 'unknown' ? 1 : 2;
  return (
    [...candidates].sort(
      (a, b) =>
        Number(b.isDefaultBuild) - Number(a.isDefaultBuild) ||
        weaponRank(a) - weaponRank(b) ||
        a.buildId.localeCompare(b.buildId),
    )[0] ?? null
  );
}

/** 状態が指す目標プロファイル。index 0 は自動選択 (S5 と同じ決定順)。 */
export function selectedTargetProfile(
  character: ShowcaseCharacterScore,
  state: ScoreViewState,
): BuildScoreTargetProfile | null {
  const candidates = scoreTargetProfiles(character, state.mode);
  if (candidates.length === 0) return null;
  if (state.buildIndex > 0)
    return candidates[state.buildIndex - 1] ?? autoTargetProfile(candidates);
  return autoTargetProfile(candidates);
}

export function scoreTargetBuildId(
  character: ShowcaseCharacterScore,
  state: ScoreViewState,
): string | null {
  return selectedTargetProfile(character, state)?.buildId ?? null;
}

/**
 * プロファイルセレクトの値 (#1302、S7 拡張3)。同一 build・mode でも
 * 武器条件が違えば別プロファイルなので、値に武器条件を含めて一意に
 * する: `mode:buildId:kind`、kind='weapon' のときは
 * `mode:buildId:weapon:<weaponId>` (weaponId は URI エンコード)。
 * 状態トークンの buildIndex もこの候補順 (モード内の API 返却順) の
 * index であり、武器バリアントは別エントリとして一意に指せる。
 */
export function scoreProfileValue(profile: BuildScoreTargetProfile): string {
  return profile.weaponConditionKind === 'weapon'
    ? `${profile.mode}:${profile.buildId}:weapon:${encodeURIComponent(profile.weaponId)}`
    : `${profile.mode}:${profile.buildId}:${profile.weaponConditionKind}`;
}

/** セレクト値の分解結果。weaponConditionKind が null のものは旧形式。 */
export interface ScoreProfileValueParts {
  mode: 'normal' | 'hard';
  buildId: string;
  weaponConditionKind: string | null;
  weaponId: string | null;
}

/**
 * セレクト値を分解する。S7 拡張3 以前に投稿されたメッセージの
 * 旧形式 `mode:buildId` も受け付け、武器条件なし (null) として返す
 * (呼び出し側は武器条件を問わず buildId の先頭一致で解決する
 * fail-soft)。解釈できない値は null。
 */
export function parseScoreProfileValue(value: string): ScoreProfileValueParts | null {
  const parts = value.split(':');
  const [mode, buildId, kind, rawWeaponId] = parts;
  if (mode !== 'normal' && mode !== 'hard') return null;
  if (!buildId) return null;
  if (parts.length === 2) return { mode, buildId, weaponConditionKind: null, weaponId: null };
  if (parts.length === 3) {
    if (!kind) return null;
    return { mode, buildId, weaponConditionKind: kind, weaponId: null };
  }
  if (parts.length === 4 && kind === 'weapon' && rawWeaponId) {
    try {
      return {
        mode,
        buildId,
        weaponConditionKind: kind,
        weaponId: decodeURIComponent(rawWeaponId),
      };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * セレクト値が指すプロファイルを、モード内候補の index で解決する
 * (#1302)。新形式は武器条件まで一致するものを探し、旧形式は
 * buildId の先頭一致 (従来どおり) で解決する。見つからなければ
 * null で、例外にはしない。
 */
export function resolveScoreProfileValue(
  character: ShowcaseCharacterScore,
  value: string,
): { mode: 'normal' | 'hard'; index: number } | null {
  const parsed = parseScoreProfileValue(value);
  if (!parsed) return null;
  const candidates = scoreTargetProfiles(character, parsed.mode);
  const index = candidates.findIndex((profile) => {
    if (profile.buildId !== parsed.buildId) return false;
    if (parsed.weaponConditionKind === null) return true;
    if (profile.weaponConditionKind !== parsed.weaponConditionKind) return false;
    return parsed.weaponConditionKind !== 'weapon' || profile.weaponId === (parsed.weaponId ?? '');
  });
  return index < 0 ? null : { mode: parsed.mode, index };
}

/**
 * 巡回ボタンが次に指すべき buildIndex (1 始まり)。現在選択中の
 * プロファイルを武器条件込みの同一性で特定し、モード内の全候補を
 * 一巡する (#1302)。候補が2件未満なら null。
 */
export function nextScoreProfileBuildIndex(
  character: ShowcaseCharacterScore,
  state: ScoreViewState,
): number | null {
  const candidates = scoreTargetProfiles(character, state.mode);
  if (candidates.length < 2) return null;
  const selected = selectedTargetProfile(character, state);
  const currentIndex = selected
    ? candidates.findIndex((profile) => scoreProfileValue(profile) === scoreProfileValue(selected))
    : -1;
  return ((currentIndex + 1) % candidates.length) + 1;
}

function scoreProfileWeaponLabel(profile: BuildScoreTargetProfile): string {
  return profile.weaponConditionKind === 'any'
    ? '武器条件なし'
    : profile.weaponConditionKind === 'signature'
      ? 'モチーフ武器前提'
      : '指定武器前提';
}

/** プロファイルセレクト (詳細表示) の選択肢: モード×ビルド×武器条件の組合せ。 */
export function scoreProfileOptions(
  character: ShowcaseCharacterScore,
): { value: string; label: string; description: string }[] {
  const profiles = character.targetProfiles ?? [];
  // 同一 mode・buildId の候補が複数あるときだけ、ラベルにも武器条件を
  // 付けて見分けられるようにする。バリアントが無いプロファイルの
  // ラベルは従来どおり。
  const groupCounts = new Map<string, number>();
  for (const profile of profiles) {
    const key = `${profile.mode}:${profile.buildId}`;
    groupCounts.set(key, (groupCounts.get(key) ?? 0) + 1);
  }
  return profiles
    .map((profile) => {
      const duplicated = (groupCounts.get(`${profile.mode}:${profile.buildId}`) ?? 0) > 1;
      return {
        value: scoreProfileValue(profile),
        label:
          `${profile.mode === 'hard' ? 'ガチ' : '通常'}・${profile.buildName || profile.buildId}` +
          (duplicated ? `・${scoreProfileWeaponLabel(profile)}` : ''),
        description:
          profile.weaponConditionKind === 'any'
            ? '武器条件なし'
            : profile.weaponConditionKind === 'signature'
              ? 'モチーフ武器条件'
              : '指定武器条件',
      };
    })
    .slice(0, 25);
}

/** ビルドスコアの Embed フィールド (API 応答の整形のみ)。 */
export function buildBuildScoreField(
  gameCode: string,
  character: ShowcaseCharacterScore,
): GameEmbedField | null {
  const buildScore = character.buildScore;
  if (!buildScore) return null;
  if (buildScore.kind === 'contribution_only') {
    return {
      name: truncate('装備寄与（スコア換算なし）', MAX_EMBED_FIELD_NAME_CHARS),
      value: truncate(
        `計算基準はゲーム既定 ・ 設定版 ${buildScore.settingsVersion}\n装備の寄与はカード画像で表示します`,
        MAX_EMBED_FIELD_VALUE_CHARS,
      ),
    };
  }
  const label = buildScore.formula?.labelJa ?? '計算基準';
  const lines = [
    // #1305 S8-HERTA: 選択状態は Member と同じ1文字列形式にし、
    // 決定理由は別項目として分ける (監査 R-11)。
    `計算基準：${buildScoreSelectionLabel(buildScore)}`,
    `決定理由：${buildScoreReasonLabel(buildScore.selection.reason)} ・ 設定版 ${buildScore.settingsVersion}`,
  ];
  if (buildScore.perPiece && buildScore.perPiece.length > 0) {
    lines.push(
      buildScore.perPiece
        .map((piece, index) => `${scorePieceLabel(gameCode, index)} ${piece.score.toFixed(1)}`)
        .join(' ・ '),
    );
  } else {
    lines.push('部位別の内訳はありません');
  }
  return {
    name: truncate(
      `ビルドスコア ${buildScore.total === null ? '—' : buildScore.total.toFixed(1)}（${label}）${buildScore.selection.provisional ? '・暫定' : ''}`,
      MAX_EMBED_FIELD_NAME_CHARS,
    ),
    value: truncate(lines.join('\n'), MAX_EMBED_FIELD_VALUE_CHARS),
  };
}

/**
 * 目標プロファイルの表示行を、目標ステータス／条件／出典の
 * 3グループに分けて返す (#1305 S8-HERTA)。詳細のページ分割は
 * このグループ単位でセクションを作る。通常の目標フィールドは
 * 全グループを連結したもので、従来表示と同一に保つ。
 */
export function targetProfileLineGroups(profile: BuildScoreTargetProfile): {
  targets: string[];
  conditions: string[];
  source: string[];
} {
  const targets = profile.targets.map((row) => {
    const status = TARGET_STATUS_LABELS[row.comparison.status] ?? row.comparison.status;
    const diff =
      row.comparison.status === 'achieved' || row.comparison.diff === null
        ? ''
        : `（あと ${formatTargetValue(row.comparison.diff, row.unit)}）`;
    return `${targetStatLabel(row.statId)} ${formatTargetValue(row.currentValue, row.unit)} / 目標 ${formatTargetValue(row.value, row.unit)} ・ ${status}${diff}`;
  });
  const conditions: string[] = [];
  const source: string[] = [];
  const lines = conditions;
  // 武器条件の注記 (#1305 S8-HERTA): API の weaponNotice が正本
  // (ivrm-web #3491)。異なる武器を明示選択した場合は API 文言に
  // 従い「比較用」と出る。weaponNotice が無い (旧 API) ときだけ
  // 従来の weaponMatch ベースの警告に倒す。
  if (profile.weaponNotice) {
    lines.push(profile.weaponNotice);
  } else {
    if (profile.weaponMatch === 'unmatched') lines.push('武器条件に一致していません');
    if (profile.weaponMatch === 'unknown') lines.push('武器条件は判定できません');
  }
  // 前提注記 (#1302、S7 拡張3)。Member の notes と同じ並び・文言で、
  // 戦闘中バフ込み等の数値の前提が Discord でも読めるようにする。
  if (profile.levelRequirement) lines.push(profile.levelRequirement);
  if (profile.conditionNote) lines.push(profile.conditionNote);
  // 出典 (#1305 S8-HERTA、監査 R-16): 運営独自目安は Member と
  // 同じ「ivRooom 運営目安」と明示する。出典名がある場合は
  // 名前を優先し、区分は ivrm_estimate のときだけ併記する。
  if (profile.source.kind === 'ivrm_estimate') {
    source.push(
      profile.source.name
        ? `出典：ivRooom 運営目安（${profile.source.name}）${profile.source.checkedOn ? ` ・ ${profile.source.checkedOn}確認` : ''}`
        : `出典：ivRooom 運営目安${profile.source.checkedOn ? `（${profile.source.checkedOn}確認）` : ''}`,
    );
  } else if (profile.source.name) {
    source.push(
      `出典：${profile.source.name}${profile.source.checkedOn ? `（${profile.source.checkedOn}確認）` : ''}`,
    );
  }
  return { targets, conditions, source };
}

/** 選択中プロファイルの目標フィールド。プロファイルが無ければ出さない。 */
export function buildTargetProfileField(
  character: ShowcaseCharacterScore,
  state: ScoreViewState,
): GameEmbedField | null {
  const profile = selectedTargetProfile(character, state);
  if (!profile) return null;
  const achieved = profile.targets.filter((row) => row.comparison.status === 'achieved').length;
  const groups = targetProfileLineGroups(profile);
  const lines = [...groups.targets, ...groups.conditions, ...groups.source];
  return {
    name: truncate(
      `目標（${profile.mode === 'hard' ? 'ガチ' : '通常'}${profile.buildName ? `・${profile.buildName}` : ''}）達成 ${achieved}/${profile.targets.length}`,
      MAX_EMBED_FIELD_NAME_CHARS,
    ),
    value: truncate(lines.join('\n'), MAX_EMBED_FIELD_VALUE_CHARS),
  };
}

/** 1キャラ分のビルドスコア系フィールド (ビルドスコア + 目標)。 */
export function buildScoreCharacterFields(
  gameCode: string,
  character: ShowcaseCharacterScore,
  state: ScoreViewState,
): GameEmbedField[] {
  const fields: GameEmbedField[] = [];
  const buildScore = buildBuildScoreField(gameCode, character);
  if (buildScore) fields.push(buildScore);
  const target = buildTargetProfileField(character, state);
  if (target) fields.push(target);
  return fields;
}

/**
 * 詳細表示の Embed (#3385 S6): 切替対象の全キャラについて、
 * 従来スコア + ビルドスコア + 目標を並べる。Embed の文字数
 * 予算に収まらない分は「ほか N 件」で落とす (一覧 Embed と同じ)。
 */
export function buildScoreDetailEmbed(result: ScoreResultData, state: ScoreViewState): GameEmbed {
  const name = gameName(result.gameCode);
  const title = truncate(`🎮 ${name}の${scoreLabel(result.gameCode)}`, MAX_EMBED_TITLE_CHARS);
  if (!result.hasSnapshot || result.characters.length === 0) return buildScoreEmbed(result);
  const footerText = truncate(
    `UID ${result.uid} ・ 取得：${formatJstDateTime(result.fetchedAt)} ・ 表示：詳細`,
    MAX_EMBED_FOOTER_CHARS,
  );
  const fields: GameEmbedField[] = [];
  let usedChars = title.length + footerText.length;
  let omitted = 0;
  const switcher = scoreSwitcherCharacters(result);
  for (let index = 0; index < switcher.length; index += 1) {
    const character = switcher[index]!;
    const characterFields = [
      buildCharacterScoreField(result.gameCode, character),
      ...buildScoreCharacterFields(result.gameCode, character, state),
    ];
    const cost = characterFields.reduce(
      (sum, field) => sum + field.name.length + field.value.length,
      0,
    );
    const remainingAfter = switcher.length - index - 1;
    const fillsLastSlot =
      fields.length + characterFields.length >= MAX_EMBED_FIELDS && remainingAfter > 0;
    if (fillsLastSlot || usedChars + cost > MAX_EMBED_TOTAL_CHARS) {
      omitted = switcher.length - index;
      break;
    }
    fields.push(...characterFields);
    usedChars += cost;
  }
  if (omitted > 0) {
    const omissionField: GameEmbedField = {
      name: `…ほか ${omitted} 件のキャラクター`,
      value: '表示しきれない分はWebのマイページで確認してください。',
    };
    if (
      fields.length < MAX_EMBED_FIELDS &&
      usedChars + omissionField.name.length + omissionField.value.length <= MAX_EMBED_TOTAL_CHARS
    ) {
      fields.push(omissionField);
    }
  }
  return { title, color: EMBED_COLOR_PRIMARY, fields, footer: { text: footerText } };
}

// ---------------------------------------------------------------------------
// 詳細のページ分割 (#1305 S8-HERTA、監査 R-12)。詳細表示が Embed の
// 予算 (25 フィールド / 全体 6000 字) に収まらないとき、無言で
// 切り詰めず、キャラ × セクション (従来スコア／部位別寄与／
// 方式の説明／目標ステータス／条件／出典) 単位でページに分ける。
// ページ番号は状態トークンには含めない (トークン形式は不変で、
// 旧 customId もそのまま解釈できる)。ページャーの customId が
// 対象ページを直接指し、ページ変更でもトークン内の状態
// (キャラ・方式・モード・ビルド・武器条件) はそのまま運ばれる。
// ---------------------------------------------------------------------------

export interface ScoreDetailPage {
  characterId: string;
  sectionKey: 'legacy' | 'contributions' | 'formula' | 'targets' | 'conditions' | 'source';
  title: string;
  lines: string[];
}

/** 1ページに載せる行テキストの上限 (フィールド値 1024 字に余裕を持たせる)。 */
const SCORE_DETAIL_PAGE_MAX_CHARS = 900;

function chunkDetailLines(lines: string[]): string[][] {
  const chunks: string[][] = [];
  let current: string[] = [];
  let used = 0;
  for (const line of lines) {
    const cost = line.length + 1;
    if (current.length > 0 && used + cost > SCORE_DETAIL_PAGE_MAX_CHARS) {
      chunks.push(current);
      current = [];
      used = 0;
    }
    current.push(line);
    used += cost;
  }
  if (current.length > 0) chunks.push(current);
  return chunks.length > 0 ? chunks : [[]];
}

/** 1キャラ分の詳細セクション (空のセクションは作らない)。 */
export function buildScoreDetailSections(
  gameCode: string,
  character: ShowcaseCharacterScore,
  state: ScoreViewState,
): Omit<ScoreDetailPage, 'characterId'>[] {
  const sections: Omit<ScoreDetailPage, 'characterId'>[] = [];
  const legacy = buildCharacterScoreField(gameCode, character);
  sections.push({
    sectionKey: 'legacy',
    title: legacy.name,
    lines: legacy.value.split('\n'),
  });
  const buildScore = character.buildScore ?? null;
  if (buildScore && buildScore.kind !== 'contribution_only' && buildScore.perPiece) {
    sections.push({
      sectionKey: 'contributions',
      title: `部位別寄与（${buildScore.formula?.labelJa ?? '計算基準'}）`,
      lines: [
        ...buildScore.perPiece.map(
          (piece, index) => `${scorePieceLabel(gameCode, index)} ${piece.score.toFixed(1)}`,
        ),
        `総合 ${buildScore.total === null ? '—' : buildScore.total.toFixed(1)}`,
      ],
    });
  }
  if (buildScore && buildScore.formula) {
    const lines = [
      `計算基準：${buildScoreSelectionLabel(buildScore)}`,
      `決定理由：${buildScoreReasonLabel(buildScore.selection.reason)} ・ 設定版 ${buildScore.settingsVersion}`,
      buildScore.formula.descriptionJa,
      `方式 v${buildScore.formula.version} ・ 出典：${buildScore.formula.sourceUrl}`,
    ];
    if (buildScore.selection.provisional) lines.push('計算基準は暫定表示です');
    sections.push({ sectionKey: 'formula', title: '方式の説明', lines });
  } else if (buildScore?.kind === 'contribution_only') {
    sections.push({
      sectionKey: 'formula',
      title: '方式の説明',
      lines: [
        '装備寄与（スコア換算なし）',
        `計算基準はゲーム既定 ・ 設定版 ${buildScore.settingsVersion}`,
        '装備の寄与はカード画像で表示します',
      ],
    });
  }
  const profile = selectedTargetProfile(character, state);
  if (profile) {
    const groups = targetProfileLineGroups(profile);
    const achieved = profile.targets.filter((row) => row.comparison.status === 'achieved').length;
    if (groups.targets.length > 0)
      sections.push({
        sectionKey: 'targets',
        title: `目標ステータス（${profile.mode === 'hard' ? 'ガチ' : '通常'}${profile.buildName ? `・${profile.buildName}` : ''}）達成 ${achieved}/${profile.targets.length}`,
        lines: groups.targets,
      });
    if (groups.conditions.length > 0)
      sections.push({ sectionKey: 'conditions', title: '条件', lines: groups.conditions });
    if (groups.source.length > 0)
      sections.push({ sectionKey: 'source', title: '出典', lines: groups.source });
  }
  return sections;
}

/** 詳細全体のページ一覧 (キャラ順 × セクション順、長いセクションは行で分割)。 */
export function buildScoreDetailPages(
  result: ScoreResultData,
  state: ScoreViewState,
): ScoreDetailPage[] {
  const pages: ScoreDetailPage[] = [];
  for (const character of scoreSwitcherCharacters(result)) {
    for (const section of buildScoreDetailSections(result.gameCode, character, state)) {
      for (const lines of chunkDetailLines(section.lines)) {
        pages.push({ characterId: character.id, ...section, lines });
      }
    }
  }
  return pages;
}

/**
 * 詳細をページ分割する必要があるか。従来の一括 Embed が
 * フィールド数・総文字数の予算を超える場合に真を返す
 * (一括表示でキャラが落とされたり値が切り詰められたりする
 * ケースと対応する)。
 */
export function scoreDetailNeedsPaging(result: ScoreResultData, state: ScoreViewState): boolean {
  // Measure the UNtruncated section text: a single section that
  // exceeds one field, more sections than the field cap, or a
  // total beyond the embed budget all mean the combined detail
  // embed would drop or truncate content.
  let fieldCount = 0;
  let totalChars = 0;
  for (const character of scoreSwitcherCharacters(result)) {
    for (const section of buildScoreDetailSections(result.gameCode, character, state)) {
      const joined = section.lines.join('\n').length;
      if (joined > MAX_EMBED_FIELD_VALUE_CHARS) return true;
      fieldCount += 1;
      totalChars += section.title.length + joined;
    }
  }
  return fieldCount > MAX_EMBED_FIELDS || totalChars > MAX_EMBED_TOTAL_CHARS;
}

export interface ScoreDetailPageView {
  embed: GameEmbed;
  pageIndex: number;
  pageCount: number;
  characterId: string;
}

/** 指定ページの詳細 Embed。ページ番号は範囲内に丸める (fail-soft)。 */
export function buildScoreDetailPageEmbed(
  result: ScoreResultData,
  state: ScoreViewState,
  pageIndex: number,
): ScoreDetailPageView | null {
  const pages = buildScoreDetailPages(result, state);
  if (pages.length === 0) return null;
  const clamped = Math.min(
    Math.max(Number.isInteger(pageIndex) ? pageIndex : 0, 0),
    pages.length - 1,
  );
  const page = pages[clamped]!;
  const character = result.characters.find((entry) => entry.id === page.characterId);
  const label = character?.name ?? `キャラクターID ${page.characterId}`;
  const name = gameName(result.gameCode);
  return {
    embed: {
      title: truncate(`🎮 ${name}の${scoreLabel(result.gameCode)}`, MAX_EMBED_TITLE_CHARS),
      color: EMBED_COLOR_PRIMARY,
      fields: [
        {
          name: truncate(`${label} ・ ${page.title}`, MAX_EMBED_FIELD_NAME_CHARS),
          value: truncate(
            page.lines.length > 0 ? page.lines.join('\n') : '表示できる内容がありません',
            MAX_EMBED_FIELD_VALUE_CHARS,
          ),
        },
      ],
      footer: {
        text: truncate(
          `UID ${result.uid} ・ 取得：${formatJstDateTime(result.fetchedAt)} ・ 表示：詳細 ・ ページ ${clamped + 1} / ${pages.length}`,
          MAX_EMBED_FOOTER_CHARS,
        ),
      },
    },
    pageIndex: clamped,
    pageCount: pages.length,
    characterId: page.characterId,
  };
}
// スナップショットは API 側で表示向けに正規化済みなので、ここでは
// Discord の制限 (25 フィールド / 値 1024 字 / 全体 6000 字) に収める
// 整形だけを行う。
// ---------------------------------------------------------------------------

type ProgressResult = Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'progress' }>;

function formatCount(value: number): string {
  return value.toLocaleString('ja-JP');
}

function statNumber(snapshot: HoyolabProgressSnapshot, key: string): number | null {
  const value = snapshot.stats[key];
  return typeof value === 'number' ? value : null;
}

/** [ラベル, stats キー] の並びで、数値があるものだけ「ラベル 数値」の行にする。 */
function buildStatLines(
  snapshot: HoyolabProgressSnapshot,
  entries: ReadonlyArray<readonly [string, string]>,
): string[] {
  const lines: string[] = [];
  for (const [label, key] of entries) {
    const value = statNumber(snapshot, key);
    if (value !== null) lines.push(`${label} ${formatCount(value)}`);
  }
  return lines;
}

/** 原神の宝箱内訳 (API が返す5段階)。合計は totalChests として別に来る。 */
const GENSHIN_CHEST_LABELS: ReadonlyArray<readonly [string, string]> = [
  ['普通の宝箱', 'commonChests'],
  ['精巧な宝箱', 'exquisiteChests'],
  ['貴重な宝箱', 'preciousChests'],
  ['豪華な宝箱', 'luxuriousChests'],
  ['珍奇な宝箱', 'magicChests'],
];

const ENDGAME_LABELS: Record<string, string> = {
  spiral_abyss: '深境螺旋',
  imaginarium_theater: '幻想シアター',
  stygian_onslaught: '幽境の激戦',
  memory_of_chaos: '混沌の記憶',
  pure_fiction: '虚構叙事',
  apocalyptic_shadow: '末日の幻影',
  shiyu_defense: '式輿防衛戦',
  deadly_assault: '危局強襲戦',
};

function formatEndgameValue(entry: HoyolabEndgameEntry): string {
  const parts: string[] = [];
  if (entry.maxFloor) parts.push(`到達 ${entry.maxFloor}`);
  if (entry.totalStars !== null) parts.push(`★${entry.totalStars}`);
  if (entry.totalScore !== null) parts.push(`スコア ${formatCount(entry.totalScore)}`);
  return parts.length > 0 ? parts.join(' ・ ') : '記録あり';
}

/** 幻想シアターの難易度名 (HoYoLAB の difficulty_id 1-5)。 */
const THEATER_DIFFICULTY_LABELS: Record<number, string> = {
  1: '簡単',
  2: '普通',
  3: 'ハード',
  4: '幻想',
  5: 'アルカナ',
};

function formatGenshinEndgameValue(entry: HoyolabEndgameEntry): string {
  if (entry.kind === 'imaginarium_theater') {
    // 要約スカラは null で、表示源は detail 由来の値 (ZZZ 式輿と同じ事情)。
    const parts: string[] = [];
    if (entry.maxRoundId != null) parts.push(`第${entry.maxRoundId}幕`);
    if (entry.medalNum != null) parts.push(`メダル ${formatCount(entry.medalNum)}`);
    if (entry.difficultyId != null) {
      parts.push(`難易度 ${THEATER_DIFFICULTY_LABELS[entry.difficultyId] ?? entry.difficultyId}`);
    }
    if (entry.heraldry != null) parts.push(`紋章 ${formatCount(entry.heraldry)}`);
    return parts.length > 0 ? parts.join(' ・ ') : '記録あり';
  }
  if (entry.kind === 'stygian_onslaught') {
    const parts: string[] = [];
    if (entry.bestDifficulty != null) parts.push(`難易度 ${entry.bestDifficulty}`);
    if (entry.bestSeconds != null) parts.push(`ベスト ${formatClearSeconds(entry.bestSeconds)}`);
    return parts.length > 0 ? parts.join(' ・ ') : '記録あり';
  }
  return formatEndgameValue(entry);
}

function buildEndgameFields(snapshot: HoyolabProgressSnapshot): GameEmbedField[] {
  const recorded = snapshot.endgame.filter((entry) => entry.hasData);
  if (recorded.length === 0) {
    return snapshot.endgame.length > 0
      ? [{ name: '高難易度コンテンツ', value: '今期の記録はまだありません' }]
      : [];
  }
  // 原神はモードごとに専用フィールド、スタレは3モードを1つにまとめる。
  if (snapshot.gameCode === 'genshin') {
    return recorded.map((entry) => ({
      name: ENDGAME_LABELS[entry.kind] ?? entry.kind,
      value: formatGenshinEndgameValue(entry),
    }));
  }
  return [
    {
      name: '高難易度コンテンツ',
      value: recorded
        .map((entry) => `${ENDGAME_LABELS[entry.kind] ?? entry.kind}：${formatEndgameValue(entry)}`)
        .join('\n'),
    },
  ];
}

/** フィールド値の上限 (1024 字) に余裕を持って収まる行数ずつに切る。 */
const EXPLORATION_LINES_PER_FIELD = 12;

function buildExplorationFields(snapshot: HoyolabProgressSnapshot): GameEmbedField[] {
  if (snapshot.explorations.length === 0) return [];
  const lines = snapshot.explorations.map((area) => {
    const name = area.name ?? '名称不明のエリア';
    if (area.percent === null) return `${name} 未計測`;
    return `${name} ${formatPercentBar(area.percent)} ${formatPercent(area.percent)}%`;
  });
  const fields: GameEmbedField[] = [];
  for (let index = 0; index < lines.length; index += EXPLORATION_LINES_PER_FIELD) {
    fields.push({
      name: index === 0 ? 'エリア別探索度' : 'エリア別探索度（続き）',
      value: lines.slice(index, index + EXPLORATION_LINES_PER_FIELD).join('\n'),
    });
  }
  return fields;
}

function buildGenshinProgressFields(snapshot: HoyolabProgressSnapshot): GameEmbedField[] {
  const fields = buildExplorationFields(snapshot);
  const totalChests = statNumber(snapshot, 'totalChests');
  const chestLines = buildStatLines(snapshot, GENSHIN_CHEST_LABELS);
  if (totalChests !== null || chestLines.length > 0) {
    const lines: string[] = [];
    if (totalChests !== null) lines.push(`合計 ${formatCount(totalChests)}`);
    lines.push(...chestLines);
    fields.push({ name: '宝箱', value: lines.join('\n') });
  }
  const recordLines = buildStatLines(snapshot, [
    ['活動日数', 'activeDays'],
    ['アチーブメント', 'achievements'],
    ['獲得キャラ', 'characters'],
    ['ワープポイント', 'waypoints'],
    ['秘境', 'domains'],
  ]);
  if (recordLines.length > 0) fields.push({ name: '記録', value: recordLines.join('\n') });
  fields.push(...buildEndgameFields(snapshot));
  return fields;
}

function buildStarRailProgressFields(snapshot: HoyolabProgressSnapshot): GameEmbedField[] {
  const fields: GameEmbedField[] = [];
  const recordLines = buildStatLines(snapshot, [
    ['宝箱', 'chests'],
    ['活動日数', 'activeDays'],
    ['アチーブメント', 'achievements'],
    ['獲得キャラ', 'characters'],
  ]);
  if (recordLines.length > 0) fields.push({ name: '記録', value: recordLines.join('\n') });
  fields.push(...buildEndgameFields(snapshot));
  return fields;
}

/** 秒を M:SS 表記にする (式輿防衛戦の最速クリア)。 */
function formatClearSeconds(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** 式輿防衛戦の評価カウントを Web 表示と同じ `S×6 ・ A×1` 形式にする。 */
function formatRatings(ratings: Record<string, number>): string {
  return Object.entries(ratings)
    .map(([grade, count]) => `${grade}×${count}`)
    .join(' ・ ');
}

function formatZzzEndgameValue(
  snapshot: HoyolabProgressSnapshot,
  entry: HoyolabEndgameEntry,
): string {
  const parts: string[] = [];
  if (entry.kind === 'shiyu_defense') {
    // 現行の式輿 (hadal_info_v2) は要約スカラが全て null で、表示源は detail 由来の値。
    if (entry.ratings) parts.push(`評価 ${formatRatings(entry.ratings)}`);
    if (entry.fastestClearSeconds != null) {
      parts.push(`最速クリア ${formatClearSeconds(entry.fastestClearSeconds)}`);
    }
    if (entry.maxFloor) parts.push(`到達 ${entry.maxFloor}`);
    const frontiers = statNumber(snapshot, 'shiyuFrontiers');
    if (frontiers !== null) parts.push(`フロンティア ${formatCount(frontiers)}`);
  } else if (entry.kind === 'deadly_assault') {
    if (entry.totalScore !== null) parts.push(`スコア ${formatCount(entry.totalScore)}`);
    if (entry.totalStars !== null) parts.push(`★${entry.totalStars}`);
    if (entry.rankPercent) parts.push(`上位 ${entry.rankPercent}`);
  }
  return parts.length > 0 ? parts.join(' ・ ') : '記録あり';
}

function buildZzzEndgameFields(snapshot: HoyolabProgressSnapshot): GameEmbedField[] {
  const recorded = snapshot.endgame.filter((entry) => entry.hasData);
  if (recorded.length === 0) {
    return snapshot.endgame.length > 0
      ? [{ name: '高難易度コンテンツ', value: '今期の記録はまだありません' }]
      : [];
  }
  return [
    {
      name: '高難易度コンテンツ',
      value: recorded
        .map(
          (entry) =>
            `${ENDGAME_LABELS[entry.kind] ?? entry.kind}：${formatZzzEndgameValue(snapshot, entry)}`,
        )
        .join('\n'),
    },
  ];
}

function buildZzzProgressFields(snapshot: HoyolabProgressSnapshot): GameEmbedField[] {
  const fields: GameEmbedField[] = [];
  const recordLines = buildStatLines(snapshot, [
    ['活動日数', 'activeDays'],
    ['アチーブメント', 'achievements'],
    ['所持エージェント', 'characters'],
    ['所持ボンプー', 'bangboos'],
  ]);
  if (recordLines.length > 0) fields.push({ name: '記録', value: recordLines.join('\n') });
  fields.push(...buildZzzEndgameFields(snapshot));
  return fields;
}

/** スコア表示と同じ予算管理: 25 フィールド / 全体 6000 字に収め、溢れた分は省略フィールドで示す。 */
function capProgressFields(
  title: string,
  footerText: string,
  fields: GameEmbedField[],
): GameEmbedField[] {
  const capped: GameEmbedField[] = [];
  let usedChars = title.length + footerText.length;
  let omitted = 0;
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]!;
    const safeField: GameEmbedField = {
      name: truncate(field.name, MAX_EMBED_FIELD_NAME_CHARS),
      value: truncate(field.value, MAX_EMBED_FIELD_VALUE_CHARS),
    };
    const remainingAfter = fields.length - index - 1;
    // 最後の1枠は「ほか N 件」フィールドのために空けておく。
    const fillsLastSlot = capped.length + 1 >= MAX_EMBED_FIELDS && remainingAfter > 0;
    if (
      fillsLastSlot ||
      usedChars + safeField.name.length + safeField.value.length > MAX_EMBED_TOTAL_CHARS
    ) {
      omitted = fields.length - index;
      break;
    }
    capped.push(safeField);
    usedChars += safeField.name.length + safeField.value.length;
  }
  if (omitted > 0) {
    const omissionField: GameEmbedField = {
      name: `…ほか ${omitted} 件の項目`,
      value: '表示しきれない分はWebのマイページで確認してください。',
    };
    if (
      capped.length < MAX_EMBED_FIELDS &&
      usedChars + omissionField.name.length + omissionField.value.length <= MAX_EMBED_TOTAL_CHARS
    ) {
      capped.push(omissionField);
    }
  }
  return capped;
}

export function buildProgressEmbed(result: ProgressResult): GameEmbed {
  const name = gameName(result.gameCode);
  const title = truncate(`🗺️ ${name}の探索度`, MAX_EMBED_TITLE_CHARS);
  if (!result.hasProgress || !result.progress) {
    if (result.progressStatus === 'not_public') {
      return {
        title,
        description: truncate(
          `${name} の戦績はHoYoLABで非公開になっています。HoYoLABの戦績ページの設定で公開をONにすると探索度が表示されるようになります（反映は定期取得のタイミングです）。`,
          MAX_EMBED_DESCRIPTION_CHARS,
        ),
        color: EMBED_COLOR_WARNING,
      };
    }
    return {
      title,
      description: truncate(
        result.progressStatus
          ? `${name} の探索度はまだ取得できていません（状態：${result.progressStatus}）。戦績は定期的に自動取得されるので、時間をおいてからもう一度確認してください。`
          : `${name} の探索度はまだ取得できていません。戦績は定期的に自動取得されるので、時間をおいてからもう一度確認してください。`,
        MAX_EMBED_DESCRIPTION_CHARS,
      ),
      color: EMBED_COLOR_NEUTRAL,
    };
  }
  const snapshot = result.progress;
  const playerParts: string[] = [];
  if (snapshot.player.nickname) playerParts.push(snapshot.player.nickname);
  if (result.gameCode === 'zzz') {
    // ZZZ はニックネーム・数値レベルが snapshot に無く、レベル相当は
    // 名声の文字列 (例「インターノットレベル 55」) が唯一の情報源。
    const reputation = snapshot.stats['interKnotReputation'];
    if (typeof reputation === 'string' && reputation) playerParts.push(reputation);
  } else if (snapshot.player.level !== null) {
    playerParts.push(
      `${result.gameCode === 'starrail' ? '開拓レベル' : '冒険ランク'} ${snapshot.player.level}`,
    );
  }
  const footerText = truncate(
    `UID ${result.uid} ・ 取得：${formatJstDateTime(result.succeededAt ?? result.fetchedAt)}`,
    MAX_EMBED_FOOTER_CHARS,
  );
  const fields = capProgressFields(
    title,
    footerText,
    result.gameCode === 'starrail'
      ? buildStarRailProgressFields(snapshot)
      : result.gameCode === 'zzz'
        ? buildZzzProgressFields(snapshot)
        : buildGenshinProgressFields(snapshot),
  );
  return {
    title,
    ...(playerParts.length > 0
      ? { description: truncate(playerParts.join(' ・ '), MAX_EMBED_DESCRIPTION_CHARS) }
      : {}),
    color: EMBED_COLOR_PRIMARY,
    fields,
    footer: { text: footerText },
  };
}

export function buildUnsupportedProgressEmbed(gameCode: string): GameEmbed {
  return buildNoticeEmbed(
    `${gameName(gameCode)} は探索度（HoYoLAB戦績）の表示に未対応です。対応しているのは原神・崩壊：スターレイル・ゼンレスゾーンゼロです。`,
    'neutral',
  );
}

// ---------------------------------------------------------------------------
// サーバー内ランキング (#1196 R3)。Web のゲームタブと同じ母集団・軸・
// 計算式を Discord でも見せる。切替はドロップダウン (プラグイン側の
// StringSelectMenu) で行い、ここでは選択状態の型・Embed 生成・選択肢の
// 純粋な組み立てだけを持つ。
// ---------------------------------------------------------------------------

export type RankingSelection = {
  axis: GameRankingAxis;
  characterId: string | null;
  slot: string | null;
  formula: GameRankingFormula;
};

export const RANKING_DEFAULT_SELECTION: RankingSelection = {
  axis: 'character',
  characterId: null,
  slot: null,
  formula: 'cv',
};

/** Discord 表示は上位10件まで (API の既定20件より絞る)。 */
export const RANKING_DISPLAY_LIMIT = 10;

export const RANKING_AXIS_OPTIONS: readonly {
  value: GameRankingAxis;
  label: string;
  description: string;
}[] = [
  { value: 'character', label: 'キャラ別', description: 'キャラクターごとの合計スコア' },
  { value: 'piece', label: '部位別', description: '聖遺物・遺物1部位ごとのスコア' },
  { value: 'formula', label: '計算式別', description: '計算式を変えて集計' },
];

export const RANKING_FORMULA_OPTIONS: readonly {
  value: GameRankingFormula;
  label: string;
  description: string;
}[] = [
  { value: 'cv', label: '会心値 (CV)', description: '会心率×2＋会心ダメージの合計' },
  { value: 'rolls', label: '有効ロール数', description: '有効サブステに乗ったロール数の合計' },
];

export function rankingAxisLabel(axis: GameRankingAxis): string {
  return RANKING_AXIS_OPTIONS.find((option) => option.value === axis)?.label ?? axis;
}

export function rankingFormulaLabel(formula: GameRankingFormula): string {
  return RANKING_FORMULA_OPTIONS.find((option) => option.value === formula)?.label ?? formula;
}

/** API が返すスロットキー (ShowcaseBuildArtifactSlot) の表示名。 */
const RANKING_SLOT_LABELS: Record<string, string> = {
  flower: '花',
  plume: '羽',
  sands: '砂',
  goblet: '杯',
  circlet: '冠',
  head: '頭',
  hands: '腕',
  body: '胴',
  feet: '脚',
  sphere: '球',
  rope: '縄',
  hand: '手部',
  edc: 'EDC',
  edc2: 'EDC 2',
};

export function rankingSlotLabel(slot: string): string {
  const disc = /^disc([1-6])$/.exec(slot);
  if (disc) return `ディスク${disc[1]}`;
  // Slot keys come from the API payload: never resolve them through the
  // prototype chain (a key like "constructor" must stay plain text).
  return Object.hasOwn(RANKING_SLOT_LABELS, slot) ? (RANKING_SLOT_LABELS[slot] as string) : slot;
}

/**
 * 選択状態から ranking アクションの入力を作る。軸に関係ない条件は
 * 送らない (API 側でも軸ごとに意味が変わるため、混ざると表示と
 * 実条件がずれる)。
 */
export function rankingRequestInput(
  gameCode: string,
  selection: RankingSelection,
): GameAccountsRequestInput {
  return {
    action: 'ranking',
    gameCode,
    axis: selection.axis,
    characterId: selection.axis === 'character' ? (selection.characterId ?? undefined) : undefined,
    slot: selection.axis === 'piece' ? (selection.slot ?? undefined) : undefined,
    formula: selection.axis === 'formula' ? selection.formula : undefined,
    limit: RANKING_DISPLAY_LIMIT,
  };
}

/**
 * 選択状態から ranking_card アクションの入力を作る。条件は ranking
 * と同じだが、カードは上位10件固定で描くので limit は送らない。
 */
export function rankingCardRequestInput(
  gameCode: string,
  selection: RankingSelection,
): GameAccountsRequestInput {
  return {
    action: 'ranking_card',
    gameCode,
    axis: selection.axis,
    characterId: selection.axis === 'character' ? (selection.characterId ?? undefined) : undefined,
    slot: selection.axis === 'piece' ? (selection.slot ?? undefined) : undefined,
    formula: selection.axis === 'formula' ? selection.formula : undefined,
  };
}

type RankingResult = Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'ranking' }>;

/** スコアの表示形。rolls 方式だけは回数表記、それ以外は小数1桁。 */
export function formatRankingScore(result: RankingResult, entry: GameRankingEntry): string {
  if (result.axis === 'formula' && result.formula === 'rolls') return `${entry.score} ロール`;
  return entry.score.toFixed(1);
}

function rankingEntryLine(result: RankingResult, entry: GameRankingEntry): string {
  const character = entry.characterNameJa ?? `キャラクターID ${entry.characterId}`;
  const parts = [`${entry.rank}.`, entry.memberName, '—', character];
  if (result.axis === 'piece' && entry.slot) parts.push(`(${rankingSlotLabel(entry.slot)})`);
  parts.push('・', formatRankingScore(result, entry));
  const line = parts.join(' ');
  return entry.isSelf ? `**${line}**` : line;
}

export function buildRankingEmbed(result: RankingResult, selection: RankingSelection): GameEmbed {
  const name = gameName(result.gameCode);
  const title = truncate(`🏆 ${name}のサーバー内ランキング`, MAX_EMBED_TITLE_CHARS);
  const axisParts = [rankingAxisLabel(selection.axis)];
  if (selection.axis === 'formula') axisParts.push(rankingFormulaLabel(selection.formula));
  if (selection.axis === 'character' && selection.characterId) {
    const character = result.availableCharacters.find(
      (entry) => entry.characterId === selection.characterId,
    );
    axisParts.push(character?.characterNameJa ?? `キャラクターID ${selection.characterId}`);
  }
  if (selection.axis === 'piece' && selection.slot)
    axisParts.push(rankingSlotLabel(selection.slot));
  const descriptionLines = [
    `${axisParts.join(' ・ ')}`,
    `対象は公開設定をONにしたメンバー ${result.populationSize} 人です。`,
  ];
  if (result.entries.length === 0) {
    const emptyLines = [...descriptionLines, 'まだスコア付きのショーケースがありません。'];
    if (!result.viewerInPopulation) {
      emptyLines.push(
        'ランキングに載るには、プロフィールの公開設定で「ゲームアカウント」をONにしてください。',
      );
    }
    return {
      title,
      description: truncate(emptyLines.join('\n'), MAX_EMBED_DESCRIPTION_CHARS),
      color: EMBED_COLOR_NEUTRAL,
      footer: { text: 'Webのゲームタブでも同じランキングが見られます' },
    };
  }
  const fields: GameEmbedField[] = [
    {
      name: '順位',
      value: truncate(
        result.entries.map((entry) => rankingEntryLine(result, entry)).join('\n'),
        MAX_EMBED_FIELD_VALUE_CHARS,
      ),
    },
  ];
  if (result.selfEntries.length > 0) {
    fields.push({
      name: 'あなたの順位',
      value: truncate(
        result.selfEntries
          .slice(0, 5)
          .map((entry) => {
            const piece =
              result.axis === 'piece' && entry.slot ? ` (${rankingSlotLabel(entry.slot)})` : '';
            return `${entry.rank} 位 — ${entry.characterNameJa ?? `キャラクターID ${entry.characterId}`}${piece} ・ ${formatRankingScore(result, entry)}`;
          })
          .join('\n'),
        MAX_EMBED_FIELD_VALUE_CHARS,
      ),
    });
  } else if (!result.viewerInPopulation) {
    fields.push({
      name: 'あなたの順位',
      value:
        'ランキング対象に含まれていません。プロフィールの公開設定で「ゲームアカウント」をONにすると載ります。',
    });
  }
  return {
    title,
    description: truncate(descriptionLines.join('\n'), MAX_EMBED_DESCRIPTION_CHARS),
    color: EMBED_COLOR_PRIMARY,
    fields,
    footer: { text: 'Webのゲームタブでも同じランキングが見られます' },
  };
}

/** キャラ選択ドロップダウンの選択肢 (先頭は「全キャラ」)。上限25件に収める。 */
export function rankingCharacterOptions(
  result: RankingResult,
): { value: string; label: string; description: string }[] {
  const options = [{ value: '', label: '全キャラ', description: 'キャラクターで絞り込まない' }];
  for (const character of result.availableCharacters.slice(0, 24)) {
    options.push({
      value: character.characterId,
      label: character.characterNameJa ?? `キャラクターID ${character.characterId}`,
      description: `${character.memberCount} 人が登録`,
    });
  }
  return options;
}

/** 部位選択ドロップダウンの選択肢 (先頭は「全部位」)。 */
export function rankingSlotOptions(result: RankingResult): { value: string; label: string }[] {
  const options = [{ value: '', label: '全部位' }];
  for (const slot of result.availableSlots.slice(0, 24)) {
    options.push({ value: slot, label: rankingSlotLabel(slot) });
  }
  return options;
}
