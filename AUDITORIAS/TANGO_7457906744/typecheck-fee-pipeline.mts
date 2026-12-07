import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { rawOriginals, proposals } from './live-fee-pipeline-proposal.mts';

const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
assert.equal(config.error, undefined);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
assert.equal(parsed.errors.length, 0);
const host = ts.createCompilerHost({ ...parsed.options, noEmit: true });
const getSourceFile = host.getSourceFile.bind(host);
const variants = new Map([...proposals].map(([file, source]) => [path.resolve(file).toLowerCase(), source]));
host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) => {
  const source = variants.get(path.resolve(file).toLowerCase());
  return source === undefined ? getSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile)
    : ts.createSourceFile(file, source, languageVersion, true);
};
const program = ts.createProgram(parsed.fileNames, { ...parsed.options, noEmit: true }, host);
const diagnostics = ts.getPreEmitDiagnostics(program).map(d => ({
  code: d.code, file: d.file ? path.relative(process.cwd(), d.file.fileName).replaceAll('\\', '/') : null,
  line: d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : null,
  message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
}));
for (const [file, text] of rawOriginals) assert.equal(fs.readFileSync(file, 'utf8'), text);
fs.writeFileSync(new URL('./live-fee-pipeline-typecheck.json', import.meta.url), JSON.stringify({
  errors: diagnostics.length, diagnostics, sourceUnchanged: true, virtualOverlayFiles: [...proposals.keys()],
  typecheckOnly: true, adopted: false, note: 'No files are emitted or replaced. Passing types is not live-engine integration validation.',
}, null, 2) + '\n');
console.log(JSON.stringify({ errors: diagnostics.length, sourceUnchanged: true }));
if (diagnostics.length) process.exitCode = 1;
