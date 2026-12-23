import type { PluginManifest } from '@herta/shared';

/** HenrikDev APIが受け付けるregion値。platform(pc/console)は常にpc固定とする(v1ではコンソール非対応)。 */
export const VALORANT_REGIONS = ['eu', 'na', 'ap', 'kr', 'latam', 'br'] as const;
export type ValorantRegion = (typeof VALORANT_REGIONS)[number];

/**
 * Riot Games公式Agent一覧（2026-10-29 / Patch 13.09、Hushまで）。
 * 選択候補の正本。新Agent追加時はこのリストを更新する。
 */
export const VALORANT_AGENTS = [
  'Astra',
  'Breach',
  'Brimstone',
  'Chamber',
  'Clove',
  'Cypher',
  'Deadlock',
  'Fade',
  'Gekko',
  'Harbor',
  'Hush',
  'Iso',
  'Jett',
  'KAY/O',
  'Killjoy',
  'Miks',
  'Neon',
  'Omen',
  'Phoenix',
  'Raze',
  'Reyna',
  'Sage',
  'Skye',
  'Sova',
  'Tejo',
  'Veto',
  'Viper',
  'Vyse',
  'Waylay',
  'Yoru',
] as const;
export type ValorantAgent = (typeof VALORANT_AGENTS)[number];

/** Riot-defined agent classes; independent of Herta's tactical lineup ordering. */
export type ValorantAgentRole = 'DUELIST' | 'CONTROLLER' | 'INITIATOR' | 'SENTINEL';
export const VALORANT_AGENT_ROLES: Record<ValorantAgent, ValorantAgentRole> = {
  Astra: 'CONTROLLER',
  Breach: 'INITIATOR',
  Brimstone: 'CONTROLLER',
  Chamber: 'SENTINEL',
  Clove: 'CONTROLLER',
  Cypher: 'SENTINEL',
  Deadlock: 'SENTINEL',
  Fade: 'INITIATOR',
  Gekko: 'INITIATOR',
  Harbor: 'CONTROLLER',
  Hush: 'DUELIST',
  Iso: 'DUELIST',
  Jett: 'DUELIST',
  'KAY/O': 'INITIATOR',
  Killjoy: 'SENTINEL',
  Miks: 'CONTROLLER',
  Neon: 'DUELIST',
  Omen: 'CONTROLLER',
  Phoenix: 'DUELIST',
  Raze: 'DUELIST',
  Reyna: 'DUELIST',
  Sage: 'SENTINEL',
  Skye: 'INITIATOR',
  Sova: 'INITIATOR',
  Tejo: 'INITIATOR',
  Veto: 'SENTINEL',
  Viper: 'CONTROLLER',
  Vyse: 'SENTINEL',
  Waylay: 'DUELIST',
  Yoru: 'DUELIST',
};
const roleById = new Map<string, ValorantAgentRole>(
  VALORANT_AGENTS.map((agent): [string, ValorantAgentRole] => [
    agent.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    VALORANT_AGENT_ROLES[agent],
  ]),
);

/** Unknown/custom/legacy agent IDs must never be guessed into a role. */
export function valorantRoleForAgentId(agentId: string): ValorantAgentRole | 'UNKNOWN' {
  return roleById.get(agentId) ?? 'UNKNOWN';
}

// Names only, verified against Riot's Japanese agents page. No remote API or artwork dependency.
const JAPANESE_AGENT_NAMES = [
  'アストラ',
  'ブリーチ',
  'ブリムストーン',
  'チェンバー',
  'クローヴ',
  'サイファー',
  'デッドロック',
  'フェイド',
  'ゲッコー',
  'ハーバー',
  'ハッシュ',
  'アイソ',
  'ジェット',
  'KAY/O',
  'キルジョイ',
  'ミクス',
  'ネオン',
  'オーメン',
  'フェニックス',
  'レイズ',
  'レイナ',
  'セージ',
  'スカイ',
  'ソーヴァ',
  'テホ',
  'ヴィトー',
  'ヴァイパー',
  'ヴァイス',
  'ウェイレイ',
  'ヨル',
];

/** Missing legacy selection means default-all; explicit empty/invalid lists fail closed. */
export function legacyValorantAgents(value: unknown): string[] {
  if (value === undefined) return [...VALORANT_AGENTS];
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (agent): agent is ValorantAgent =>
          typeof agent === 'string' && (VALORANT_AGENTS as readonly string[]).includes(agent),
      ),
    ),
  ];
}

export function defaultValorantAgents(legacySelection?: unknown) {
  const selected = new Set(legacyValorantAgents(legacySelection));
  return VALORANT_AGENTS.map((agentName, index) => ({
    agentId: agentName.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    agentName,
    displayName: JAPANESE_AGENT_NAMES[index]!,
    enabled: selected.has(agentName),
  }));
}

