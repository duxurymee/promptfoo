import { stripVTControlCharacters } from 'util';

import { sanitizeObject } from '../util/sanitizer';

import type { EvaluationProgressEvent, EvaluationTaskEvent } from '../types/internal';

function formatProgressError(error: string): string {
  const sanitized = sanitizeObject(error, { sanitizeUrls: true });
  return stripVTControlCharacters(String(sanitized))
    .split(/\r?\n\s*at /, 1)[0]
    .replace(/\bBearer\s+[^\s,;"']+/gi, 'Bearer [REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

export function formatEvaluationProgressEvent(event: EvaluationProgressEvent): string {
  const details = [
    `[${event.completed}/${event.total}]`,
    ...(event.phase === 'update' ? ['UPDATE'] : []),
    event.status.toUpperCase(),
    `test=${event.testIndex + 1}`,
    `prompt=${event.promptIndex + 1}`,
    `score=${event.score}`,
    `${event.latencyMs}ms`,
    ...(event.startedAt ? [`started=${event.startedAt}`] : []),
    ...(event.attempt ? [`attempt=${event.attempt}/${event.maxAttempts}`] : []),
    ...(event.provisional ? ['(provisional)'] : []),
  ];
  if (event.error) {
    details.push(`error=${formatProgressError(event.error)}`);
  }
  return details.join(' ');
}

export function formatEvaluationTaskEvent(event: EvaluationTaskEvent): string {
  if (event.phase === 'wait') {
    return `[${event.completed}/${event.total}] WAIT at=${event.timestamp} wait=${event.waitMs}ms`;
  }
  return [
    `[${event.completed}/${event.total}]`,
    event.phase.toUpperCase(),
    `test=${event.testIndex + 1}`,
    `prompt=${event.promptIndex + 1}`,
    `attempt=${event.attempt}/${event.maxAttempts}`,
    `at=${event.timestamp}`,
    ...(event.startedAt ? [`started=${event.startedAt}`] : []),
    ...(event.stage ? [`stage=${event.stage}`] : []),
    ...(event.error ? [`error=${formatProgressError(event.error)}`] : []),
  ].join(' ');
}
