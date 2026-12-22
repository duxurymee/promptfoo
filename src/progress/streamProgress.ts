import { stripVTControlCharacters } from 'util';

import { sanitizeObject } from '../util/sanitizer';

import type { EvaluationProgressEvent } from '../types/internal';

export function formatEvaluationProgressEvent(event: EvaluationProgressEvent): string {
  const details = [
    `[${event.completed}/${event.total}]`,
    ...(event.phase === 'update' ? ['UPDATE'] : []),
    event.status.toUpperCase(),
    `test=${event.testIndex + 1}`,
    `prompt=${event.promptIndex + 1}`,
    `score=${event.score}`,
    `${event.latencyMs}ms`,
    ...(event.provisional ? ['(provisional)'] : []),
  ];
  if (event.error) {
    const sanitized = sanitizeObject(event.error, { sanitizeUrls: true });
    const message = stripVTControlCharacters(String(sanitized))
      .split(/\r?\n\s*at /, 1)[0]
      .replace(/\bBearer\s+[^\s,;"']+/gi, 'Bearer [REDACTED]')
      .replace(/\s+/g, ' ')
      .trim();
    details.push(`error=${message.slice(0, 500)}`);
  }
  return details.join(' ');
}
