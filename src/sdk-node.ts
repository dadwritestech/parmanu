/**
 * The SDK under Node: what `import ... from 'parmanu/sdk'` gives a Node program (scripts/release.ts bundles this file
 * into dist/sdk.js). The in-process session needs bun's runtime, so Node gets RpcClient, which drives `anu --mode rpc`.
 */
export { RpcClient, type RpcRunResult, type RpcTransport } from './sdk-rpc';

/** Under bun this builds a session in-process; under Node it cannot, and says what to use instead. */
export async function createSession(_options?: Record<string, unknown>): Promise<never> {
  throw new Error('createSession needs bun; from Node, use RpcClient');
}
