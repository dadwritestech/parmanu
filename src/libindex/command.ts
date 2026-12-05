import type { Ledger } from '../ledger/ledger';
import { LibIndex } from './index';

export const LIBINDEX_USAGE = 'Usage: anu libindex build|status|clear   (the library index for this project)';

export interface LibIndexIO {
  out(s: string): void;
  err(s: string): void;
  env: Record<string, string | undefined>;
  root: string;
}

type Open = typeof LibIndex.open;

/** One line per language: how many names it has, or that it is not built yet. */
function status(lib: LibIndex): string[] {
  return [
    `Index: ${lib.store.path}`,
    ...lib.langs.map((l) => (lib.isWarm(l) ? `  ${l}: ${lib.store.count(l)} names` : `  ${l}: not built (anu libindex build)`)),
  ];
}

/**
 * `anu libindex build|status|clear`. Build lists the installed libraries' names now instead of during the first
 * run; clear empties this environment's index so the next build starts over. `open` is replaced in tests.
 */
export async function libindexMain(args: string[], io: LibIndexIO, open: Open = LibIndex.open): Promise<number> {
  const sub = args[0];
  if (sub !== 'build' && sub !== 'status' && sub !== 'clear') {
    io.err(LIBINDEX_USAGE);
    return 1;
  }
  if (io.env.ANU_LIBINDEX === '0') {
    io.err('The library index is off (ANU_LIBINDEX=0).');
    return 1;
  }
  let failed = false;
  // The index reports progress through ledger records; here they become lines on the screen.
  const ledger = {
    append(t: string, d: Record<string, unknown>) {
      if (t === 'libindex_warm') io.out(`  ✓ ${d.lang}: ${d.symbols} names in ${Math.round(Number(d.ms) / 100) / 10}s`);
      if (t === 'libindex_error') {
        failed = true;
        io.err(`  ✗ ${d.lang ?? ''} ${d.stage}: ${d.message}`);
      }
    },
  } as unknown as Ledger;
  const lib = await open(io.root, { ledger, env: io.env });
  if (!lib) {
    io.err(failed ? 'Could not open the library index.' : 'No language in this project has a library index (Java, Rust, Go, Python, JavaScript, C++).');
    return 1;
  }
  try {
    if (sub === 'status') {
      io.out(status(lib).join('\n'));
      return 0;
    }
    if (sub === 'clear') {
      lib.store.clear();
      io.out(`Cleared ${lib.store.path}`);
      return 0;
    }
    const todo = lib.langs.filter((l) => !lib.isWarm(l));
    if (!todo.length) io.out('Already built. anu libindex clear, then build, starts over.');
    else io.out(`Building the library index for ${todo.join(', ')} …`);
    await lib.warm();
    io.out(status(lib).join('\n'));
    return failed ? 1 : 0;
  } finally {
    lib.close();
  }
}
