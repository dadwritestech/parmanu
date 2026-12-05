import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

function put(root: string, files: Record<string, string>): void {
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
}

const meta = (solution: string[], test: string[], example: string[]) => JSON.stringify({ files: { solution, test, example } }, null, 2);

/** A tiny benchmark laid out like Aider-AI/polyglot-benchmark, with one exercise in four languages. */
export function makeBench(): string {
  const root = mkdtempSync(join(tmpdir(), 'parmanu-bench-'));
  const ex = (lang: string, name: string, files: Record<string, string>) => put(join(root, lang, 'exercises', 'practice', name), files);
  ex('python', 'two-fer', {
    '.meta/config.json': meta(['two_fer.py'], ['two_fer_test.py'], ['.meta/example.py']),
    '.meta/example.py': 'def two_fer(name="you"):\n    return f"One for {name}, one for me."\n',
    '.docs/instructions.md': '# Instructions\n\nSay two-fer.\n',
    '.approaches/introduction.md': '# Approaches\n',
    'two_fer.py': 'def two_fer(name="you"):\n    pass\n',
    'two_fer_test.py': 'from two_fer import two_fer\n\n\ndef test_name():\n    assert two_fer("Alice") == "One for Alice, one for me."\n',
  });
  ex('rust', 'hello', {
    '.meta/config.json': meta(['src/lib.rs', 'Cargo.toml'], ['tests/hello.rs'], ['.meta/example.rs']),
    '.meta/example.rs': 'pub fn hello() -> &\'static str {\n    "Hello, World!"\n}\n',
    '.docs/instructions.md': '# Instructions\n\nSay hello.\n',
    'Cargo.toml': '[package]\nname = "hello"\nversion = "0.1.0"\nedition = "2021"\n',
    'src/lib.rs': 'pub fn hello() -> &\'static str {\n    todo!()\n}\n',
    'tests/hello.rs': '#[test]\n#[ignore]\nfn says_hello() {\n    assert_eq!(hello::hello(), "Hello, World!");\n}\n',
  });
  ex('javascript', 'bob', {
    '.meta/config.json': meta(['bob.js'], ['bob.spec.js'], ['.meta/proof.ci.js']),
    '.meta/proof.ci.js': 'export const hey = () => "Whatever.";\n',
    '.docs/introduction.md': '# Introduction\n\nBob is a teenager.\n',
    '.docs/instructions.md': '# Instructions\n\nAnswer like Bob.\n',
    'bob.js': 'export const hey = (message) => {\n  throw new Error("Remove this line and implement the function");\n};\n',
    'bob.spec.js':
      "import { hey } from './bob';\n\ndescribe('Bob', () => {\n  test('stating something', () => {\n    expect(hey('Tom-ay-to.')).toEqual('Whatever.');\n  });\n  xtest('shouting', () => {\n    expect(hey('WATCH OUT!')).toEqual('Whoa, chill out!');\n  });\n});\n",
    'package.json': '{ "name": "bob", "scripts": { "test": "jest ./*" } }\n',
  });
  ex('java', 'leap', {
    '.meta/config.json': meta(['src/main/java/Leap.java'], ['src/test/java/LeapTest.java'], ['.meta/src/reference/java/Leap.java']),
    '.meta/src/reference/java/Leap.java': 'class Leap {}\n',
    '.docs/instructions.md': '# Instructions\n\nLeap years.\n',
    '.docs/instructions.append.md': '# Instructions append\n\nUse Java.\n',
    'build.gradle': 'plugins {\n    id "java"\n}\n',
    'src/main/java/Leap.java':
      'class Leap {\n    boolean isLeapYear(int year) {\n        throw new UnsupportedOperationException("Delete this statement and write your own implementation.");\n    }\n}\n',
    'src/test/java/LeapTest.java':
      'import org.junit.jupiter.api.Disabled;\nimport org.junit.jupiter.api.Test;\n\npublic class LeapTest {\n    @Test\n    public void notDivisibleBy4() {}\n\n    @Disabled("Remove to run test")\n    @Test\n    public void divisibleBy4() {}\n}\n',
  });
  writeFileSync(join(root, 'README.md'), 'fake bench\n');
  return root;
}
