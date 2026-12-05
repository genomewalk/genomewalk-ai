import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { verifyModelStream } from '../src/lib/model-download.ts';

const weights = { bytes: 6, sha256: createHash('sha256').update('abcdef').digest('hex') };

function transfer(pieces: string[], progress = (_percent: number) => {}) {
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const text of pieces) controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
  return new Response(source.pipeThrough(verifyModelStream(weights, progress))).text();
}

test('model verification streams the original bytes and reports progress across chunks', async () => {
  const updates: number[] = [];
  assert.equal(await transfer(['abc', 'def'], (n) => updates.push(n)), 'abcdef');
  assert.deepEqual(updates, [50, 100]);
});

test('incomplete, oversized and same-size corrupt model downloads cannot commit', async () => {
  await assert.rejects(transfer(['abc']), /verification/);
  await assert.rejects(transfer(['abcdef', 'g']), /expected model size/);
  await assert.rejects(transfer(['abcdeg']), /verification/);
});
