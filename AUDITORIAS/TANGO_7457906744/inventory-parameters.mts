import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const auditDirectory = 'AUDITORIAS/TANGO_7457906744';
const audit = process.argv.includes('--audit');
if (audit) {
  const jsonPath = path.join(auditDirectory, 'parameter-inventory.json');
  const cached = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as {
    fields: Array<{ field: string; schemaType: string; schemaDefault: string | null; propertyReferences: unknown[] }>;
    defaultObjects: Array<{ name: string; source: string; keys: Array<{ key: string }> }>;
  };
  if (cached.fields.length !== 91 || cached.defaultObjects.length !== 8) throw new Error('Inventory incomplete');
  const report = {
    schemaOnly: true,
    schemaGitHead: cached.gitHead,
    cacheSha256: createHash('sha256').update(fs.readFileSync(jsonPath)).digest('hex'),
    fields: cached.fields.map(field => ({ field: field.field, schemaType: field.schemaType, schemaDefault: field.schemaDefault,
      staticReferences: field.propertyReferences.length, classification: 'Not yet effective; static discovery only' })),
    defaultObjects: cached.defaultObjects.map(object => ({ name: object.name, source: object.source, keys: object.keys.map(key => key.key) })),
    semanticColumnsComplete: false,
    pendingSemanticColumns: ['All 91 fields individually; names, static references, units, effective consumers, BTC/ETH and REAL/SHADOW applicability remain unresolved.'],
  };
  fs.writeFileSync(path.join(auditDirectory, 'parameter-semantic-review.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ fields: report.fields.length, defaultObjects: report.defaultObjects.length,
    semanticColumnsComplete: false, note: 'Raw static inventory only; not a completed semantic audit. Existing report contains prior investigations; remaining IDCA work must not restart.' }));
  process.exit(0);
}
const directory = 'AUDITORIAS/TANGO_7457906744';
const schemaPath = 'shared/schema.ts';
const schemaText = fs.readFileSync(schemaPath, 'utf8');
const parse = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const schema = parse(schemaPath, schemaText);
const fields: any[] = [];
const defaultObjects: any[] = [];
function location(source: ts.SourceFile, node: ts.Node) {
  return `${source.fileName.replaceAll('\\', '/')}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
}
function keys(node: ts.Expression, prefix = ''): any[] {
  if (ts.isObjectLiteralExpression(node)) return node.properties.flatMap(p => {
    if (!ts.isPropertyAssignment(p)) return [];
    const key = `${prefix}${prefix ? '.' : ''}${p.name.getText().replace(/^['"]|['"]$/g, '')}`;
    const children = keys(p.initializer, key);
    return children.length ? children : [{ key, value: p.initializer.getText() }];
  });
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((e, i) => ts.isExpression(e) ? keys(e, `${prefix}[${i}]`) : []);
  return [];
}
function walk(node: ts.Node, fn: (node: ts.Node) => void) { fn(node); node.forEachChild(child => walk(child, fn)); }
walk(schema, node => {
  if (!ts.isVariableDeclaration(node) || !['institutionalDcaConfig', 'institutionalDcaAssetConfigs'].includes(node.name.getText()) || !node.initializer || !ts.isCallExpression(node.initializer)) return;
  const scope = node.name.getText() === 'institutionalDcaConfig' ? 'global' : 'asset';
  const object = node.initializer.arguments[1];
  if (!object || !ts.isObjectLiteralExpression(object)) throw new Error('Expected pgTable object');
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property)) throw new Error('Unrecognized schema member');
    let sqlColumn: string | null = null, type: string | null = null, defaultExpression: string | null = null;
    let defaultKeys: any[] = [];
    walk(property.initializer, call => {
      if (!ts.isCallExpression(call)) return;
      if (ts.isIdentifier(call.expression) && call.arguments[0] && ts.isStringLiteral(call.arguments[0])) {
        type = call.expression.text; sqlColumn = call.arguments[0].text;
      }
      if (ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'default') {
        defaultExpression = call.arguments[0]?.getText(schema) ?? null;
        if (call.arguments[0]) defaultKeys = keys(call.arguments[0], property.name.getText());
      }
      if (ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'defaultNow') defaultExpression = 'CURRENT_TIMESTAMP';
    });
    fields.push({ scope, field: property.name.getText(), sqlColumn, schemaType: type, schemaDefault: defaultExpression,
      metadata: ['id', 'pair', 'createdAt', 'updatedAt'].includes(property.name.getText()), source: location(schema, property),
      schemaJsonKeys: defaultKeys, propertyReferences: [] });
  }
});
if (!fields.length) throw new Error('No configuration fields found');
function filesIn(folder: string): string[] {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap(item => {
    const file = path.join(folder, item.name);
    if (item.isDirectory()) return item.name === '__tests__' ? [] : filesIn(file);
    return /\.tsx?$/.test(item.name) && !/\.test\./.test(item.name) ? [file.replaceAll('\\', '/')] : [];
  });
}
const files = new Set([
  ...filesIn('server/services/institutionalDca'), ...filesIn('client/src/components/idca'),
  ...filesIn('server/routes').filter(file => /institutionalDca/i.test(file)),
  ...fs.readdirSync('shared').filter(file => /idca/i.test(file) && file.endsWith('.ts')).map(file => `shared/${file}`),
  'client/src/pages/InstitutionalDca.tsx', 'client/src/hooks/useInstitutionalDca.ts',
]);
for (const file of files) {
  const source = parse(file, fs.readFileSync(file, 'utf8'));
  walk(source, node => {
    if (ts.isPropertyAccessExpression(node)) {
      for (const field of fields.filter(field => field.field === node.name.text)) {
        field.propertyReferences.push({ source: location(source, node), expression: node.getText(source) });
      }
    }
    if (ts.isVariableDeclaration(node) && /^DEFAULT_/.test(node.name.getText()) && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
      defaultObjects.push({ name: node.name.getText(), source: location(source, node), keys: keys(node.initializer) });
    }
  });
}
const result = {
  gitHead: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  schemaSha256: createHash('sha256').update(schemaText).digest('hex'),
  counts: Object.fromEntries(['global', 'asset'].map(scope => [scope, fields.filter(field => field.scope === scope).length])),
  limitations: ['Static property references are discovery evidence, not proof of an effective consumer, unit, precedence, or active control.',
    'Default object keys include parser/service defaults; their persistence mapping must be read in the consolidated audit.',
    'No database, environment files, current parameters, or services accessed. Existing runtime capture is not refreshed.'],
  fields, defaultObjects,
};
fs.writeFileSync(`${directory}/parameter-inventory.json`, JSON.stringify(result, null, 2) + '\n');
const csv = (values: any[]) => values.map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',');
fs.writeFileSync(`${directory}/parameter-inventory.csv`, [csv(['scope', 'field', 'sql_column', 'schema_type', 'schema_default', 'metadata', 'source', 'static_property_references']),
  ...fields.map(field => csv([field.scope, field.field, field.sqlColumn, field.schemaType, field.schemaDefault, field.metadata, field.source,
    field.propertyReferences.map((r: any) => `${r.source} ${r.expression}`).join(' | ')]))].join('\n') + '\n');