const VALORANT_REGION_CHOICES = [
  { name: 'Europe (eu)', value: 'eu' },
  { name: 'North America (na)', value: 'na' },
  { name: 'Asia Pacific (ap)', value: 'ap' },
  { name: 'Korea (kr)', value: 'kr' },
  { name: 'Latin America (latam)', value: 'latam' },
  { name: 'Brazil (br)', value: 'br' },
];

export const valorantManifest: PluginManifest = {
  id: 'valorant',
  name: 'Valorant',
  version: '1.5.0',
  description: 'Riot ID連携・戦績確認と、参加ボタン方式のエージェント抽選ができるPluginです',
  author: { name: 'Herta' },
  category: 'fun',
  permissions: [],
  dependencies: [],
  configSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      enabled: {
        type: 'boolean',
        title: 'Valorant戦績確認を有効化する',
        default: true,
        'x-herta-ui': {
          section: '基本設定',
          help: 'HenrikDev APIのAPI Key(環境変数)が未設定の場合、有効化していても戦績確認は利用できません。',
        },
      },
      maxParticipants: {
        type: 'integer',
        title: '抽選の最大参加人数',
        minimum: 1,
        maximum: 5,
        default: 5,
      },
      sessionDurationMinutes: {
        type: 'integer',
        title: '参加募集の期限（分）',
        minimum: 5,
        maximum: 180,
        default: 30,
      },
      enabledAgents: {
        type: 'array',
        title: 'ランダム抽選対象エージェント',
        description:
          '初期登録前の抽選候補。エージェント管理画面で初期登録後はGuild別データを使用します。',
        uniqueItems: true,
        minItems: 0,
        maxItems: VALORANT_AGENTS.length,
        items: { type: 'string', enum: [...VALORANT_AGENTS] },
        default: [...VALORANT_AGENTS],
        'x-herta-ui': {
          section: 'エージェント',
          help: '初期登録前のみ使用する互換設定です。初期登録後の追加・編集・無効化・削除はエージェント管理画面で行います。',
        },
      },
      trollGachaEnabled: {
        type: 'boolean',
        title: 'トロールガチャ (縛り) 合流を有効化する',
        default: false,
        'x-herta-ui': {
          section: 'トロールガチャ',
          help: '抽選結果へ縛りを合流します。ivrm-web側のBot APIと環境変数 HERTA_TROLL_BOT_SECRET が未設定の間は、有効化しても縛りは付きません (抽選自体は通常どおり動作します)。',
        },
      },
      trollCount: {
        type: 'integer',
        title: '縛りを割り当てる人数',
        minimum: 1,
        maximum: 5,
        default: 2,
        'x-herta-ui': { section: 'トロールガチャ' },
      },
      trollRarityFilter: {
        type: 'string',
        title: '縛りのレアリティフィルター',
        enum: ['all', 'rare_plus', 'super_rare_plus'],
        default: 'all',
        'x-herta-ui': {
          section: 'トロールガチャ',
          help: 'all=すべて / rare_plus=レア以上のみ / super_rare_plus=スーパーレア以上のみ。確率は残りで再正規化されます。',
        },
      },
      trollCategories: {
        type: 'array',
        title: '縛りの対象カテゴリ',
        uniqueItems: true,
        minItems: 1,
        maxItems: 4,
        items: { type: 'string', enum: ['troll', 'punishment', 'settings', 'custom'] },
        default: ['troll', 'punishment', 'settings', 'custom'],
        'x-herta-ui': { section: 'トロールガチャ' },
      },
      trollWerewolfEnabled: {
        type: 'boolean',
        title: '人狼モードを有効化する',
        default: false,
        'x-herta-ui': {
          section: 'トロールガチャ',
          help: '通常の縛り合流とは独立した有効化スイッチです。有効化しても、ivrm-web側のBot APIと環境変数 HERTA_TROLL_BOT_SECRET が未設定の間は人狼を開始できません (開始は fail-closed で保留されます)。',
        },
      },
      storeNotificationThreadId: {
        type: 'string',
        title: 'ストア通知の投稿先スレッドID',
        default: '',
        'x-herta-ui': {
          section: 'ストア通知',
          help: '毎朝のストア通知（メンバーが /valorant notify またはポータルで設定）を投稿するスレッドのID。空欄の間は投稿しません。モードAでは本人のストアがスレッド参加者全員に見えるため、通知専用のスレッドを指定してください。ivrm-web側のBot APIと環境変数 HERTA_TROLL_BOT_SECRET が未設定の間は投稿できません。',
        },
      },
    },
    required: ['enabled'],
  },
  events: [],
  commands: [
    {
      name: 'valorant',
      description: 'VALORANTの戦績確認・Riot ID連携・ストア連携・エージェント抽選',
      subcommands: [
        {
          name: 'random',
          description: '参加募集または@指定メンバーで抽選（結果から再抽選可能）',
          options: [
            {
              name: 'map',
              description: '指定するとマップ別の実戦向け構成候補から抽選',
              type: 'string',
              choices: [
                { name: 'アセント', value: 'Ascent' },
                { name: 'バインド', value: 'Bind' },
                { name: 'ヘイヴン', value: 'Haven' },
                { name: 'スプリット', value: 'Split' },
                { name: 'アイスボックス', value: 'Icebox' },
                { name: 'ブリーズ', value: 'Breeze' },
                { name: 'フラクチャー', value: 'Fracture' },
                { name: 'パール', value: 'Pearl' },
                { name: 'ロータス', value: 'Lotus' },
                { name: 'サンセット', value: 'Sunset' },
                { name: 'アビス', value: 'Abyss' },
                { name: 'カロード', value: 'Corrode' },
                { name: 'SUMMIT', value: 'Summit' },
              ],
            },
            {
              name: 'vc_auto_join',
              description: '募集型のみ：対象VCへの入室者を自動で参加登録する',
              type: 'boolean',
            },
            ...Array.from({ length: 5 }, (_, index) => ({
              name: `member${index + 1}`,
              description:
                index === 0
                  ? '指定すると募集を省略して即時抽選（@メンバー・最大5人）'
                  : `抽選に追加する@メンバー（${index + 1}人目）`,
              type: 'user' as const,
            })),
          ],
        },
        {
          name: 'werewolf',
          description: '人狼モードの部屋を作成（1人だけ秘密の縛りを持ち、投票で当てる）',
          options: [
            {
              name: 'vc_auto_join',
              description: '対象VCへの入室者を自動で参加登録する',
              type: 'boolean',
            },
          ],
        },
        {
          name: 'link',
          description: 'あなたのDiscordアカウントへRiot IDを連携します',
          options: [
            {
              name: 'riot_id',
              description: 'Riot ID。Name#Tagの形式で入力します（例: Player#JP1）',
              type: 'string',
              required: true,
            },
            {
              name: 'region',
              description: 'プレイ地域',
              type: 'string',
              required: true,
              choices: VALORANT_REGION_CHOICES,
            },
          ],
        },
        {
          name: 'unlink',
          description: '連携済みのRiot IDを解除します',
        },
        {
          name: 'myid',
          description: '連携済みのRiot IDを確認します',
        },
        {
          name: 'picks',
          description: 'Hertaの抽選Agent・Role集計（本人／管理者のみGuild全体）',
          options: [
            {
              name: 'scope',
              description: '集計対象（Guild全体はサーバー管理権限が必要）',
              type: 'string',
              choices: [
                { name: '自分の抽選履歴', value: 'self' },
                { name: 'このサーバー全体（管理者）', value: 'guild' },
              ],
            },
          ],
        },
        {
          name: 'stats',
          description: 'VALORANTの現在のランク・RRを表示します',
          options: [
            {
              name: 'user',
              description: '確認するDiscordユーザー（省略時は自分）',
              type: 'user',
            },
            {
              name: 'riot_id',
              description: '未連携のRiot IDを直接指定する場合（Name#Tag形式）',
              type: 'string',
            },
            {
              name: 'region',
              description: 'riot_id指定時は必須のプレイ地域',
              type: 'string',
              choices: VALORANT_REGION_CHOICES,
            },
          ],
        },
        {
          name: 'store',
          description: 'VALORANTストア連携（デイリー／ナイトマーケット）の入口を案内します',
        },
        {
          name: 'login',
          description: 'Riotモバイルの承認でVALORANTストア連携をします（スマホのみでも可）',
        },
        {
          name: 'daily',
          description: '今日のデイリーストアとフィーチャードバンドルを表示します（要ストア連携）',
        },
        {
          name: 'nightmarket',
          description: '開催中のナイトマーケットを表示します（要ストア連携）',
        },
        {
          name: 'wallet',
          description: 'VALORANTポイントなどの残高を表示します（要ストア連携）',
        },
        {
          name: 'ranking',
          description: 'VALORANTコミュニティランキングを表示します（連携メンバーが対象）',
          options: [
            {
              name: 'metric',
              description: 'ランキングの指標（省略時はデータのある先頭の指標）',
              type: 'string',
              choices: [
                { name: 'キル数', value: 'valorant_kills' },
                { name: '勝率', value: 'valorant_winrate' },
                { name: 'アシスト数', value: 'valorant_assists' },
                { name: 'マッチ数', value: 'valorant_matches' },
                { name: '連勝数', value: 'valorant_win_streak' },
              ],
            },
            {
              name: 'period',
              description: '集計期間（省略時は過去90日）',
              type: 'integer',
              choices: [
                { name: '過去30日', value: 30 },
                { name: '過去90日', value: 90 },
                { name: '過去365日', value: 365 },
              ],
            },
          ],
        },
        {
          name: 'notify',
          description: '毎朝のストア通知の設定を確認・変更します',
        },
      ],
    },
  ],
};
