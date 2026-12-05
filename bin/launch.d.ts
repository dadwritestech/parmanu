export function hostKey(platform: string, arch: string, musl: boolean): string;
export function isMusl(): boolean;
export function packageFor(key: string): string | null;
export function missingMessage(key: string): string;
export function findBinary(key: string, from?: string): string | null;
export function run(args?: string[]): Promise<number>;