function literal(node: ts.Expression): any {
  if (ts.isStringLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) return -literal(node.operand);
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(element => literal(element as ts.Expression));
  if (ts.isObjectLiteralExpression(node)) return Object.fromEntries(node.properties.map(property => {
    if (!ts.isPropertyAssignment(property)) throw new Error('Unsupported fixture property');
    return [property.name.getText().replace(/^['"]|['"]$/g, ''), literal(property.initializer)];
  }));
  throw new Error(`Unsupported fixture expression: ${node.getText()}`);
}
const fixtures = Object.fromEntries(['global', 'asset'].map(scope => [scope, Object.fromEntries(fields.filter(field => field.scope === scope).map(field => {
  if (!field.schemaDefault) return [field.field, null];
  if (field.schemaDefault === 'CURRENT_TIMESTAMP') return [field.field, '2026-01-01T00:00:00.000Z'];
  const declaration = parse('fixture.ts', `const value = ${field.schemaDefault};`).statements[0] as ts.VariableStatement;
  return [field.field, literal(declaration.declarationList.declarations[0].initializer!)];
}))]));
fs.writeFileSync(`${directory}/schema-fixtures.json`, JSON.stringify({ schemaOnly: true, neverCurrentBotParameters: true, ...fixtures }, null, 2) + '\n');
console.log(JSON.stringify({ counts: result.counts, fields: fields.length, defaultObjects: defaultObjects.length,
  schemaJsonKeys: fields.reduce((n, field) => n + field.schemaJsonKeys.length, 0), scannedSourceFiles: files.size }));
