import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { PrismaClient } from '@herta/db';
import { gameAccountsManifest } from '@herta/plugin-catalog';
import {
  definePlugin,
  type PluginEventHandler,
  type PluginRuntimeContext,
} from '@herta/plugin-sdk';
import {
  callIvrmGameAccounts,
  type CardFailureDiagnostic,
  type GameRankingAxis,
  type GameRankingFormula,
  type GameScoreFormula,
  type IvrmGameAccountsResult,
  type ShowcaseCharacterScore,
} from './game-accounts-ivrm.js';
import {
  buildGameAccountsErrorEmbed,
  buildLinkSuccessEmbed,
  buildListEmbed,
  buildNoticeEmbed,
  buildProgressEmbed,
  buildScoreCardSummaryEmbed,
  buildScoreCharacterEmbed,
  buildScoreDetailEmbed,
  buildScoreDetailPageEmbed,
  buildScoreEmbed,
  buildScoreFormulaAutocompleteChoices,
  buildScoreFormulaOptions,
  isBuildScoreFormulaValue,
  scoreDetailNeedsPaging,
  isScoreViewDefaultState,
  parseScoreViewStateToken,
  SCORE_VIEW_DEFAULT_STATE,
  nextScoreProfileBuildIndex,
  resolveScoreProfileValue,
  scoreProfileOptions,
  scoreProfileValue,
  scoreTargetBuildId,
  scoreTargetProfiles,
  scoreViewStateToken,
  selectedTargetProfile,
  type ScoreViewState,
  buildUnlinkCancelledEmbed,
  buildUnlinkConfirmEmbed,
  buildUnlinkSuccessEmbed,
  buildRankingEmbed,
  buildUnsupportedProgressEmbed,
  buildUnsupportedScoreEmbed,
  formatJstDateTime,
  gameDefinition,
  gameName,
  isProgressSupported,
  isScoreFormula,
  isShowcaseSupported,
  RANKING_AXIS_OPTIONS,
  RANKING_DEFAULT_SELECTION,
  RANKING_FORMULA_OPTIONS,
  SCORE_DEFAULT_FORMULA,
  SCORE_FORMULA_OPTIONS,
  rankingCardRequestInput,
  rankingCharacterOptions,
  rankingRequestInput,
  rankingSlotOptions,
  scoreCardRequestInput,
  scoreSwitcherCharacters,
  type GameEmbed,
  type RankingSelection,
} from './game-accounts-core.js';
import {
  buildGachaImportLinkMessage,
  buildGachaImportRelinkMessage,
  buildGachaImportSummaryEmbed,
  fetchGachaImport,
  GACHA_IMPORT_GAME_NAMES,
  resolveGachaImportApiConfig,
  type GachaImportGameCode,
  type GachaImportResult,
} from './gacha-import-api.js';
import {
  GENSHIN_PROGRESS_CARD_FILE_NAME,
  renderGenshinProgressCard,
} from './game-progress-card.js';
import {
  STARRAIL_PROGRESS_CARD_FILE_NAME,
  renderStarRailProgressCard,
} from './game-progress-starrail-card.js';
import { ZZZ_PROGRESS_CARD_FILE_NAME, renderZzzProgressCard } from './game-progress-zzz-card.js';

const UNLINK_CUSTOM_ID_PREFIX = 'game-accounts:unlink:';
const SCORE_CUSTOM_ID_PREFIX = 'game-accounts:score:';
const SCORE_FORMULA_CUSTOM_ID_PREFIX = 'game-accounts:score-formula:';
const SCORE_BUILD_CUSTOM_ID_PREFIX = 'game-accounts:score-build:';
const SCORE_VIEW_CUSTOM_ID_PREFIX = 'game-accounts:score-view:';
const SCORE_PROFILE_CUSTOM_ID_PREFIX = 'game-accounts:score-profile:';

const inFlight = new Set<string>();

/**
 * Confirmations whose unlink API call is in flight, keyed by
 * guild:user:game. A Cancel for a pending confirmation is rejected instead
 * of being shown as a cancellation, because the account will still be
 * deleted by the in-flight request.
 */
const pendingUnlink = new Set<string>();

interface GameAccountsConfig {
  enabled: boolean;
}

interface GameButtonInteraction {
  guildId: string | null;
  user: { id: string };
  customId?: string;
  isButton?(): boolean;
  reply(options: { content: string; flags: number }): Promise<unknown>;
  update(options: {
    embeds?: GameEmbed[];
    components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] | never[];
  }): Promise<unknown>;
  deferUpdate(): Promise<unknown>;
  editReply(options: {
    embeds?: GameEmbed[];
    components?: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] | never[];
    files?: AttachmentBuilder[];
    /** Empty array clears attachments left over from a previous view. */
    attachments?: never[];
  }): Promise<unknown>;
}

function buildUnlinkCustomId(action: 'confirm' | 'cancel', userId: string, gameCode: string) {
  return `${UNLINK_CUSTOM_ID_PREFIX}${action}:${userId}:${gameCode}`;
}

function parseUnlinkCustomId(
  customId: string,
): { action: 'confirm' | 'cancel'; userId: string; gameCode: string } | null {
  const parts = customId.slice(UNLINK_CUSTOM_ID_PREFIX.length).split(':');
  if (parts.length !== 3) return null;
  const [action, userId, gameCode] = parts as [string, string, string];
  if (action !== 'confirm' && action !== 'cancel') return null;
  if (!/^\d{17,20}$/.test(userId) || !isKnownGameCode(gameCode)) return null;
  return { action, userId, gameCode };
}

function isKnownGameCode(gameCode: string): boolean {
  return gameDefinition(gameCode) !== undefined;
}

function unlinkConfirmRow(userId: string, gameCode: string) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(buildUnlinkCustomId('confirm', userId, gameCode))
      .setLabel('解除する')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(buildUnlinkCustomId('cancel', userId, gameCode))
      .setLabel('キャンセル')
      .setStyle(ButtonStyle.Secondary),
  );
}

function unlinkConfirmRowDisabled(userId: string, gameCode: string) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(buildUnlinkCustomId('confirm', userId, gameCode))
      .setLabel('解除する')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(buildUnlinkCustomId('cancel', userId, gameCode))
      .setLabel('キャンセル')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
  );
}

function unlinkPendingKey(guildId: string, userId: string, gameCode: string) {
  return `${guildId}:${userId}:${gameCode}`;
}

/**
 * Handles the unlink Confirm/Cancel buttons. Exported for tests; the plugin
 * wires it through `interactionCreate` unchanged.
 *
 * Two invariants:
 * - A confirmation is recorded as pending before the unlink API call
 *   starts, so a Cancel pressed while it is in flight is rejected with an
 *   "in progress" reply and never shown as a cancellation.
 * - The button interaction is acknowledged with `deferUpdate()` before the
 *   API call (the call may take longer than Discord's 3s window), and the
 *   result is shown via `editReply()`.
 */
