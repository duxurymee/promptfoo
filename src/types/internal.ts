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
  startedAt?: string;
  attempt?: number;
  maxAttempts?: number;
}

export type EvaluationTaskEvent = {
  timestamp: string;
  completed: number;
  total: number;
} & (
  | { phase: 'wait'; waitMs: number }
  | {
      phase: 'start' | 'stage' | 'retry';
      startedAt?: string;
      testIndex: number;
      promptIndex: number;
      attempt: number;
      maxAttempts: number;
      stage?: 'beforeEach' | 'provider' | 'grading';
      error?: string;
    }
);

/**
 * Internal orchestration metadata that should not be accepted from reusable
 * package callers. Process-lifecycle behavior keys off `eventSource`, so keep it
 * separate from the public `EvaluateOptions` surface.
 */
export type InternalEvaluateOptions = EvaluateOptions & {
  /** Receives completed results during evaluation. Used by the CLI progress reporter. */
  onProgressEvent?: (event: EvaluationProgressEvent) => void;
  onTaskEvent?: (event: EvaluationTaskEvent) => void;
  taskRetries?: number;
  taskIntervalMs?: number;
  eventSource?: EventSource;
  /** CLI-owned graceful pause; ordinary caller cancellation retains its error rows. */
  pauseSignal?: AbortSignal;
  /** CLI recovery reuses saved columns; this is neither configurable nor persisted. */
  restorePromptColumns?: boolean;
  generationEventId?: string;
  generationTokenUsage?: TokenUsage;
};
