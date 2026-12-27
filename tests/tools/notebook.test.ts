import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { notebookEditTool, notebookReadTool } from '../../src/tools/notebook';
import { makeCtx } from '../helpers/ctx';

const NB = {
  cells: [
    { cell_type: 'markdown', id: 'm1', metadata: {}, source: ['# Title\n', 'text'] },
    {
      cell_type: 'code',
      id: 'c1',
      metadata: {},
      execution_count: 3,
      source: ['x = 1\n', 'print(x)'],
      outputs: [
        { output_type: 'stream', name: 'stdout', text: ['1\n'] },
        { output_type: 'display_data', data: { 'image/png': 'iVBOR' }, metadata: {} },
      ],
    },
    {
      cell_type: 'code',
      id: 'c2',
      metadata: {},
      execution_count: 4,
      source: '1/0',
      outputs: [{ output_type: 'error', ename: 'ZeroDivisionError', evalue: 'division by zero', traceback: ['\u001b[31mTraceback\u001b[0m'] }],
    },
  ],
  metadata: { kernelspec: { name: 'python3' } },
  nbformat: 4,
  nbformat_minor: 5,
};

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'parmanu-nb-'));
  writeFileSync(join(root, 'a.ipynb'), `${JSON.stringify(NB, null, 1)}\n`);
  return { root, ctx: makeCtx(root), nb: () => JSON.parse(readFileSync(join(root, 'a.ipynb'), 'utf8')) };
}

describe('notebook_read', () => {
  test('lists every cell with its source and outputs', async () => {
    const { ctx } = repo();
    expect(await notebookReadTool.run({ path: 'a.ipynb' }, ctx)).toBe(
      [
        'a.ipynb: 3 cells',
        '--- cell 0 [markdown] id=m1 ---\n# Title\ntext',
        '--- cell 1 [code] id=c1 In[3] ---\nx = 1\nprint(x)\n--- output ---\n1\n[image/png output]',
        '--- cell 2 [code] id=c2 In[4] ---\n1/0\n--- output ---\nZeroDivisionError: division by zero\nTraceback',
      ].join('\n\n'),
    );
  });

  test('one cell by id or number; refuses other files', async () => {
    const { ctx, root } = repo();
    expect(await notebookReadTool.run({ path: 'a.ipynb', cell_id: 'm1' }, ctx)).toBe('--- cell 0 [markdown] id=m1 ---\n# Title\ntext');
    expect(await notebookReadTool.run({ path: 'a.ipynb', cell_number: 2 }, ctx)).toStartWith('--- cell 2 [code] id=c2');
    await expect(notebookReadTool.run({ path: 'a.ipynb', cell_number: 9 }, ctx)).rejects.toThrow('cell_number must be 0 to 2');
    writeFileSync(join(root, 'b.txt'), 'x');
    await expect(notebookReadTool.run({ path: 'b.txt' }, ctx)).rejects.toThrow('not a notebook');
  });
});

describe('notebook_edit', () => {
  test('replace sets the source, clears outputs and keeps the indent', async () => {
    const { ctx, nb, root } = repo();
    expect(await notebookEditTool.run({ path: 'a.ipynb', cell_id: 'c1', new_source: 'x = 2\nprint(x)' }, ctx)).toBe('Replaced cell 1 of a.ipynb.');
    const c = nb().cells[1];
    expect(c.source).toEqual(['x = 2\n', 'print(x)']);
    expect(c.outputs).toEqual([]);
    expect(c.execution_count).toBeNull();
    expect(readFileSync(join(root, 'a.ipynb'), 'utf8')).toStartWith('{\n "cells": [\n  {\n');
    expect(ctx.edits).toEqual([{ path: 'a.ipynb', ok: true }]);
  });

  test('replace can turn code into markdown', async () => {
    const { ctx, nb } = repo();
    await notebookEditTool.run({ path: 'a.ipynb', cell_number: 2, new_source: 'note', cell_type: 'markdown' }, ctx);
    const c = nb().cells[2];
    expect(c.cell_type).toBe('markdown');
    expect('outputs' in c).toBe(false);
  });

  test('insert after a cell, or first; delete', async () => {
    const { ctx, nb } = repo();
    const msg = await notebookEditTool.run({ path: 'a.ipynb', cell_id: 'm1', new_source: 'y = 3', cell_type: 'code', edit_mode: 'insert' }, ctx);
    expect(msg).toMatch(/^Inserted code cell 1 \(id=[0-9a-f]{8}\) in a\.ipynb\.$/);
    expect(nb().cells[1]).toMatchObject({ cell_type: 'code', source: ['y = 3'], outputs: [], execution_count: null });
    await notebookEditTool.run({ path: 'a.ipynb', new_source: '# Top', cell_type: 'markdown', edit_mode: 'insert' }, ctx);
    expect(nb().cells[0].source).toEqual(['# Top']);
    expect(await notebookEditTool.run({ path: 'a.ipynb', cell_id: 'c2', edit_mode: 'delete' }, ctx)).toBe('Deleted cell 4 of a.ipynb.');
    expect(nb().cells.map((c: { id: string }) => c.id).includes('c2')).toBe(false);
  });

  test('asks for what it needs', async () => {
    const { ctx } = repo();
    await expect(notebookEditTool.run({ path: 'a.ipynb', cell_id: 'm1' }, ctx)).rejects.toThrow('new_source is required');
    await expect(notebookEditTool.run({ path: 'a.ipynb', new_source: 'x', edit_mode: 'insert' }, ctx)).rejects.toThrow('cell_type is required');
    await expect(notebookEditTool.run({ path: 'a.ipynb', cell_id: 'zz', new_source: 'x' }, ctx)).rejects.toThrow('no cell with id zz');
    await expect(notebookEditTool.run({ path: '../x.ipynb', cell_id: 'm1', new_source: 'x' }, ctx)).rejects.toThrow('outside the repository');
  });

  test('refuses a copied shortening note and leaves the notebook alone', async () => {
    const { ctx, nb } = repo();
    const before = JSON.stringify(nb());
    const run = notebookEditTool.run({ path: 'a.ipynb', cell_id: 'c2', new_source: 'x\n[... 40 characters elided by the harness ...]' }, ctx);
    await expect(run).rejects.toThrow('in full');
    expect(JSON.stringify(nb())).toBe(before);
  });
});