export async function handleGameAccountsUnlinkButton(
  context: PluginRuntimeContext<GameAccountsConfig, unknown, PrismaClient>,
  interaction: GameButtonInteraction | undefined,
  callApi: typeof callIvrmGameAccounts = callIvrmGameAccounts,
): Promise<void> {
  if (!interaction?.isButton?.() || !interaction.customId?.startsWith(UNLINK_CUSTOM_ID_PREFIX))
    return;
  if (!interaction.guildId || interaction.guildId !== context.guildId) return;
  const parsed = parseUnlinkCustomId(interaction.customId);
  if (!parsed) return;
  if (parsed.userId !== interaction.user.id) {
    await interaction.reply({
      content: 'この確認ボタンは、コマンドを実行した本人だけが使えます。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (context.config.enabled === false) {
    await interaction.reply({
      content: 'ゲームアカウント連携Pluginは現在無効です。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const pendingKey = unlinkPendingKey(interaction.guildId, parsed.userId, parsed.gameCode);
  if (parsed.action === 'cancel') {
    if (pendingUnlink.has(pendingKey)) {
      await interaction.reply({
        content: `${gameName(parsed.gameCode)} のUID登録の解除は進行中です。完了するまでお待ちください。`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.update({
      embeds: [buildUnlinkCancelledEmbed(parsed.gameCode)],
      components: [],
    });
    return;
  }
  if (pendingUnlink.has(pendingKey)) {
    await interaction.reply({
      content: `${gameName(parsed.gameCode)} のUID登録の解除は進行中です。完了するまでお待ちください。`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  pendingUnlink.add(pendingKey);
  try {
    await interaction.deferUpdate();
    // Disable the buttons right away so no further press can race the
    // in-flight unlink.
    await interaction.editReply({
      components: [unlinkConfirmRowDisabled(parsed.userId, parsed.gameCode)],
    });
    const result = await callApi(interaction.guildId, interaction.user.id, {
      action: 'unlink',
      gameCode: parsed.gameCode,
    });
    await interaction.editReply({
      embeds: [
        result.status === 'ok'
          ? buildUnlinkSuccessEmbed(parsed.gameCode)
          : buildGameAccountsErrorEmbed(result),
      ],
      components: [],
    });
  } catch (error) {
    context.logger.error(
      { error: error instanceof Error ? error.name : 'UnknownError' },
      'Game accounts unlink failed',
    );
    await interaction.editReply({
      embeds: [buildNoticeEmbed('解除できませんでした。少し待ってからお試しください。', 'error')],
      components: [],
    });
  } finally {
    pendingUnlink.delete(pendingKey);
  }
}

/** Discord caps an action row at 5 buttons; the switcher holds at most 6. */
const SCORE_BUTTONS_PER_ROW = 5;
const MAX_BUTTON_LABEL_CHARS = 80;

/**
 * Score switches whose API calls are in flight, keyed by guild and the
 * view owner's user id. A second press while one is running is rejected
 * instead of racing two edits of the same message.
 */
const pendingScoreSwitch = new Set<string>();

/**
 * The button id carries the current score formula (#1366 S3) next to
 * the character, so switching characters keeps the formula the viewer
 * picked. Messages posted before the formula existed have a 3-part
 * id; those still parse, with the default formula.
 */
interface ScoreCustomIdParts {
  userId: string;
  gameCode: string;
  characterId: string;
  formula: GameScoreFormula;
  /** #3385 S6 view-state token; absent on pre-S6 messages. */
  token?: string;
}

function withToken(base: string, token?: string): string {
  return token ? `${base}:${token}` : base;
}

function buildScoreCustomId(
  userId: string,
  gameCode: string,
  characterId: string,
  formula: GameScoreFormula,
  token?: string,
) {
  return withToken(
    `${SCORE_CUSTOM_ID_PREFIX}${userId}:${gameCode}:${characterId}:${formula}`,
    token,
  );
}

function parseScoreCustomId(customId: string): ScoreCustomIdParts | null {
  const parts = customId.slice(SCORE_CUSTOM_ID_PREFIX.length).split(':');
  if (parts.length !== 3 && parts.length !== 4 && parts.length !== 5) return null;
  const [userId, gameCode, characterId] = parts as [string, string, string];
  if (!/^\d{17,20}$/.test(userId) || !isKnownGameCode(gameCode)) return null;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(characterId)) return null;
  const formula = parts[3] ?? SCORE_DEFAULT_FORMULA;
  if (!isScoreFormula(formula)) return null;
  const token = parts[4];
  if (token !== undefined && !/^x[0-9a-z][cd][nh][0-9a-z][lb]$/.test(token)) return null;
  return { userId, gameCode, characterId, formula, ...(token ? { token } : {}) };
}

function buildScoreFormulaCustomId(
  userId: string,
  gameCode: string,
  characterId: string,
  formula: GameScoreFormula,
  token?: string,
) {
  return withToken(
    `${SCORE_FORMULA_CUSTOM_ID_PREFIX}${userId}:${gameCode}:${characterId}:${formula}`,
    token,
  );
}

function parseScoreFormulaCustomId(customId: string): ScoreCustomIdParts | null {
  const parts = customId.slice(SCORE_FORMULA_CUSTOM_ID_PREFIX.length).split(':');
  if (parts.length !== 4 && parts.length !== 5) return null;
  const [userId, gameCode, characterId, formula] = parts as [string, string, string, string];
  if (!/^\d{17,20}$/.test(userId) || !isKnownGameCode(gameCode)) return null;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(characterId)) return null;
  if (!isScoreFormula(formula)) return null;
  const token = parts[4];
  if (token !== undefined && !/^x[0-9a-z][cd][nh][0-9a-z][lb]$/.test(token)) return null;
  return { userId, gameCode, characterId, formula, ...(token ? { token } : {}) };
}

/** The build-select / profile-select ids share the formula id's shape. */
function buildScoreBuildCustomId(
  prefix: string,
  userId: string,
  gameCode: string,
  characterId: string,
  formula: GameScoreFormula,
  token?: string,
) {
  return withToken(`${prefix}${userId}:${gameCode}:${characterId}:${formula}`, token);
}

function parsePrefixedScoreCustomId(prefix: string, customId: string): ScoreCustomIdParts | null {
  const parts = customId.slice(prefix.length).split(':');
  if (parts.length !== 4 && parts.length !== 5) return null;
  const [userId, gameCode, characterId, formula] = parts as [string, string, string, string];
  if (!/^\d{17,20}$/.test(userId) || !isKnownGameCode(gameCode)) return null;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(characterId)) return null;
  if (!isScoreFormula(formula)) return null;
  const token = parts[4];
  if (token !== undefined && !/^x[0-9a-z][cd][nh][0-9a-z][lb]$/.test(token)) return null;
  return { userId, gameCode, characterId, formula, ...(token ? { token } : {}) };
}

type ScoreViewButtonKind = 'view' | 'mode' | 'build' | 'headline' | 'page';
const SCORE_VIEW_BUTTON_KINDS: readonly string[] = ['view', 'mode', 'build', 'headline', 'page'];

function buildScoreViewCustomId(
  kind: ScoreViewButtonKind,
  userId: string,
  gameCode: string,
  characterId: string,
  formula: GameScoreFormula,
  token?: string,
) {
  return withToken(
    `${SCORE_VIEW_CUSTOM_ID_PREFIX}${kind}:${userId}:${gameCode}:${characterId}:${formula}`,
    token,
  );
}

/**
 * The detail pager button id (#1305 S8-HERTA): the view-button id
 * shape plus a trailing base36 target page. The page is carried
 * ONLY here — the state token keeps its existing format, so ids
 * posted before paging existed parse exactly as before, and any
 * other switch (character / formula / mode / build) rebuilds the
 * detail from page 0.
 */
function buildScorePageCustomId(
  userId: string,
  gameCode: string,
  characterId: string,
  formula: GameScoreFormula,
  token: string | undefined,
  pageIndex: number,
) {
  return `${buildScoreViewCustomId('page', userId, gameCode, characterId, formula, token)}:${pageIndex.toString(36)}`;
}

function parseScoreViewCustomId(
  customId: string,
): (ScoreCustomIdParts & { kind: ScoreViewButtonKind; pageIndex?: number }) | null {
  const parts = customId.slice(SCORE_VIEW_CUSTOM_ID_PREFIX.length).split(':');
  if (parts.length !== 5 && parts.length !== 6 && parts.length !== 7) return null;
  const [kind, userId, gameCode, characterId, formula] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (!SCORE_VIEW_BUTTON_KINDS.includes(kind)) return null;
  if (!/^\d{17,20}$/.test(userId) || !isKnownGameCode(gameCode)) return null;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(characterId)) return null;
  if (!isScoreFormula(formula)) return null;
  // The trailing page segment exists only on pager buttons; with
  // no state token it sits directly after the formula segment.
  let token = parts[5];
  let pageIndex: number | undefined;
  if (kind === 'page') {
    const rawPage = parts.length === 7 ? parts[6]! : parts.length === 6 ? parts[5]! : null;
    if (rawPage === null || !/^[0-9a-z]+$/.test(rawPage)) return null;
    pageIndex = parseInt(rawPage, 36);
    if (parts.length === 6) token = undefined;
  } else if (parts.length === 7) {
    return null;
  }
  if (token !== undefined && !/^x[0-9a-z][cd][nh][0-9a-z][lb]$/.test(token)) return null;
  return {
    kind: kind as ScoreViewButtonKind,
    userId,
    gameCode,
    characterId,
    formula,
    ...(token ? { token } : {}),
    ...(pageIndex !== undefined ? { pageIndex } : {}),
  };
}

/**
 * Resolves the view state a token names against a freshly read
 * score result (the token stores the formula as a catalogue
 * index). An unresolvable token degrades to the default state.
 */
function resolveScoreViewState(result: ScoreResult, token?: string): ScoreViewState {
  if (!token) return SCORE_VIEW_DEFAULT_STATE;
  return (
    parseScoreViewStateToken(token, result.buildScoreFormulas ?? []) ?? SCORE_VIEW_DEFAULT_STATE
  );
}

/**
 * Re-reads the score for a state: the plain read supplies the
 * formula catalogue, and a manual build formula needs a second
 * read so the API scores with it. Returns null on API failure.
 */
async function rereadScoreForState(
  callApi: typeof callIvrmGameAccounts,
  guildId: string,
  userId: string,
  gameCode: string,
  buildFormula: string,
): Promise<ScoreResult | null> {
  const first = await callApi(guildId, userId, { action: 'score', gameCode });
  if (first.status !== 'ok' || first.action !== 'score') return null;
  if (buildFormula === 'auto') return first;
  const second = await callApi(guildId, userId, {
    action: 'score',
    gameCode,
    buildFormula,
  });
  if (second.status !== 'ok' || second.action !== 'score') return first;
  return second;
}

function scoreButtonLabel(character: ShowcaseCharacterScore): string {
  const label = character.name ?? `キャラクターID ${character.id}`;
  if (label.length <= MAX_BUTTON_LABEL_CHARS) return label;
  return `${label.slice(0, MAX_BUTTON_LABEL_CHARS - 1)}…`;
}

function scoreSwitcherRows(
  userId: string,
  gameCode: string,
  characters: ShowcaseCharacterScore[],
  selectedId: string,
  formula: GameScoreFormula,
  token?: string,
): ActionRowBuilder<ButtonBuilder>[] {
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let index = 0; index < characters.length; index += SCORE_BUTTONS_PER_ROW) {
    const row = new ActionRowBuilder<ButtonBuilder>();
    for (const character of characters.slice(index, index + SCORE_BUTTONS_PER_ROW)) {
      const selected = character.id === selectedId;
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(buildScoreCustomId(userId, gameCode, character.id, formula, token))
          .setLabel(scoreButtonLabel(character))
          .setStyle(selected ? ButtonStyle.Primary : ButtonStyle.Secondary)
          .setDisabled(selected),
      );
    }
    rows.push(row);
  }
  return rows;
}

/**
 * The formula dropdown (#1366 S3) sits on its own row under the
 * character buttons: at most 2 button rows (6 characters, 5 per row)
 * plus this row stays well inside Discord's 5-row cap. The current
 * formula is the default option, and the id carries it too, so the
 * state survives in the message itself like the ranking dropdowns.
 */
function scoreFormulaSelectRow(
  userId: string,
  gameCode: string,
  characterId: string,
  formula: GameScoreFormula,
  token?: string,
): ActionRowBuilder<StringSelectMenuBuilder> {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(buildScoreFormulaCustomId(userId, gameCode, characterId, formula, token))
    .setPlaceholder('スコアの計算方法')
    .addOptions(
      SCORE_FORMULA_OPTIONS.map((option) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(option.label)
          .setDescription(option.description)
          .setValue(option.value)
          .setDefault(option.value === formula),
      ),
    );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

/**
 * The build-score formula dropdown (#3385 S6): "auto" plus the
 * API's formula catalogue for the game. The bot carries no
 * formula names or coefficients of its own — the options come
 * from the score response, and the API validates the selection
 * when it scores.
 */
function scoreBuildSelectRow(
  userId: string,
  gameCode: string,
  characterId: string,
  formula: GameScoreFormula,
  result: ScoreResult,
  state: ScoreViewState,
  token?: string,
  axisOnly = false,
): ActionRowBuilder<StringSelectMenuBuilder> {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(
      buildScoreBuildCustomId(
        SCORE_BUILD_CUSTOM_ID_PREFIX,
        userId,
        gameCode,
        characterId,
        formula,
        token,
      ),
    )
    .setPlaceholder('計算基準（ビルドスコア）')
    .addOptions(
      buildScoreFormulaOptions(result, { axisOnly }).map((option) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(option.label)
          .setDescription(option.description)
          .setValue(option.value)
          .setDefault(option.value === state.buildFormula),
      ),
    );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

/** The target-profile dropdown shown in the detail view (#3385 S6). */
function scoreProfileSelectRow(
  userId: string,
  gameCode: string,
  character: ShowcaseCharacterScore,
  formula: GameScoreFormula,
  state: ScoreViewState,
  token?: string,
): ActionRowBuilder<StringSelectMenuBuilder> {
  const selected = selectedTargetProfile(character, state);
  const menu = new StringSelectMenuBuilder()
    .setCustomId(
      buildScoreBuildCustomId(
        SCORE_PROFILE_CUSTOM_ID_PREFIX,
        userId,
        gameCode,
        character.id,
        formula,
        token,
      ),
    )
    .setPlaceholder('目標プロファイル')
    .addOptions(
      scoreProfileOptions(character).map((option) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(option.label)
          .setDescription(option.description)
          .setValue(option.value)
          .setDefault(selected !== null && option.value === scoreProfileValue(selected)),
      ),
    );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

/**
 * The toggle row under the selects (card view, #3385 S6):
 * detail view, target mode, build cycling and the headline
 * switch. Buttons appear only when they have something to act
 * on (fail-closed: no catalogue / profiles / build score, no
 * controls).
 */
function scoreViewButtonsRow(
  userId: string,
  gameCode: string,
  character: ShowcaseCharacterScore,
  formula: GameScoreFormula,
  state: ScoreViewState,
  token?: string,
): ActionRowBuilder<ButtonBuilder> {
  const row = new ActionRowBuilder<ButtonBuilder>();
  const button = (kind: ScoreViewButtonKind, label: string) =>
    new ButtonBuilder()
      .setCustomId(buildScoreViewCustomId(kind, userId, gameCode, character.id, formula, token))
      .setLabel(label)
      .setStyle(ButtonStyle.Secondary);
  row.addComponents(button('view', '詳細表示'));
  if ((character.targetProfiles?.length ?? 0) > 0) {
    row.addComponents(button('mode', state.mode === 'hard' ? '通常モード' : 'ガチモード'));
    if (scoreTargetProfiles(character, state.mode).length > 1)
      row.addComponents(button('build', 'ビルド切替'));
  }
  if (character.buildScore)
    row.addComponents(
      button('headline', state.headline === 'build' ? '従来スコア表示' : 'ビルドスコア表示'),
    );
  return row;
}

export interface ScoreViewReply {
  embeds: GameEmbed[];
  components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[];
  files?: AttachmentBuilder[];
  /**
   * #1296 H-2: set when a card was requested but the fetch failed
   * (timeout, HTTP error, renderer failure, ...). Absent when the
   * card is legitimately unavailable for the character (the API's
   * card-unavailable status), which is a normal text-view case.
   * Switch handlers use it to keep the previous card attachment
   * instead of clearing it silently.
   */
  cardFailureReason?: string;
}

/** Minimal logger shape for card-failure reporting (#1296 H-2). */
export interface CardFailureLogger {
  warn(obj: Record<string, unknown>, message: string): void;
}

const CARD_FAILURE_NOTICE =
  'カード画像を表示できませんでした。画像が残っている場合は前回の結果の画像です。時間をおいて再度お試しください。';

/**
 * Marks a text fallback embed as a failed card fetch (#1296 H-2),
 * so the failure is visible to the member, not just the log. The
 * note rides in the footer (or description when there is none).
 */
function withCardFailureNote(embed: GameEmbed): GameEmbed {
  if (embed.footer)
    return {
      ...embed,
      footer: { text: `${embed.footer.text} ・ ${CARD_FAILURE_NOTICE}`.slice(0, 2048) },
    };
  return {
    ...embed,
    description: embed.description
      ? `${embed.description}\n${CARD_FAILURE_NOTICE}`
      : CARD_FAILURE_NOTICE,
  };
}

/** Logs a card failure in log-safe terms (#1296 H-2). */
function logCardFailure(
  logger: CardFailureLogger | undefined,
  action: 'card' | 'ranking_card',
  gameCode: string,
  reason: string,
  diagnostic: CardFailureDiagnostic | undefined,
): void {
  if (!logger) return;
  try {
    logger.warn(
      {
        action,
        gameCode,
        reason,
        ...(diagnostic
          ? {
              diagnosticReason: diagnostic.reason,
              ...(diagnostic.httpStatus !== undefined ? { httpStatus: diagnostic.httpStatus } : {}),
              ...(diagnostic.errorCode ? { errorCode: diagnostic.errorCode } : {}),
              ...(diagnostic.resultStatus ? { resultStatus: diagnostic.resultStatus } : {}),
              durationMs: diagnostic.durationMs,
            }
          : {}),
      },
      'Game accounts card fetch failed; falling back to the text view',
    );
  } catch {
    // Logging must never break the reply.
  }
}

type ScoreResult = Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'score' }>;

/**
 * Builds the one-character score view (#1147 S3c): the selected
 * character's build-card PNG when the API renders one, with the
 * single-character text embed and the character switcher buttons in
 * both cases. A card failure (renderer down, timeout, HTTP error)
 * degrades to the text-only view, but no longer silently (#1296
 * H-2): the failure is logged with its reason, the fallback embed
 * notes it, and the reply carries cardFailureReason so a switch
 * keeps the previous card attachment. The buttons keep
 * working so another character may still produce a card. When no
 * character carries a score there is nothing to switch between, so
 * the classic all-characters embed is returned without buttons.
 *
 * The formula (#1366 S3) selects which score the card renders and
 * which numbers the embed shows; the formula dropdown rides under
 * the character buttons so either control rebuilds the whole view.
 * Exported for tests; the command and the switch handlers share it.
 */
export async function buildScoreViewReply(
  guildId: string,
  userId: string,
  result: ScoreResult,
  selectedId: string | undefined,
  formula: GameScoreFormula = SCORE_DEFAULT_FORMULA,
  callApi: typeof callIvrmGameAccounts = callIvrmGameAccounts,
  state: ScoreViewState = SCORE_VIEW_DEFAULT_STATE,
  logger?: CardFailureLogger,
  detailPage = 0,
): Promise<ScoreViewReply> {
  const characters = scoreSwitcherCharacters(result);
  if (characters.length === 0) return { embeds: [buildScoreEmbed(result)], components: [] };
  const selected = characters.find((character) => character.id === selectedId) ?? characters[0]!;
  // #3385 S6: the default state keeps the exact pre-S6 message
  // shape (legacy custom ids, no extra rows, no extra request
  // keys). A non-default state rides in a short token appended
  // to every control id.
  const catalogue = result.buildScoreFormulas ?? [];
  const token = isScoreViewDefaultState(state) ? undefined : scoreViewStateToken(state, catalogue);
  const switcherRows = scoreSwitcherRows(
    userId,
    result.gameCode,
    characters,
    selected.id,
    formula,
    token,
  );
  if (state.view === 'detail') {
    // #1295 H-1 row budget (Discord caps a message at 5 rows):
    // character buttons (at most 2 rows, 6 characters) + build
    // select + profile select + back button = 5 rows. The legacy
    // formula select is deliberately NOT part of the detail view;
    // that is what keeps the profile select inside the cap.
    const components: ScoreViewReply['components'] = [...switcherRows];
    if (catalogue.length > 0)
      components.push(
        scoreBuildSelectRow(userId, result.gameCode, selected.id, formula, result, state, token),
      );
    if ((selected.targetProfiles?.length ?? 0) > 0)
      components.push(
        scoreProfileSelectRow(userId, result.gameCode, selected, formula, state, token),
      );
    const backButton = new ButtonBuilder()
      .setCustomId(
        buildScoreViewCustomId('view', userId, result.gameCode, selected.id, formula, token),
      )
      .setLabel('カード表示に戻る')
      .setStyle(ButtonStyle.Secondary);
    // #1305 S8-HERTA: when the combined detail would overflow the
    // embed budget, page it by character × section instead of
    // truncating silently. The pager row carries 前へ / 次へ /
    // カードに戻る together, keeping the same 5-row budget. The
    // detail build select keeps the FULL catalogue here (D-11:
    // the simple family stays switchable from the detail side).
    if (scoreDetailNeedsPaging(result, state)) {
      const pageView = buildScoreDetailPageEmbed(result, state, detailPage);
      if (pageView) {
        const pagerRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(
              buildScorePageCustomId(
                userId,
                result.gameCode,
                selected.id,
                formula,
                token,
                Math.max(pageView.pageIndex - 1, 0),
              ),
            )
            .setLabel('前へ')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(pageView.pageIndex <= 0),
          new ButtonBuilder()
            .setCustomId(
              buildScorePageCustomId(
                userId,
                result.gameCode,
                selected.id,
                formula,
                token,
                Math.min(pageView.pageIndex + 1, pageView.pageCount - 1),
              ),
            )
            .setLabel('次へ')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(pageView.pageIndex >= pageView.pageCount - 1),
          backButton,
        );
        components.push(pagerRow);
        return { embeds: [pageView.embed], components: components.slice(0, 5) };
      }
    }
    components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(backButton));
    return { embeds: [buildScoreDetailEmbed(result, state)], components: components.slice(0, 5) };
  }
  const embed =
    buildScoreCharacterEmbed(result, selected.id, formula, state) ?? buildScoreEmbed(result);
  // #1295 H-1: the build-score formula select and the view
  // controls are ALWAYS part of the card view, including the
  // default state. This intentionally replaces the #3385 S6 rule
  // "the default state keeps the exact pre-S6 shape": under that
  // rule the build select only appeared after a start option had
  // moved the view off the default, and it vanished again as soon
  // as a toggle returned the state to the default (the token
  // round-trip itself was verified sound — the disappearance was
  // this display gate, not a parse failure). The legacy custom
  // ids stay tokenless in the default state, so pre-H-1 messages
  // keep working unchanged.
  // Row budget (5 rows max): character buttons (at most 2 rows)
  // + legacy formula select + build select + view buttons = 5.
  const components: ScoreViewReply['components'] = [
    ...switcherRows,
    scoreFormulaSelectRow(userId, result.gameCode, selected.id, formula, token),
  ];
  if (catalogue.length > 0)
    components.push(
      // D-11: the card view select offers one option per axis
      // (the fixed-value-included standard); the full catalogue
      // stays available in the detail view's select.
      scoreBuildSelectRow(
        userId,
        result.gameCode,
        selected.id,
        formula,
        result,
        state,
        token,
        true,
      ),
    );
  const showViewControls =
    catalogue.length > 0 ||
    (selected.targetProfiles?.length ?? 0) > 0 ||
    selected.buildScore != null;
  if (showViewControls)
    components.push(scoreViewButtonsRow(userId, result.gameCode, selected, formula, state, token));
  const cappedComponents = components.slice(0, 5);
  // #1296 H-2: a failed card fetch no longer degrades silently.
  // The failure is logged with its reason, noted on the fallback
  // embed, and reported on the reply so switch handlers can keep
  // the previous card attachment. A card-unavailable status is
  // NOT a failure: the character legitimately has no card, and
  // the text view is the correct display.
  let cardFailureReason: string | undefined;
  let diagnostic: CardFailureDiagnostic | undefined;
  const cardInput = isScoreViewDefaultState(state)
    ? scoreCardRequestInput(result.gameCode, selected.id, formula)
    : scoreCardRequestInput(
        result.gameCode,
        selected.id,
        formula,
        state,
        scoreTargetBuildId(selected, state),
      );
  try {
    // The diagnostic reporter rides as extra call arguments only
    // when a logger is present, keeping the plain call shape (and
    // its exact-call tests) for logger-less callers.
    const card = logger
      ? await callApi(guildId, userId, cardInput, undefined, (entry) => {
          diagnostic = entry;
        })
      : await callApi(guildId, userId, cardInput);
    if (card.status === 'ok' && card.action === 'card') {
      const png = card.cards.find((entry) => entry.characterId === selected.id) ?? card.cards[0];
      if (png) {
        // #1295 H-1: with the PNG build card as the main display,
        // the text embed shrinks to the summary (character,
        // headline score, selected build formula and settings
        // version). Per-piece detail lives in the detail view.
        const summary = buildScoreCardSummaryEmbed(result, selected.id, formula, state) ?? embed;
        return {
          embeds: [summary],
          components: cappedComponents,
          files: [new AttachmentBuilder(png.png, { name: `game-card-${selected.id}.png` })],
        };
      }
      cardFailureReason = diagnostic?.reason ?? 'empty_card_response';
    } else if (card.status !== 'card-unavailable') {
      cardFailureReason = diagnostic?.reason ?? card.status;
    }
  } catch {
    cardFailureReason = diagnostic?.reason ?? 'request_exception';
  }
  if (cardFailureReason) {
    logCardFailure(logger, 'card', result.gameCode, cardFailureReason, diagnostic);
    return {
      embeds: [withCardFailureNote(embed)],
      components: cappedComponents,
      cardFailureReason,
    };
  }
  return { embeds: [embed], components: cappedComponents };
}

/**
 * Handles the score character-switcher buttons. Exported for tests; the
 * plugin wires it through `interactionCreate` next to the unlink handler.
 *
 * The button carries only ids, so the handler re-reads the score (the
 * API serves the stored snapshot; nothing is fetched upstream) and
 * rebuilds the whole view for the pressed character. The score reply
 * is public (#923), so anyone in the channel may switch the view: the
 * ids in the button name the member whose showcase this is, and the
 * handler always re-reads THAT member's score — a presser can never
 * surface or affect their own data through someone else's buttons.
 * When the new view has no PNG, `attachments: []` clears the previous
 * card.
 */
export async function handleGameAccountsScoreButton(
  context: PluginRuntimeContext<GameAccountsConfig, unknown, PrismaClient>,
  interaction: GameButtonInteraction | undefined,
  callApi: typeof callIvrmGameAccounts = callIvrmGameAccounts,
): Promise<void> {
  if (!interaction?.isButton?.() || !interaction.customId?.startsWith(SCORE_CUSTOM_ID_PREFIX))
    return;
  if (!interaction.guildId || interaction.guildId !== context.guildId) return;
  const parsed = parseScoreCustomId(interaction.customId);
  if (!parsed) return;
  if (context.config.enabled === false) {
    await interaction.reply({
      content: 'ゲームアカウント連携Pluginは現在無効です。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const pendingKey = `${interaction.guildId}:${parsed.userId}`;
  if (pendingScoreSwitch.has(pendingKey)) {
    await interaction.reply({
      content: '表示を切り替え中です。完了するまでお待ちください。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  pendingScoreSwitch.add(pendingKey);
  try {
    await interaction.deferUpdate();
    // The view belongs to the member named in the button, whoever
    // pressed it: the re-read and the rebuilt buttons both use that id.
    const result = await callApi(interaction.guildId, parsed.userId, {
      action: 'score',
      gameCode: parsed.gameCode,
    });
    if (result.status !== 'ok') {
      await interaction.editReply({
        embeds: [buildGameAccountsErrorEmbed(result)],
        components: [],
        attachments: [],
      });
      return;
    }
    if (result.action !== 'score') {
      await interaction.editReply({
        embeds: [buildNoticeEmbed('処理できませんでした。少し待ってからお試しください。', 'error')],
        components: [],
        attachments: [],
      });
      return;
    }
    // #3385 S6: a state token on the button restores the view
    // state; a manual build formula needs a scored re-read.
    const state = resolveScoreViewState(result, parsed.token);
    let scored = result;
    if (state.buildFormula !== 'auto') {
      const rescored = await rereadScoreForState(
        callApi,
        interaction.guildId,
        parsed.userId,
        parsed.gameCode,
        state.buildFormula,
      );
      if (rescored) scored = rescored;
    }
    const view = await buildScoreViewReply(
      interaction.guildId,
      parsed.userId,
      scored,
      parsed.characterId,
      parsed.formula,
      callApi,
      state,
      context.logger,
    );
    // #1296 H-2: when the card fetch failed, keep the previous
    // card attachment (omit `attachments`) instead of clearing it
    // silently; the fallback embed notes the failure. A view with
    // no card for a legitimate reason still clears it.
    await interaction.editReply(
      view.files
        ? { embeds: view.embeds, components: view.components, files: view.files }
        : view.cardFailureReason
          ? { embeds: view.embeds, components: view.components }
          : { embeds: view.embeds, components: view.components, attachments: [] },
    );
  } catch (error) {
    context.logger.error(
      { error: error instanceof Error ? error.name : 'UnknownError' },
      'Game accounts score switch failed',
    );
    await interaction.editReply({
      embeds: [
        buildNoticeEmbed('表示を切り替えられませんでした。少し待ってからお試しください。', 'error'),
      ],
      components: [],
      attachments: [],
    });
  } finally {
    pendingScoreSwitch.delete(pendingKey);
  }
}

interface GameScoreSelectInteraction {
  guildId: string | null;
  user: { id: string };
  customId?: string;
  values?: string[];
  isStringSelectMenu?(): boolean;
  reply(options: { content: string; flags: number }): Promise<unknown>;
  deferUpdate(): Promise<unknown>;
  followUp(options: { content: string; flags: number }): Promise<unknown>;
  editReply(options: {
    embeds?: GameEmbed[];
    components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[];
    files?: AttachmentBuilder[];
    /** Empty array clears attachments left over from a previous view. */
    attachments?: never[];
  }): Promise<unknown>;
}

/**
 * Handles the score formula dropdown (#1366 S3). Exported for tests;
 * the plugin wires it through `interactionCreate` next to the score
 * button handler.
 *
 * The score reply is public (#923), so anyone in the channel may
 * switch the formula — the same rule as the character buttons and
 * the ranking dropdowns. The custom id names the member whose
 * showcase this is plus the character on display; the re-read always
 * uses THAT member, and the new formula comes from the selected
 * value. The in-flight guard is shared with the character buttons
 * (same key), because both rebuild the same message.
 *
 * Failure handling follows the ranking dropdown: a failed re-read
 * leaves the public message untouched and tells only the presser
 * (ephemeral followUp). A failed card render is softer — the view
 * builder already degrades to the text view for the new formula.
 */
export async function handleGameAccountsScoreFormulaSelect(
  context: PluginRuntimeContext<GameAccountsConfig, unknown, PrismaClient>,
  interaction: GameScoreSelectInteraction | undefined,
  callApi: typeof callIvrmGameAccounts = callIvrmGameAccounts,
): Promise<void> {
  if (
    !interaction?.isStringSelectMenu?.() ||
    !interaction.customId?.startsWith(SCORE_FORMULA_CUSTOM_ID_PREFIX)
  )
    return;
  if (!interaction.guildId || interaction.guildId !== context.guildId) return;
  const parsed = parseScoreFormulaCustomId(interaction.customId);
  if (!parsed) return;
  if (context.config.enabled === false) {
    await interaction.reply({
      content: 'ゲームアカウント連携Pluginは現在無効です。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const rawFormula = interaction.values?.[0];
  if (!rawFormula || !isScoreFormula(rawFormula)) return;
  const formula: GameScoreFormula = rawFormula;
  const pendingKey = `${interaction.guildId}:${parsed.userId}`;
  if (pendingScoreSwitch.has(pendingKey)) {
    await interaction.reply({
      content: '表示を切り替え中です。完了するまでお待ちください。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  pendingScoreSwitch.add(pendingKey);
  try {
    await interaction.deferUpdate();
  } catch (error) {
    // The acknowledgement itself failed: there is no safe surface left
    // to report on, and the shared message must stay untouched.
    context.logger.error(
      { error: error instanceof Error ? error.name : 'UnknownError' },
      'Game accounts score formula switch acknowledgement failed',
    );
    pendingScoreSwitch.delete(pendingKey);
    return;
  }
  try {
    const result = await callApi(interaction.guildId, parsed.userId, {
      action: 'score',
      gameCode: parsed.gameCode,
    });
    if (result.status !== 'ok' || result.action !== 'score') {
      // A failed switch must not destroy the public view everyone is
      // looking at: leave the message as-is and tell only the presser.
      await interaction
        .followUp({
          content:
            result.status !== 'ok'
              ? 'スコアを取得できませんでした。少し待ってから再度お試しください。'
              : '処理できませんでした。少し待ってから再度お試しください。',
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => undefined);
      return;
    }
    const state = resolveScoreViewState(result, parsed.token);
    let scored = result;
    if (state.buildFormula !== 'auto') {
      const rescored = await rereadScoreForState(
        callApi,
        interaction.guildId,
        parsed.userId,
        parsed.gameCode,
        state.buildFormula,
      );
      if (rescored) scored = rescored;
    }
    const view = await buildScoreViewReply(
      interaction.guildId,
      parsed.userId,
      scored,
      parsed.characterId,
      formula,
      callApi,
      state,
      context.logger,
    );
    // When the new view has no PNG, `attachments: []` clears the
    // previous card (same pattern as the character buttons).
    // #1296 H-2: when the card fetch failed, keep the previous
    // card attachment (omit `attachments`) instead of clearing it
    // silently; the fallback embed notes the failure. A view with
    // no card for a legitimate reason still clears it.
    await interaction.editReply(
      view.files
        ? { embeds: view.embeds, components: view.components, files: view.files }
        : view.cardFailureReason
          ? { embeds: view.embeds, components: view.components }
          : { embeds: view.embeds, components: view.components, attachments: [] },
    );
  } catch (error) {
    context.logger.error(
      { error: error instanceof Error ? error.name : 'UnknownError' },
      'Game accounts score formula switch failed',
    );
    await interaction
      .followUp({
        content: '表示を切り替えられませんでした。少し待ってから再度お試しください。',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => undefined);
  } finally {
    pendingScoreSwitch.delete(pendingKey);
  }
}

/**
 * Shared switch flow for the #3385 S6 score controls (build
 * formula select, view/mode/build/headline buttons, profile
 * select). Mirrors the formula dropdown's contract: the shared
 * in-flight guard, the view owner named in the custom id (never
 * the presser), and failure leaves the public message untouched
 * with an ephemeral note to the presser only.
 */
async function switchScoreViewState(
  context: PluginRuntimeContext<GameAccountsConfig, unknown, PrismaClient>,
  interaction: GameScoreSelectInteraction & { isButton?: () => boolean },
  parsed: ScoreCustomIdParts,
  mutate: (state: ScoreViewState, result: ScoreResult) => ScoreViewState | null,
  callApi: typeof callIvrmGameAccounts,
  detailPage?: number,
): Promise<void> {
  if (!interaction.guildId || interaction.guildId !== context.guildId) return;
  if (context.config.enabled === false) {
    await interaction.reply({
      content: 'ゲームアカウント連携Pluginは現在無効です。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const pendingKey = `${interaction.guildId}:${parsed.userId}`;
  if (pendingScoreSwitch.has(pendingKey)) {
    await interaction.reply({
      content: '表示を切り替え中です。完了するまでお待ちください。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  pendingScoreSwitch.add(pendingKey);
  try {
    await interaction.deferUpdate();
  } catch (error) {
    context.logger.error(
      { error: error instanceof Error ? error.name : 'UnknownError' },
      'Game accounts score view switch acknowledgement failed',
    );
    pendingScoreSwitch.delete(pendingKey);
    return;
  }
  try {
    const plain = await callApi(interaction.guildId, parsed.userId, {
      action: 'score',
      gameCode: parsed.gameCode,
    });
    if (plain.status !== 'ok' || plain.action !== 'score') {
      await interaction
        .followUp({
          content: 'スコアを取得できませんでした。少し待ってから再度お試しください。',
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => undefined);
      return;
    }
    const current = resolveScoreViewState(plain, parsed.token);
    const next = mutate(current, plain);
    if (!next) {
      await interaction
        .followUp({
          content: 'その選択肢は現在利用できません。',
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => undefined);
      return;
    }
    let scored = plain;
    if (next.buildFormula !== 'auto') {
      const rescored = await rereadScoreForState(
        callApi,
        interaction.guildId,
        parsed.userId,
        parsed.gameCode,
        next.buildFormula,
      );
      if (rescored) scored = rescored;
    }
    const view = await buildScoreViewReply(
      interaction.guildId,
      parsed.userId,
      scored,
      parsed.characterId,
      parsed.formula,
      callApi,
      next,
      context.logger,
      detailPage ?? 0,
    );
    // #1296 H-2: when the card fetch failed, keep the previous
    // card attachment (omit `attachments`) instead of clearing it
    // silently; the fallback embed notes the failure. A view with
    // no card for a legitimate reason still clears it.
    await interaction.editReply(
      view.files
        ? { embeds: view.embeds, components: view.components, files: view.files }
        : view.cardFailureReason
          ? { embeds: view.embeds, components: view.components }
          : { embeds: view.embeds, components: view.components, attachments: [] },
    );
  } catch (error) {
    context.logger.error(
      { error: error instanceof Error ? error.name : 'UnknownError' },
      'Game accounts score view switch failed',
    );
    await interaction
      .followUp({
        content: '表示を切り替えられませんでした。少し待ってから再度お試しください。',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => undefined);
  } finally {
    pendingScoreSwitch.delete(pendingKey);
  }
}

/** Handles the build-score formula dropdown (#3385 S6). */
export async function handleGameAccountsScoreBuildSelect(
  context: PluginRuntimeContext<GameAccountsConfig, unknown, PrismaClient>,
  interaction: GameScoreSelectInteraction | undefined,
  callApi: typeof callIvrmGameAccounts = callIvrmGameAccounts,
): Promise<void> {
  if (
    !interaction?.isStringSelectMenu?.() ||
    !interaction.customId?.startsWith(SCORE_BUILD_CUSTOM_ID_PREFIX)
  )
    return;
  const parsed = parsePrefixedScoreCustomId(SCORE_BUILD_CUSTOM_ID_PREFIX, interaction.customId);
  if (!parsed) return;
  const value = interaction.values?.[0];
  if (!value) return;
  await switchScoreViewState(
    context,
    interaction,
    parsed,
    (state, result) =>
      isBuildScoreFormulaValue(result, value) ? { ...state, buildFormula: value } : null,
    callApi,
  );
}

/** Handles the target-profile dropdown in the detail view (#3385 S6). */
export async function handleGameAccountsScoreProfileSelect(
  context: PluginRuntimeContext<GameAccountsConfig, unknown, PrismaClient>,
  interaction: GameScoreSelectInteraction | undefined,
  callApi: typeof callIvrmGameAccounts = callIvrmGameAccounts,
): Promise<void> {
  if (
    !interaction?.isStringSelectMenu?.() ||
    !interaction.customId?.startsWith(SCORE_PROFILE_CUSTOM_ID_PREFIX)
  )
    return;
  const parsed = parsePrefixedScoreCustomId(SCORE_PROFILE_CUSTOM_ID_PREFIX, interaction.customId);
  if (!parsed) return;
  const value = interaction.values?.[0];
  if (!value) return;
  await switchScoreViewState(
    context,
    interaction,
    parsed,
    (state, result) => {
      const character = result.characters.find((entry) => entry.id === parsed.characterId);
      if (!character) return null;
      // #1302: the value carries the weapon condition, so the any /
      // signature variants of one build resolve to distinct indices.
      // Legacy values (`mode:buildId`, posted before #1302) resolve
      // fail-soft to the first profile of that build.
      const selection = resolveScoreProfileValue(character, value);
      if (!selection) return null;
      return { ...state, view: 'detail', mode: selection.mode, buildIndex: selection.index + 1 };
    },
    callApi,
  );
}

/** Handles the view / mode / build / headline toggle buttons (#3385 S6). */
export async function handleGameAccountsScoreViewButton(
  context: PluginRuntimeContext<GameAccountsConfig, unknown, PrismaClient>,
  interaction: (GameButtonInteraction & GameScoreSelectInteraction) | undefined,
  callApi: typeof callIvrmGameAccounts = callIvrmGameAccounts,
): Promise<void> {
  if (!interaction?.isButton?.() || !interaction.customId?.startsWith(SCORE_VIEW_CUSTOM_ID_PREFIX))
    return;
  const parsed = parseScoreViewCustomId(interaction.customId);
  if (!parsed) return;
  await switchScoreViewState(
    context,
    interaction,
    parsed,
    (state, result) => {
      const character = result.characters.find((entry) => entry.id === parsed.characterId);
      switch (parsed.kind) {
        case 'page':
          // #1305 S8-HERTA: paging changes only which detail page
          // is shown; every state axis (character, formula, mode,
          // build, weapon condition) is carried over untouched.
          return { ...state, view: 'detail' };
        case 'view':
          return { ...state, view: state.view === 'detail' ? 'card' : 'detail' };
        case 'mode':
          return {
            ...state,
            mode: state.mode === 'hard' ? 'normal' : 'hard',
            buildIndex: 0,
          };
        case 'headline':
          return { ...state, headline: state.headline === 'build' ? 'legacy' : 'build' };
        case 'build': {
          if (!character) return null;
          // #1302: cycle by full profile identity (build + weapon
          // condition), so any / signature variants are each visited
          // instead of the cycle bouncing between the same pair.
          const nextBuildIndex = nextScoreProfileBuildIndex(character, state);
          if (nextBuildIndex === null) return null;
          return { ...state, buildIndex: nextBuildIndex };
        }
      }
    },
    callApi,
    parsed.kind === 'page' ? parsed.pageIndex : undefined,
  );
}

/** The slice of an autocomplete interaction this plugin reads. */
export interface GameAutocompleteInteraction {
  guildId: string | null;
  user: { id: string };
  commandName?: string;
  options?: {
    getSubcommand?: () => string | null;
    getFocused?: (withValue?: boolean) => string | { name: string; value: string };
    getString?: (name: string) => string | null;
  };
  isAutocomplete?: () => boolean;
  respond(choices: { name: string; value: string }[]): Promise<unknown>;
}

/**
 * Autocomplete for /game score's formula option (#1305 S8-HERTA).
 * The catalogue lives behind the API (it differs per game and the
 * bot never duplicates formula names), so the handler reads the
 * invoker's own score response and filters its catalogue by the
 * focused text. Every failure — API error, timeout, unsupported
 * game, a respond that arrives too late — degrades to no (or only
 * guidance) choices and never throws: an autocomplete failure must
 * not break the command the member is still typing. An invalid
 * game/formula combination typed by hand is still rejected at
 * execution time by the score handler, never silently accepted.
 */
export async function handleGameAccountsScoreAutocomplete(
  context: PluginRuntimeContext<GameAccountsConfig, unknown, PrismaClient>,
  interaction: GameAutocompleteInteraction | undefined,
  callApi: typeof callIvrmGameAccounts = callIvrmGameAccounts,
): Promise<void> {
  if (!interaction?.isAutocomplete?.() || interaction.commandName !== 'game') return;
  if (!interaction.guildId || interaction.guildId !== context.guildId) return;
  const respond = async (choices: { name: string; value: string }[]): Promise<void> => {
    await interaction.respond(choices).catch(() => undefined);
  };
  if (context.config.enabled === false) {
    await respond([]);
    return;
  }
  let subcommand: string | null = null;
  let focusedName = '';
  let focusedValue = '';
  try {
    subcommand = interaction.options?.getSubcommand?.() ?? null;
    const focused = interaction.options?.getFocused?.(true);
    if (typeof focused === 'string') {
      focusedValue = focused;
    } else if (focused) {
      focusedName = focused.name;
      focusedValue = focused.value;
    }
  } catch {
    return;
  }
  if (subcommand !== 'score' || (focusedName !== '' && focusedName !== 'formula')) {
    await respond([]);
    return;
  }
  const gameCode = interaction.options?.getString?.('game') ?? null;
  if (!gameCode || !isShowcaseSupported(gameCode)) {
    // No game chosen yet (or a game without a showcase): never
    // invent formula choices — guidance only.
    await respond(buildScoreFormulaAutocompleteChoices(null, focusedValue));
    return;
  }
  try {
    const result = await callApi(interaction.guildId, interaction.user.id, {
      action: 'score',
      gameCode,
    });
    if (result.status !== 'ok' || result.action !== 'score') {
      await respond([]);
      return;
    }
    await respond(
      buildScoreFormulaAutocompleteChoices(result.buildScoreFormulas ?? [], focusedValue),
    );
  } catch {
    await respond([]);
  }
}

const RANKING_CUSTOM_ID_PREFIX = 'game-accounts:ranking:';

type RankingSelectKind = 'axis' | 'char' | 'formula' | 'slot';
const RANKING_SELECT_KINDS: readonly string[] = ['axis', 'char', 'formula', 'slot'];
const RANKING_AXES: readonly string[] = ['character', 'piece', 'formula'];
const RANKING_FORMULAS: readonly string[] = ['cv', 'rolls'];

interface GameSelectInteraction {
  guildId: string | null;
  user: { id: string };
  customId?: string;
  values?: string[];
  isStringSelectMenu?(): boolean;
  reply(options: { content: string; flags: number }): Promise<unknown>;
  deferUpdate(): Promise<unknown>;
  followUp(options: { content: string; flags: number }): Promise<unknown>;
  editReply(options: {
    embeds?: GameEmbed[];
    components: ActionRowBuilder<StringSelectMenuBuilder>[];
    files?: AttachmentBuilder[];
    /** Empty array clears attachments left over from a previous view. */
    attachments?: never[];
  }): Promise<unknown>;
}

/**
 * Ranking switches whose API calls are in flight, keyed by guild and the
 * view owner's user id (same pattern as the score switcher).
 */
const pendingRankingSwitch = new Set<string>();

/**
 * The custom id carries the selection dimensions that survive a switch:
 * the kind being changed, the view owner, the game, and the axis /
 * formula pair. The axis-specific filter (character / slot) is NOT
 * carried: each axis has exactly one filter kind, so switching the
 * axis resets the filter — and the formula too, since it only has
 * meaning under the formula axis. That keeps the id short and the
 * state unambiguous.
 */
function buildRankingCustomId(
  kind: RankingSelectKind,
  userId: string,
  gameCode: string,
  selection: RankingSelection,
) {
  return `${RANKING_CUSTOM_ID_PREFIX}${kind}:${userId}:${gameCode}:${selection.axis}:${selection.formula}`;
}

function parseRankingCustomId(customId: string): {
  kind: RankingSelectKind;
  userId: string;
  gameCode: string;
  axis: GameRankingAxis;
  formula: GameRankingFormula;
} | null {
  const parts = customId.slice(RANKING_CUSTOM_ID_PREFIX.length).split(':');
  if (parts.length !== 5) return null;
  const [kind, userId, gameCode, axis, formula] = parts as [string, string, string, string, string];
  if (!RANKING_SELECT_KINDS.includes(kind)) return null;
  if (!/^\d{17,20}$/.test(userId) || !isKnownGameCode(gameCode)) return null;
  if (!RANKING_AXES.includes(axis) || !RANKING_FORMULAS.includes(formula)) return null;
  return {
    kind: kind as RankingSelectKind,
    userId,
    gameCode,
    axis: axis as GameRankingAxis,
    formula: formula as GameRankingFormula,
  };
}

type RankingResult = Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'ranking' }>;

function rankingSelectRow(
  kind: RankingSelectKind,
  userId: string,
  result: RankingResult,
  selection: RankingSelection,
  placeholder: string,
  options: { value: string; label: string; description?: string }[],
  selectedValue: string,
): ActionRowBuilder<StringSelectMenuBuilder> {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(buildRankingCustomId(kind, userId, result.gameCode, selection))
    .setPlaceholder(placeholder)
    .addOptions(
      options.map((option) => {
        // Discord caps option labels and descriptions at 100 characters;
        // the values (ids and keys) stay untouched.
        const builder = new StringSelectMenuOptionBuilder()
          .setLabel(option.label.length > 100 ? `${option.label.slice(0, 99)}…` : option.label)
          .setValue(option.value === '' ? '__all__' : option.value)
          .setDefault(option.value === selectedValue);
        if (option.description)
          builder.setDescription(
            option.description.length > 100
              ? `${option.description.slice(0, 99)}…`
              : option.description,
          );
        return builder;
      }),
    );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

/**
 * The ranking view: the embed plus the dropdown rows (#1196 R3,
 * Kanata's request). Row 1 always switches the axis; row 2 is the
 * axis-specific filter (character / formula / slot). An empty option
 * value travels as "__all__" because Discord rejects empty values.
 */
export function buildRankingView(
  userId: string,
  result: RankingResult,
  selection: RankingSelection,
): {
  embeds: GameEmbed[];
  components: ActionRowBuilder<StringSelectMenuBuilder>[];
} {
  const components = [
    rankingSelectRow(
      'axis',
      userId,
      result,
      selection,
      'ランキングの種類',
      RANKING_AXIS_OPTIONS.map((option) => ({
        value: option.value,
        label: option.label,
        description: option.description,
      })),
      selection.axis,
    ),
  ];
  if (selection.axis === 'character' && result.availableCharacters.length > 0) {
    components.push(
      rankingSelectRow(
        'char',
        userId,
        result,
        selection,
        'キャラクターで絞り込み',
        rankingCharacterOptions(result),
        selection.characterId ?? '',
      ),
    );
  } else if (selection.axis === 'formula') {
    components.push(
      rankingSelectRow(
        'formula',
        userId,
        result,
        selection,
        '計算式',
        RANKING_FORMULA_OPTIONS.map((option) => ({
          value: option.value,
          label: option.label,
          description: option.description,
        })),
        selection.formula,
      ),
    );
  } else if (selection.axis === 'piece' && result.availableSlots.length > 0) {
    components.push(
      rankingSelectRow(
        'slot',
        userId,
        result,
        selection,
        '部位で絞り込み',
        rankingSlotOptions(result),
        selection.slot ?? '',
      ),
    );
  }
  return { embeds: [buildRankingEmbed(result, selection)], components };
}

export interface RankingViewReply {
  embeds: GameEmbed[];
  components: ActionRowBuilder<StringSelectMenuBuilder>[];
  files?: AttachmentBuilder[];
}

/**
 * Builds the ranking view with its image card (#1402 S3): the same
 * selection's ranking rendered as a PNG when the API renders one,
 * with the text embed and the dropdowns in both cases. Any card
 * failure (empty ranking, renderer down) silently degrades to the
 * text-only view; the dropdowns keep working so another selection
 * may still produce a card. Exported for tests; the command and the
 * select handler share it.
 */
export async function buildRankingViewReply(
  guildId: string,
  userId: string,
  result: RankingResult,
  selection: RankingSelection,
  callApi: typeof callIvrmGameAccounts = callIvrmGameAccounts,
  logger?: CardFailureLogger,
): Promise<RankingViewReply> {
  const view = buildRankingView(userId, result, selection);
  // #1296 H-2: ranking card failures are logged with their reason
  // too (they used to degrade silently like the score card). The
  // ranking-card-unavailable status (empty ranking, renderer
  // unavailable by design) stays a normal text-view case.
  let diagnostic: CardFailureDiagnostic | undefined;
  try {
    const cardInput = rankingCardRequestInput(result.gameCode, selection);
    const card = logger
      ? await callApi(guildId, userId, cardInput, undefined, (entry) => {
          diagnostic = entry;
        })
      : await callApi(guildId, userId, cardInput);
    if (card.status === 'ok' && card.action === 'ranking_card') {
      return {
        ...view,
        files: [new AttachmentBuilder(card.png, { name: 'ranking-card.png' })],
      };
    }
    if (card.status !== 'ranking-card-unavailable') {
      logCardFailure(
        logger,
        'ranking_card',
        result.gameCode,
        diagnostic?.reason ?? card.status,
        diagnostic,
      );
    }
  } catch {
    logCardFailure(logger, 'ranking_card', result.gameCode, 'request_exception', diagnostic);
  }
  return view;
}

export interface ProgressViewReply {
  content?: string;
  embeds: GameEmbed[];
  files?: AttachmentBuilder[];
}

/**
 * Builds the progress reply (#1010, #1079, #1089): for Genshin, Star
 * Rail or ZZZ with a stored snapshot, the reply is the generated
 * image card plus a short caption; every other case (no snapshot yet,
 * non-ok results) keeps the text embed. A card render failure
 * silently degrades to the text embed, exactly like the ranking card.
 * The invoker's Discord avatar URL (#1114) is forwarded to the card
 * renderers; null renders the cards without an avatar.
 * Exported for tests.
 */
export async function buildProgressViewReply(
  result: IvrmGameAccountsResult,
  renderCard: typeof renderGenshinProgressCard = renderGenshinProgressCard,
  renderStarRailCard: typeof renderStarRailProgressCard = renderStarRailProgressCard,
  renderZzzCard: typeof renderZzzProgressCard = renderZzzProgressCard,
  avatarUrl: string | null = null,
): Promise<ProgressViewReply> {
  if (result.status !== 'ok') {
    return { embeds: [buildGameAccountsErrorEmbed(result)] };
  }
  if (result.action !== 'progress') {
    return {
      embeds: [buildNoticeEmbed('処理できませんでした。少し待ってからお試しください。', 'error')],
    };
  }
  if (result.gameCode === 'genshin' && result.hasProgress && result.progress) {
    try {
      const png = await renderCard({
        snapshot: result.progress,
        uid: result.uid,
        fetchedAtLabel: formatJstDateTime(result.succeededAt ?? result.fetchedAt),
        avatarUrl,
      });
      return {
        content: `🗺️ ${gameName(result.gameCode)}の探索度`,
        embeds: [],
        files: [new AttachmentBuilder(png, { name: GENSHIN_PROGRESS_CARD_FILE_NAME })],
      };
    } catch {
      // A failed render is just the text view; never fail the progress reply.
    }
  }
  if (result.gameCode === 'starrail' && result.hasProgress && result.progress) {
    try {
      const png = await renderStarRailCard({
        snapshot: result.progress,
        uid: result.uid,
        fetchedAtLabel: formatJstDateTime(result.succeededAt ?? result.fetchedAt),
        avatarUrl,
      });
      return {
        content: `🗺️ ${gameName(result.gameCode)}の戦績`,
        embeds: [],
        files: [new AttachmentBuilder(png, { name: STARRAIL_PROGRESS_CARD_FILE_NAME })],
      };
    } catch {
      // A failed render is just the text view; never fail the progress reply.
    }
  }
  if (result.gameCode === 'zzz' && result.hasProgress && result.progress) {
    try {
      const png = await renderZzzCard({
        snapshot: result.progress,
        uid: result.uid,
        fetchedAtLabel: formatJstDateTime(result.succeededAt ?? result.fetchedAt),
        avatarUrl,
      });
      return {
        content: `🗺️ ${gameName(result.gameCode)}の戦績`,
        embeds: [],
        files: [new AttachmentBuilder(png, { name: ZZZ_PROGRESS_CARD_FILE_NAME })],
      };
    } catch {
      // A failed render is just the text view; never fail the progress reply.
    }
  }
  return { embeds: [buildProgressEmbed(result)] };
}

function nextRankingSelection(
  parsed: {
    kind: RankingSelectKind;
    axis: GameRankingAxis;
    formula: GameRankingFormula;
  },
  rawValue: string | undefined,
): RankingSelection | null {
  const value = rawValue === '__all__' ? '' : rawValue;
  if (value === undefined) return null;
  switch (parsed.kind) {
    case 'axis':
      if (!RANKING_AXES.includes(value)) return null;
      return {
        axis: value as GameRankingAxis,
        characterId: null,
        slot: null,
        // The formula only has meaning under the formula axis, so an
        // axis switch resets it together with the filter.
        formula: RANKING_DEFAULT_SELECTION.formula,
      };
    case 'char':
      if (value !== '' && !/^[A-Za-z0-9_-]{1,64}$/.test(value)) return null;
      return {
        axis: 'character',
        characterId: value === '' ? null : value,
        slot: null,
        formula: parsed.formula,
      };
    case 'formula':
      if (!RANKING_FORMULAS.includes(value)) return null;
      return {
        axis: 'formula',
        characterId: null,
        slot: null,
        formula: value as GameRankingFormula,
      };
    case 'slot':
      if (value !== '' && !/^[A-Za-z0-9_-]{1,64}$/.test(value)) return null;
      return {
        axis: 'piece',
        characterId: null,
        slot: value === '' ? null : value,
        formula: parsed.formula,
      };
  }
}

/**
 * Handles the ranking dropdowns. Exported for tests; the plugin wires
 * it through `interactionCreate` next to the button handlers.
 *
 * The ranking reply is public (#923), so anyone in the channel may
 * switch the view — the same rule as the score switcher buttons. The
 * custom id names the member who opened the ranking; the re-read
 * always uses THAT member as the viewer (their selfEntries are what
 * the message shows), so a presser can never surface their own data
 * through someone else's message.
 */
export async function handleGameAccountsRankingSelect(
  context: PluginRuntimeContext<GameAccountsConfig, unknown, PrismaClient>,
  interaction: GameSelectInteraction | undefined,
  callApi: typeof callIvrmGameAccounts = callIvrmGameAccounts,
): Promise<void> {
  if (
    !interaction?.isStringSelectMenu?.() ||
    !interaction.customId?.startsWith(RANKING_CUSTOM_ID_PREFIX)
  )
    return;
  if (!interaction.guildId || interaction.guildId !== context.guildId) return;
  const parsed = parseRankingCustomId(interaction.customId);
  if (!parsed) return;
  if (context.config.enabled === false) {
    await interaction.reply({
      content: 'ゲームアカウント連携Pluginは現在無効です。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const selection = nextRankingSelection(parsed, interaction.values?.[0]);
  if (!selection) return;
  const pendingKey = `${interaction.guildId}:${parsed.userId}`;
  if (pendingRankingSwitch.has(pendingKey)) {
    await interaction.reply({
      content: '表示を切り替え中です。完了するまでお待ちください。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  pendingRankingSwitch.add(pendingKey);
  try {
    await interaction.deferUpdate();
  } catch (error) {
    // The acknowledgement itself failed: there is no safe surface left
    // to report on, and the shared message must stay untouched.
    context.logger.error(
      { error: error instanceof Error ? error.name : 'UnknownError' },
      'Game accounts ranking switch acknowledgement failed',
    );
    pendingRankingSwitch.delete(pendingKey);
    return;
  }
  try {
    const result = await callApi(
      interaction.guildId,
      parsed.userId,
      rankingRequestInput(parsed.gameCode, selection),
    );
    if (result.status !== 'ok' || result.action !== 'ranking') {
      // A failed switch must not destroy the public view everyone is
      // looking at: leave the message as-is and tell only the presser.
      await interaction
        .followUp({
          content:
            result.status !== 'ok'
              ? 'ランキングを取得できませんでした。少し待ってから再度お試しください。'
              : '処理できませんでした。少し待ってから再度お試しください。',
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => undefined);
      return;
    }
    const view = await buildRankingViewReply(
      interaction.guildId,
      parsed.userId,
      result,
      selection,
      callApi,
      context.logger,
    );
    // When the new view has no PNG, `attachments: []` clears the
    // previous card (same pattern as the score switcher).
    await interaction.editReply(
      view.files
        ? { embeds: view.embeds, components: view.components, files: view.files }
        : { embeds: view.embeds, components: view.components, attachments: [] },
    );
  } catch (error) {
    context.logger.error(
      { error: error instanceof Error ? error.name : 'UnknownError' },
      'Game accounts ranking switch failed',
    );
    await interaction
      .followUp({
        content: '表示を切り替えられませんでした。少し待ってから再度お試しください。',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => undefined);
  } finally {
    pendingRankingSwitch.delete(pendingKey);
  }
}

/**
 * `/game gacha-import` (#1163): 実行者自身の祈願・調達履歴を
 * Bot API (gacha-import-api.ts) 経由でポータルへ取り込む。
 * 呼び出し側で ephemeral に deferReply 済み。
 *
 * 1リクエスト1タイトルが Bot API の契約なので、タイトル
 * 未指定 (原神＋ゼンレスゾーンゼロ) は順に呼び、途中経過を
 * editReply で出す。連携そのものの問題 (ポータル未登録・
 * HoYoLAB連携の未登録／期限切れ) はタイトル共通なので、
 * 最初のタイトルで判明したら残りは呼ばず専用案内に寄せる。
 * 期限切れの案内は、何が起きたか・何をすればいいか・
 * 再登録画面への直リンクの3点セットにする。
 */
async function handleGachaImport(
  interaction: ChatInputCommandInteraction,
  guildId: string,
  userId: string,
): Promise<void> {
  const config = resolveGachaImportApiConfig(process.env);
  if (!config) {
    await interaction.editReply(
      '祈願履歴の取り込みは現在利用できません。時間をおいてもう一度お試しください。',
    );
    return;
  }
  const selected = interaction.options.getString('game');
  const targets: GachaImportGameCode[] =
    selected === 'genshin' || selected === 'starrail' || selected === 'zzz'
      ? [selected]
      : ['genshin', 'zzz'];
  const results: GachaImportResult[] = [];
  for (const [index, gameCode] of targets.entries()) {
    if (targets.length > 1) {
      await interaction.editReply(
        index === 0
          ? `${GACHA_IMPORT_GAME_NAMES[gameCode]}の履歴を取り込んでいます…`
          : `${GACHA_IMPORT_GAME_NAMES[targets[index - 1]!]}が終わりました。${GACHA_IMPORT_GAME_NAMES[gameCode]}の履歴を取り込んでいます…`,
      );
    }
    const result = await fetchGachaImport(config, {
      discordUserId: userId,
      guildId,
      gameCode,
    });
    if (result.status === 'member_not_found' || result.status === 'credential_not_registered') {
      const message = buildGachaImportLinkMessage();
      await interaction.editReply({ embeds: message.embeds, components: message.components });
      return;
    }
    if (result.status === 'credential_expired') {
      const message = buildGachaImportRelinkMessage();
      await interaction.editReply({ embeds: message.embeds, components: message.components });
      return;
    }
    results.push(result);
  }
  const message = buildGachaImportSummaryEmbed(results);
  await interaction.editReply({ embeds: message.embeds, components: message.components });
}

export const gameAccountsPlugin = definePlugin<GameAccountsConfig, unknown, PrismaClient>({
  manifest: gameAccountsManifest,
  provideCommands(context) {
    return [
      {
        definition: gameAccountsManifest.commands[0]!,
        async execute(interaction: ChatInputCommandInteraction) {
          const guildId = interaction.guildId;
          if (!guildId || context.config.enabled === false) {
            await interaction.reply({
              content: 'サーバー内でゲームアカウント連携Pluginを有効にして利用してください。',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }
          const userId = interaction.user.id;
          const subcommand = interaction.options.getSubcommand();

          // Unlink is destructive, so it never calls the API from the slash
          // command itself: the confirmation button below performs it.
          if (subcommand === 'unlink') {
            const gameCode = interaction.options.getString('game', true);
            await interaction.reply({
              embeds: [buildUnlinkConfirmEmbed(gameCode)],
              components: [unlinkConfirmRow(userId, gameCode)],
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          const key = `${guildId}:${userId}`;
          if (inFlight.has(key)) {
            await interaction.reply({
              content: '前の処理が終わってから、もう一度お試しください。',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }
          inFlight.add(key);
          try {
            // link registers the member's own UID, so it stays between
            // the member and the bot. list / score / progress are
            // showcases meant to be seen, so they post publicly (#923).
            // gacha-import answers with the member's own import
            // results, so it stays ephemeral like link.
            await interaction.deferReply(
              subcommand === 'link' || subcommand === 'gacha-import'
                ? { flags: MessageFlags.Ephemeral }
                : {},
            );
            if (subcommand === 'gacha-import') {
              await handleGachaImport(interaction, guildId, userId);
              return;
            }
            if (subcommand === 'link') {
              const gameCode = interaction.options.getString('game', true);
              const uid = interaction.options.getString('uid', true);
              const result = await callIvrmGameAccounts(guildId, userId, {
                action: 'link',
                gameCode,
                uid,
              });
              await interaction.editReply({
                embeds: [
                  result.status !== 'ok'
                    ? buildGameAccountsErrorEmbed(result)
                    : result.action === 'link'
                      ? buildLinkSuccessEmbed(result)
                      : buildNoticeEmbed(
                          '処理できませんでした。少し待ってからお試しください。',
                          'error',
                        ),
                ],
              });
              return;
            }
            if (subcommand === 'list') {
              const result = await callIvrmGameAccounts(guildId, userId, { action: 'list' });
              await interaction.editReply({
                embeds: [
                  result.status !== 'ok'
                    ? buildGameAccountsErrorEmbed(result)
                    : result.action === 'list'
                      ? buildListEmbed(result)
                      : buildNoticeEmbed(
                          '処理できませんでした。少し待ってからお試しください。',
                          'error',
                        ),
                ],
              });
              return;
            }
            if (subcommand === 'score') {
              const gameCode = interaction.options.getString('game', true);
              if (!isShowcaseSupported(gameCode)) {
                await interaction.editReply({ embeds: [buildUnsupportedScoreEmbed(gameCode)] });
                return;
              }
              // #3385 S6: optional build-score start state. The
              // formula option is a catalogue ID (free text: the
              // catalogue differs per game), validated against
              // the catalogue in the first response; an unknown
              // ID is an error, never a silent fallback.
              const formulaOption = interaction.options.getString('formula');
              const viewOption = interaction.options.getString('view');
              const modeOption = interaction.options.getString('mode');
              const initialState: ScoreViewState = {
                ...SCORE_VIEW_DEFAULT_STATE,
                view: viewOption === 'detail' ? 'detail' : 'card',
                mode: modeOption === 'hard' ? 'hard' : 'normal',
                headline: formulaOption || viewOption || modeOption ? 'build' : 'legacy',
              };
              let result = await callIvrmGameAccounts(guildId, userId, {
                action: 'score',
                gameCode,
              });
              if (
                result.status === 'ok' &&
                result.action === 'score' &&
                formulaOption &&
                !isBuildScoreFormulaValue(result, formulaOption)
              ) {
                await interaction.editReply({
                  embeds: [
                    buildNoticeEmbed('指定された計算基準はそのゲームでは使えません。', 'error'),
                  ],
                });
                return;
              }
              if (
                result.status === 'ok' &&
                result.action === 'score' &&
                formulaOption &&
                formulaOption !== 'auto'
              ) {
                initialState.buildFormula = formulaOption;
                const rescored = await rereadScoreForState(
                  callIvrmGameAccounts,
                  guildId,
                  userId,
                  gameCode,
                  formulaOption,
                );
                if (rescored) result = rescored;
              }
              if (result.status !== 'ok') {
                await interaction.editReply({ embeds: [buildGameAccountsErrorEmbed(result)] });
                return;
              }
              if (result.action !== 'score') {
                await interaction.editReply({
                  embeds: [
                    buildNoticeEmbed(
                      '処理できませんでした。少し待ってからお試しください。',
                      'error',
                    ),
                  ],
                });
                return;
              }
              // One character at a time (#1147 S3c): the build-card PNG
              // when available, the single-character embed, and the
              // switcher buttons. Falls back to the classic embed when
              // no character carries a score. The formula starts at
              // the default; the dropdown in the view switches it
              // (#1366 S3).
              const view = await buildScoreViewReply(
                guildId,
                userId,
                result,
                undefined,
                SCORE_DEFAULT_FORMULA,
                callIvrmGameAccounts,
                initialState,
                context.logger,
              );
              await interaction.editReply(
                view.files
                  ? { embeds: view.embeds, components: view.components, files: view.files }
                  : { embeds: view.embeds, components: view.components },
              );
              return;
            }
            if (subcommand === 'ranking') {
              const gameCode = interaction.options.getString('game', true);
              const axisOption = interaction.options.getString('axis');
              const selection: RankingSelection = {
                ...RANKING_DEFAULT_SELECTION,
                axis: axisOption === 'piece' || axisOption === 'formula' ? axisOption : 'character',
              };
              const result = await callIvrmGameAccounts(
                guildId,
                userId,
                rankingRequestInput(gameCode, selection),
              );
              if (result.status !== 'ok') {
                await interaction.editReply({ embeds: [buildGameAccountsErrorEmbed(result)] });
                return;
              }
              if (result.action !== 'ranking') {
                await interaction.editReply({
                  embeds: [
                    buildNoticeEmbed(
                      '処理できませんでした。少し待ってからお試しください。',
                      'error',
                    ),
                  ],
                });
                return;
              }
              // Ranking as an image card (#1402 S3): the PNG when
              // available, the text embed and the dropdowns in both
              // cases. Falls back to the text view when the card
              // cannot be rendered.
              const view = await buildRankingViewReply(
                guildId,
                userId,
                result,
                selection,
                callIvrmGameAccounts,
                context.logger,
              );
              await interaction.editReply(view);
              return;
            }
            if (subcommand === 'progress') {
              const gameCode = interaction.options.getString('game', true);
              if (!isProgressSupported(gameCode)) {
                await interaction.editReply({ embeds: [buildUnsupportedProgressEmbed(gameCode)] });
                return;
              }
              const result = await callIvrmGameAccounts(guildId, userId, {
                action: 'progress',
                gameCode,
              });
              if (result.status === 'progress-unsupported') {
                await interaction.editReply({ embeds: [buildUnsupportedProgressEmbed(gameCode)] });
                return;
              }
              // The progress cards show the invoker's own Discord avatar
              // (#1114); resolving it must never fail the reply, so any
              // error degrades to no avatar.
              let avatarUrl: string | null = null;
              try {
                avatarUrl = interaction.user.displayAvatarURL({ extension: 'png', size: 128 });
              } catch {
                avatarUrl = null;
              }
              const view = await buildProgressViewReply(
                result,
                undefined,
                undefined,
                undefined,
                avatarUrl,
              );
              await interaction.editReply(
                view.files
                  ? { content: view.content, embeds: view.embeds, files: view.files }
                  : { embeds: view.embeds },
              );
              return;
            }
            await interaction.editReply('不明な操作です。');
          } catch (error) {
            // Never include UIDs or other member values in logs or error replies.
            context.logger.error(
              { error: error instanceof Error ? error.name : 'UnknownError' },
              'Game accounts command failed',
            );
            await interaction.editReply('処理できませんでした。少し待ってからお試しください。');
          } finally {
            inFlight.delete(key);
          }
        },
      },
    ];
  },
  provideEvents() {
    return [
      {
        event: 'interactionCreate',
        async handler(context, ...args) {
          const interaction = args[0] as GameButtonInteraction | undefined;
          await handleGameAccountsUnlinkButton(context, interaction);
          await handleGameAccountsScoreButton(context, interaction);
          await handleGameAccountsScoreFormulaSelect(
            context,
            args[0] as GameScoreSelectInteraction | undefined,
          );
          await handleGameAccountsScoreBuildSelect(
            context,
            args[0] as GameScoreSelectInteraction | undefined,
          );
          await handleGameAccountsScoreProfileSelect(
            context,
            args[0] as GameScoreSelectInteraction | undefined,
          );
          await handleGameAccountsScoreViewButton(
            context,
            args[0] as (GameButtonInteraction & GameScoreSelectInteraction) | undefined,
          );
          await handleGameAccountsScoreAutocomplete(
            context,
            args[0] as GameAutocompleteInteraction | undefined,
          );
          await handleGameAccountsRankingSelect(
            context,
            args[0] as GameSelectInteraction | undefined,
          );
        },
      },
    ] as PluginEventHandler<GameAccountsConfig, unknown, PrismaClient>[];
  },
});
