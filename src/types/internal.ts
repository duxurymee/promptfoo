import type { EventSource } from './eventSource';
import type { EvaluateOptions } from './index';
import type { TokenUsage } from './shared';

export interface EvaluationProgressEvent {
  completed: number;
  total: number;
  testIndex: number;
  promptIndex: number;
  status: 'pass' | 'fail' | 'error' | 'timeout';
  score: number;
  latencyMs: number;
  error?: string;
  phase: 'result' | 'update';
  provisional?: boolean;
}

/**
 * Internal orchestration metadata that should not be accepted from reusable
 * package callers. Process-lifecycle behavior keys off `eventSource`, so keep it
 * separate from the public `EvaluateOptions` surface.
 */
export type InternalEvaluateOptions = EvaluateOptions & {
  /** Receives completed results during evaluation. Used by the CLI progress reporter. */
  onProgressEvent?: (event: EvaluationProgressEvent) => void;
  eventSource?: EventSource;
  /** CLI-owned graceful pause; ordinary caller cancellation retains its error rows. */
  pauseSignal?: AbortSignal;
  /** CLI recovery reuses saved columns; this is neither configurable nor persisted. */
  restorePromptColumns?: boolean;
  generationEventId?: string;
  generationTokenUsage?: TokenUsage;
};
