import { randomUUID } from 'crypto';

import { expect, it, vi } from 'vitest';

import './setup';

import { evaluate } from '../../src/evaluator';
import Eval from '../../src/models/eval';
import { formatEvaluationTaskEvent } from '../../src/progress/streamProgress';
import { type ApiProvider, type TestSuite } from '../../src/types/index';
import { toPrompt } from './helpers';
import { describeEvaluator } from './lifecycle';

describeEvaluator('task retries and intervals', () => {
  it('reports the final provider error after exhausting retries', async () => {
    const callApi = vi.fn().mockResolvedValue({ error: 'Request failed: Bearer secret-token' });
    const suite: TestSuite = {
      providers: [{ id: () => 'task-test', callApi }],
      prompts: [toPrompt('question')],
      tests: [{}],
    };
    const record = await Eval.create({}, suite.prompts, { id: randomUUID() });
    const onTaskEvent = vi.fn();
    await evaluate(suite, record, { taskRetries: 2, cache: false, onTaskEvent });
    const summary = await record.toEvaluateSummary();
    expect(callApi).toHaveBeenCalledTimes(3);
    expect(summary.results).toHaveLength(1);
    expect(summary.results[0].success).toBe(false);
    const retry = onTaskEvent.mock.calls.find(([event]) => event.phase === 'retry')?.[0];
    const line = formatEvaluationTaskEvent(retry);
    expect(line).toContain('RETRY');
    expect(line).toContain('error=');
    expect(line).not.toContain('secret-token');
  });

  it('retries a failed assertion and persists only the final result', async () => {
    const callApi = vi
      .fn()
      .mockResolvedValueOnce({ output: 'wrong' })
      .mockResolvedValue({ output: 'right' });
    const provider: ApiProvider = { id: () => 'task-test', callApi };
    const suite: TestSuite = {
      providers: [provider],
      prompts: [toPrompt('question')],
      tests: [{ assert: [{ type: 'equals', value: 'right' }] }],
    };
    const record = await Eval.create({}, suite.prompts, { id: randomUUID() });
    const onTaskEvent = vi.fn();
    await evaluate(suite, record, { taskRetries: 1, cache: false, onTaskEvent });
    const summary = await record.toEvaluateSummary();
    expect(callApi).toHaveBeenCalledTimes(2);
    expect(summary.results).toHaveLength(1);
    expect(summary.results[0].success).toBe(true);
    expect(onTaskEvent.mock.calls.map(([event]) => event.phase)).toContain('retry');
  });

  it('waits between tasks outside the per-task timeout', async () => {
    const starts: number[] = [];
    const provider: ApiProvider = {
      id: () => 'task-test',
      callApi: async () => {
        starts.push(Date.now());
        return { output: 'ok' };
      },
    };
    const suite: TestSuite = {
      providers: [provider],
      prompts: [toPrompt('question')],
      tests: [{}, {}],
    };
    const record = await Eval.create({}, suite.prompts, { id: randomUUID() });
    const startedAt = Date.now();
    const onTaskEvent = vi.fn();
    await evaluate(suite, record, {
      taskIntervalMs: 150,
      timeoutMs: 100,
      cache: false,
      onTaskEvent,
    });
    const elapsedMs = Date.now() - startedAt;
    const summary = await record.toEvaluateSummary();
    expect(starts).toHaveLength(2);
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(140);
    expect(summary.stats).toMatchObject({ successes: 2, errors: 0 });
    expect(summary.stats.evaluationDurationMs).toBeLessThan(elapsedMs - 120);
    const wait = onTaskEvent.mock.calls.find(([event]) => event.phase === 'wait')?.[0];
    expect(wait).toEqual({
      phase: 'wait',
      timestamp: expect.any(String),
      completed: 1,
      total: 2,
      waitMs: expect.any(Number),
    });
    expect(formatEvaluationTaskEvent(wait)).toMatch(/^\[1\/2\] WAIT at=\S+ wait=\d+ms$/);
  });

  it('retries a timed out attempt without persisting the stale result', async () => {
    const callApi = vi
      .fn()
      .mockImplementationOnce(
        async (_prompt, _context, options) =>
          new Promise((_, reject) => {
            options.abortSignal.addEventListener(
              'abort',
              () => reject(options.abortSignal.reason),
              { once: true },
            );
          }),
      )
      .mockResolvedValue({ output: 'ok' });
    const suite: TestSuite = {
      providers: [{ id: () => 'task-test', callApi }],
      prompts: [toPrompt('question')],
      tests: [{}],
    };
    const record = await Eval.create({}, suite.prompts, { id: randomUUID() });
    const onTaskEvent = vi.fn();
    await evaluate(suite, record, { taskRetries: 1, timeoutMs: 100, cache: false, onTaskEvent });
    const summary = await record.toEvaluateSummary();
    expect(callApi).toHaveBeenCalledTimes(2);
    expect(summary.results).toHaveLength(1);
    expect(summary.results[0].success).toBe(true);
    expect(onTaskEvent.mock.calls).toContainEqual([
      expect.objectContaining({ phase: 'retry', error: expect.stringContaining('timed out') }),
    ]);
    expect(onTaskEvent.mock.calls).toContainEqual([
      expect.objectContaining({ phase: 'stage', stage: 'provider' }),
    ]);
    expect(onTaskEvent.mock.calls).toContainEqual([
      expect.objectContaining({ phase: 'stage', stage: 'grading' }),
    ]);
  });

  it('cancels the interval when the evaluation deadline is reached', async () => {
    const callApi = vi.fn().mockResolvedValue({ output: 'ok' });
    const suite: TestSuite = {
      providers: [{ id: () => 'task-test', callApi }],
      prompts: [toPrompt('question')],
      tests: [{}, {}],
    };
    const record = await Eval.create({}, suite.prompts, { id: randomUUID() });
    const onTaskEvent = vi.fn();
    await evaluate(suite, record, {
      taskIntervalMs: 500,
      maxEvalTimeMs: 100,
      cache: false,
      onTaskEvent,
    });
    expect(callApi).toHaveBeenCalledTimes(1);
    expect(onTaskEvent.mock.calls).toContainEqual([expect.objectContaining({ phase: 'wait' })]);
  });
});
