import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ExternalGameSessionsGuard } from './external-game-sessions.guard';
import {
  ExternalGameSessionsService,
  type ExternalGameSessionEventInput,
} from './external-game-sessions.service';

/**
 * ivrm-web からの中継専用 API (#1245、契約は Epic ivrm-web#3282 の S2 と共有)。
 * POST /api/v1/external-game-sessions/events
 * body: { discordUserId, guildId, eventId, event: 'start'|'stop', game,
 *         occurredAt, source?, endReason? }
 * 認証は HMAC 署名 (external-game-sessions-auth.ts)。応答は
 * { ok, state: 'started'|'stopped'|'already', sessionId?, countedSeconds }。
 */
@Controller('external-game-sessions')
@UseGuards(ExternalGameSessionsGuard)
export class ExternalGameSessionsController {
  constructor(private readonly service: ExternalGameSessionsService) {}

  @Post('events')
  handleEvent(@Body() body: ExternalGameSessionEventInput) {
    return this.service.handleEvent(body ?? {});
  }
}
