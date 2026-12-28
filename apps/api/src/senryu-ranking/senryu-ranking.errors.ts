import { HttpException, HttpStatus } from '@nestjs/common';

export type SenryuRankingErrorCode =
  'unauthorized' | 'validation_failed' | 'snapshot_not_found' | 'senryu_ranking_unavailable';

export class SenryuRankingError extends HttpException {
  constructor(status: HttpStatus, code: SenryuRankingErrorCode, message: string) {
    super({ status: 'error', code, message }, status);
  }
}

export function unauthorizedError(): SenryuRankingError {
  return new SenryuRankingError(HttpStatus.UNAUTHORIZED, 'unauthorized', '認証に失敗しました');
}

export function unavailableError(): SenryuRankingError {
  return new SenryuRankingError(
    HttpStatus.SERVICE_UNAVAILABLE,
    'senryu_ranking_unavailable',
    '川柳ランキング投影 API は現在利用できません',
  );
}

export function validationError(message: string): SenryuRankingError {
  return new SenryuRankingError(HttpStatus.BAD_REQUEST, 'validation_failed', message);
}

/**
 * published スナップショットが無い。月次ハイライト側はこの 404 を
 * 「川柳の節を出さない」判定に使う (未確定の期間は draft であっても
 * 返さない)。
 */
export function snapshotNotFoundError(): SenryuRankingError {
  return new SenryuRankingError(
    HttpStatus.NOT_FOUND,
    'snapshot_not_found',
    '公開済みの川柳ランキングスナップショットが見つかりません',
  );
}
