import { randomUUID } from 'crypto';

import { expect, it, vi } from 'vitest';

import './setup';

import { evaluate } from '../../src/evaluator';
import Eval from '../../src/models/eval';
import { formatEvaluationProgressEvent } from '../../src/progress/streamProgress';
import { type ApiProvider, type TestSuite } from '../../src/types/index';
import { createDeferred } from '../util/utils';
import { toPrompt } from './helpers';
import { describeEvaluator } from './lifecycle';

describeEvaluator('streaming evaluation progress', () => {
  it('formats errors on one line and redacts credentials', () => {
    const line = formatEvaluationProgressEvent({
      completed: 2,
      total: 3,
      testIndex: 1,
      promptIndex: 0,
      status: 'error',
      score: 0,
      latencyMs: 42,
      phase: 'result',
      error: 'Request failed\nAuthorization: Bearer secret-token-value',
    });
    expect(line).toContain('[2/3] ERROR');
    expect(line).not.toContain('\n');
    expect(line).not.toContain('secret-token-value');
  });

  it('reports each outcome as it finishes, including errors and timeouts', async () => {
    const provider: ApiProvider = {
      id: () => 'stream-test',
      callApi: async (prompt, _context, options) => {
        if (prompt === 'error') {
          throw new Error('provider failed');
        }
        if (prompt === 'slow') {
          return new Promise((_, reject) => {
            options?.abortSignal?.addEventListener(
              'abort',
              () => reject(options.abortSignal?.reason),
              {
                once: true,
              },
            );
          });
        }
        return { output: prompt };
      },
    };
    const suite: TestSuite = {
      providers: [provider],
      prompts: [toPrompt('{{value}}')],
      tests: [
        { vars: { value: 'pass' } },
        { vars: { value: 'wrong' }, assert: [{ type: 'equals', value: 'expected' }] },
        { vars: { value: 'error' } },
        { vars: { value: 'slow' } },
        { vars: { value: 'last' } },
      ],
    };
    const record = await Eval.create({}, suite.prompts, { id: randomUUID() });
    const onProgressEvent = vi.fn();
    await evaluate(suite, record, { maxConcurrency: 1, timeoutMs: 100, onProgressEvent });
    expect(onProgressEvent.mock.calls.map(([event]) => event.status)).toEqual([
      'pass',
      'fail',
      'error',
      'timeout',
      'pass',
    ]);
    expect(onProgressEvent.mock.calls.map(([event]) => event.completed)).toEqual([1, 2, 3, 4, 5]);
    expect(onProgressEvent.mock.calls[2][0].error).toContain('provider failed');
    expect(onProgressEvent.mock.calls[3][0].error).toContain('timed out');
  });

  it('emits completed results while later work is still running', async () => {
    const firstResult = createDeferred<void>();
    const release = createDeferred<void>();
    const provider: ApiProvider = {
      id: () => 'stream-test',
      callApi: async (prompt) => {
        if (prompt === 'second') {
          await release.promise;
        }
        return { output: prompt };
      },
    };
    const suite: TestSuite = {
      providers: [provider],
      prompts: [toPrompt('{{value}}')],
      tests: [{ vars: { value: 'first' } }, { vars: { value: 'second' } }],
    };
    const record = await Eval.create({}, suite.prompts, { id: randomUUID() });
    const events: string[] = [];
    const pending = evaluate(suite, record, {
      maxConcurrency: 1,
      onProgressEvent: (event) => {
        events.push(event.status);
        firstResult.resolve();
      },
    });
    try {
      await firstResult.promise;
      expect(events).toEqual(['pass']);
    } finally {
      release.resolve();
      await pending;
    }
    expect(events).toEqual(['pass', 'pass']);
  });

  it('reports comparison results as provisional and emits their final updates', async () => {
    const provider: ApiProvider = {
      id: () => 'stream-test',
      callApi: async (prompt) => ({ output: prompt }),
    };
    const suite: TestSuite = {
      providers: [provider],
      prompts: [toPrompt('first'), toPrompt('second')],
      tests: [{ assert: [{ type: 'contains', value: 'first' }, { type: 'max-score' }] }],
    };
    const record = await Eval.create({}, suite.prompts, { id: randomUUID() });
    const onProgressEvent = vi.fn();
    await evaluate(suite, record, { maxConcurrency: 1, onProgressEvent });
    const events = onProgressEvent.mock.calls.map(([event]) => event);
    expect(events.filter((event) => event.phase === 'result')).toMatchObject([
      { provisional: true },
      { provisional: true },
    ]);
    expect(events.filter((event) => event.phase === 'update')).toHaveLength(2);
  });

  it('reports remaining results when the overall deadline is reached', async () => {
    const provider: ApiProvider = {
      id: () => 'stream-test',
      callApi: async (prompt, _context, options) => {
        if (prompt === 'slow') {
          return new Promise((_, reject) => {
            options?.abortSignal?.addEventListener(
              'abort',
              () => reject(options.abortSignal?.reason),
              {
                once: true,
              },
            );
          });
        }
        return { output: prompt };
      },
    };
    const suite: TestSuite = {
      providers: [provider],
      prompts: [toPrompt('{{value}}')],
      tests: ['first', 'slow', 'remaining'].map((value) => ({ vars: { value } })),
    };
    const record = await Eval.create({}, suite.prompts, { id: randomUUID() });
    const onProgressEvent = vi.fn();
    await evaluate(suite, record, {
      maxConcurrency: 1,
      timeoutMs: -1,
      maxEvalTimeMs: 100,
      onProgressEvent,
    });
    const events = onProgressEvent.mock.calls.map(([event]) => event);
    expect(events[0]).toMatchObject({ status: 'pass', testIndex: 0 });
    expect(events).toContainEqual(expect.objectContaining({ status: 'timeout', testIndex: 2 }));
  });
});
