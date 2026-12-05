import { depKey } from '../libindex/deps';
import { ToolError, type Tool } from './types';

/** Asks the library index (the installed dependencies) whether a class, function or method exists, and its signatures. */
export const lookupTool: Tool = {
  readOnly: true,
  schema: {
    name: 'lookup',
    description:
      'Look up the installed libraries: whether a class, function, method or module exists, its signatures, or what a package contains. ' +
      'Query a path (io.reactivex.functions.BiFunction, io.reactivex.Observable.combineLatest, rand::thread_rng, strings.Builder, os.path.join) ' +
      'or words (combine two observables). Answers in milliseconds; use it instead of searching the filesystem for jars or sources.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        lang: { type: 'string', description: 'java, rust, go, python, javascript or cpp (optional)' },
      },
      required: ['query'],
    },
  },
  async run(args, ctx) {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query) throw new ToolError('query is required');
    if (!ctx.lib) throw new ToolError('The library index is not available in this run.');
    const lang = typeof args.lang === 'string' && args.lang.trim() ? args.lang.trim().toLowerCase().replace(/^(ts|typescript|js|node)$/, 'javascript').replace(/^(c\+\+)$/, 'cpp') : undefined;
    const first = await ctx.lib.query(query, lang);
    if (!first.miss) return first.text;
    // A miss about a dependency the repository declares but this environment lacks: offer to fetch its listing. The
    // question defaults to No, so a headless run (an eval) never touches the network; only a person's yes fetches.
    const dep = ctx.lib.fetchCandidate(query, lang);
    if (!dep) return first.text;
    const answer = await ctx.ask({
      kind: 'fetch_docs',
      summary:
        `\`${query}\` is not in the installed libraries. The repository declares ${dep.name}${dep.version ? ` ${dep.version}` : ''} (${dep.lang}), ` +
        'which is not installed here. Fetch its API listing (names and signatures only, nothing is installed or run) from its public registry?',
      tried: [`lookup ${query}`],
      options: ['No', 'Yes, fetch it'],
      default: 'No',
    });
    if (answer.auto || !/^yes/i.test(answer.choice ?? answer.text)) {
      // A person's no is remembered for this environment; an automatic default is not a decision.
      if (!answer.auto) ctx.lib.store.decline(depKey(dep));
      return first.text;
    }
    try {
      const got = await ctx.lib.fetchDep(dep);
      const again = await ctx.lib.query(query, lang);
      return `Fetched ${dep.name} ${got.version} (${got.added} names).\n${again.text}`;
    } catch (e) {
      return `${first.text}\n\nFetching ${dep.name} failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  },
};
