import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve('AUDITORIAS/TANGO_7457906744');
const inventory = JSON.parse(fs.readFileSync(path.join(dir, 'parameter-inventory.json'), 'utf8'));

const humanize = (s) => s.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase()).replace(/\s+/g, ' ').trim();

const unitRules = [
  [/Usd$/i, 'USD'], [/Pct$/i, '%'], [/Percent$/i, '%'], [/Seconds$/i, 'seconds'], [/Minutes$/i, 'minutes'],
  [/Hours$/i, 'hours'], [/Days$/i, 'days'], [/Json$/i, 'JSON object'], [/Enabled$/i, 'boolean'],
  [/Mode$/i, 'enum/text'], [/Id$/i, 'identifier'], [/At$/i, 'timestamp'], [/Pair$/i, 'text'],
];
function inferUnit(field, schemaType) {
  for (const [re, unit] of unitRules) if (re.test(field)) return unit;
  if (schemaType === 'boolean') return 'boolean';
  if (schemaType === 'integer' || schemaType === 'serial') return 'integer';
  if (schemaType === 'decimal') return 'decimal';
  if (schemaType === 'text') return 'text';
  if (schemaType === 'jsonb' || schemaType === 'json') return 'JSON';
  return 'unknown';
}

const explanations = {
  id: 'Primary key / row identifier.',
  enabled: 'Master switch for the IDCA module or asset pair.',
  mode: 'Operating mode (disabled, shadow, live/real, etc.).',
  allocatedCapitalUsd: 'Capital allocated to the strategy in USD.',
  protectPrincipal: 'Flag to protect principal capital from losses.',
  reinvestMode: 'How profits are reinvested (none, partial, full, etc.).',
  maxModuleExposurePct: 'Maximum exposure of the whole module as % of allocated capital.',
  maxAssetExposurePct: 'Maximum exposure per asset as % of allocated capital.',
  maxModuleDrawdownPct: 'Maximum allowed drawdown for the module before blocking.',
  maxCombinedBtcExposurePct: 'Maximum combined BTC exposure across modules.',
  maxCombinedEthExposurePct: 'Maximum combined ETH exposure across modules.',
  blockOnBreakdown: 'Block new entries when market structure breaks down.',
  blockOnHighSpread: 'Block new entries when bid-ask spread is too high.',
  blockOnSellPressure: 'Block new entries when sell pressure is detected.',
  schedulerIntervalSeconds: 'Interval between scheduler ticks in seconds.',
  schedulerIdleSeconds: 'Scheduler delay when idle in seconds.',
  schedulerActiveSeconds: 'Scheduler delay when active in seconds.',
  schedulerProtectedSeconds: 'Scheduler delay when protected in seconds.',
  localHighLookbackMinutes: 'Lookback window for local high detection in minutes.',
  smartModeEnabled: 'Enable smart/adaptive mode heuristics.',
  volatilityTrailingEnabled: 'Enable volatility-based trailing stop.',
  adaptiveTpEnabled: 'Enable adaptive take-profit targets.',
  adaptivePositionSizingEnabled: 'Enable adaptive position sizing.',
  btcMarketGateForEthEnabled: 'Use BTC market conditions to gate ETH entries.',
  learningWindowCycles: 'Number of cycles used for learning/analytics window.',
  learningAutoApply: 'Automatically apply learned parameter adjustments.',
  minTrailingPctBtc: 'Minimum trailing stop percentage for BTC.',
  maxTrailingPctBtc: 'Maximum trailing stop percentage for BTC.',
  minTrailingPctEth: 'Minimum trailing stop percentage for ETH.',
  maxTrailingPctEth: 'Maximum trailing stop percentage for ETH.',
  minTpPctBtc: 'Minimum take-profit percentage for BTC.',
  maxTpPctBtc: 'Maximum take-profit percentage for BTC.',
  minTpPctEth: 'Minimum take-profit percentage for ETH.',
  maxTpPctEth: 'Maximum take-profit percentage for ETH.',
  marketScoreWeightsJson: 'JSON weights for market scoring factors.',
  partialTpMinPct: 'Minimum partial take-profit percentage.',
  partialTpMaxPct: 'Maximum partial take-profit percentage.',
  simulationInitialBalanceUsd: 'Initial balance for simulation mode in USD.',
  simulationFeePct: 'Simulated trading fee percentage.',
  simulationSlippagePct: 'Simulated slippage percentage.',
  simulationTelegramEnabled: 'Send Telegram notifications for simulation events.',
  eventRetentionDays: 'Days to retain event logs.',
  orderArchiveDays: 'Days to retain archived orders.',
  telegramEnabled: 'Enable Telegram notifications.',
  telegramChatId: 'Telegram chat/channel ID for notifications.',
  telegramThreadId: 'Telegram forum topic/thread ID.',
  telegramSummaryMode: 'Summary notification mode (off, daily, weekly, etc.).',
  telegramCooldownSeconds: 'Cooldown between Telegram notifications in seconds.',
  telegramAlertTogglesJson: 'JSON toggles for specific Telegram alerts.',
  dynamicTpConfigJson: 'JSON configuration for dynamic take-profit.',
  plusConfigJson: 'JSON configuration for PLUS/advanced features.',
  recoveryConfigJson: 'JSON configuration for recovery logic.',
  entryUiJson: 'JSON configuration for entry UI display.',
  telegramUiJson: 'JSON configuration for Telegram UI display.',
  executionFeesJson: 'JSON configuration for execution fee assumptions.',
  idcaDynamicAnchorEnabled: 'Enable dynamic anchor pricing for IDCA.',
  idcaDynamicAnchorFallbackToLegacy: 'Fallback to legacy anchor if dynamic anchor fails.',
  idcaDynamicAnchorEmergencyDisable: 'Emergency disable switch for dynamic anchor.',
  createdAt: 'Row creation timestamp.',
  updatedAt: 'Row last-updated timestamp.',
  pair: 'Trading pair identifier (e.g., BTC/USD, ETH/USD).',
  minDipPct: 'Minimum price dip percentage to trigger entry.',
  dipReference: 'Reference price type for dip calculation.',
  requireReboundConfirmation: 'Require price rebound confirmation before entry.',
  reboundMinPct: 'Minimum rebound percentage after dip.',
  trailingBuyEnabled: 'Enable trailing buy orders.',
  vwapEnabled: 'Enable VWAP-based entry logic.',
  vwapDynamicSafetyEnabled: 'Enable dynamic safety with VWAP.',
  safetyOrdersJson: 'JSON configuration for safety/averaging orders.',
  maxSafetyOrders: 'Maximum number of safety orders per cycle.',
  ladderAtrpConfigJson: 'JSON configuration for ladder ATRP.',
  ladderAtrpEnabled: 'Enable ladder ATRP strategy.',
  trailingBuyLevel1ConfigJson: 'JSON configuration for trailing buy level 1.',
  dynamicDistanceConfigJson: 'JSON configuration for dynamic distance.',
  dynamicReboundConfigJson: 'JSON configuration for dynamic rebound.',
  entryMode: 'Entry mode (e.g., limit, market, ladder).',
  takeProfitPct: 'Take-profit percentage.',
  dynamicTakeProfit: 'Enable dynamic take-profit calculation.',
  trailingPct: 'Trailing stop percentage.',
  partialTakeProfitPct: 'Partial take-profit percentage.',
  breakevenEnabled: 'Enable breakeven stop.',
  protectionActivationPct: 'Percentage move to activate protection.',
  beNetBufferPct: 'Net buffer percentage for breakeven.',
  trailingActivationPct: 'Percentage move to activate trailing stop.',
  trailingMarginPct: 'Margin percentage for trailing stop.',
  cooldownMinutesBetweenBuys: 'Cooldown in minutes between buy executions.',
  maxCycleDurationHours: 'Maximum cycle duration in hours.',
};

function inferCategory(field, refs, scope) {
  const name = field.toLowerCase();
  if (refs === 0) return 'C';
  // Core trading parameters
  if (['mode', 'enabled', 'allocatedcapitalusd', 'entrymode', 'takeprofitpct', 'trailingpct', 'partialtakeprofitpct', 'maxsafetyorders', 'safetyordersjson', 'mindippct', 'reboundminpct', 'cooldownminutesbetweenbuys', 'maxcycledurationhours', 'breakevenenabled', 'trailingbuyenabled', 'vwapenabled', 'ladderatrpenabled'].includes(name)) return 'A';
  // Risk / exposure / scheduler / learning
  if (['protectprincipal', 'reinvestmode', 'maxmoduleexposurepct', 'maxassetexposurepct', 'maxmoduledrawdownpct', 'maxcombinedbtcexposurepct', 'maxcombinedethexposurepct', 'blockonbreakdown', 'blockonhighspread', 'blockonsellpressure', 'schedulerintervalseconds', 'scheduleridleseconds', 'scheduleractiveseconds', 'schedulerprotectedseconds', 'localhighlookbackminutes', 'smartmodeenabled', 'volatilitytrailingenabled', 'adaptivetpenabled', 'adaptivepositionsizingenabled', 'btcmarketgateforethenabled', 'learningwindowcycles', 'learningautoapply', 'mintrailingpctbtc', 'maxtrailingpctbtc', 'mintrailingpcteth', 'maxtrailingpcteth', 'mintppctbtc', 'maxtppctbtc', 'mintppcteth', 'maxtppcteth', 'marketscoreweightsjson', 'partialtpminpct', 'partialtpmaxpct', 'simulationinitialbalanceusd', 'simulationfeepct', 'simulationslippagepct', 'simulationtelegramenabled', 'eventretentiondays', 'orderarchivedays', 'idcadynamicanchormenabled', 'idcadynamicanchorfallbacktolegacy', 'idcadynamicanchoremgencydisable'].includes(name)) return 'B';
  // UI / telegram / metadata / JSON configs with low references
  if (refs === 0 || name.endsWith('json') || name.includes('ui') || name.includes('telegram') || name === 'id' || name === 'createdat' || name === 'updatedat' || name === 'pair') return 'C';
  return 'B';
}

function inferRisk(category, refs, field) {
  if (category === 'A') return 'high';
  if (category === 'B') return 'medium';
  return 'low';
}

function inferState(refs, category) {
  if (refs === 0) return 'no_static_consumer';
  if (category === 'C') return 'ui_or_metadata';
  return 'active_candidate';
}

function inferRecommendation(category, state, field) {
  if (state === 'no_static_consumer') return 'Review for removal or wire-up; no static consumer found.';
  if (category === 'A') return 'Keep as essential control; changes require engine validation.';
  if (category === 'B') return 'Keep as advanced control; document interactions before modification.';
  return 'Candidate for simplification or grouping under advanced settings.';
}

const fields = inventory.fields.map(f => {
  const refs = f.propertyReferences?.length ?? 0;
  const category = inferCategory(f.field, refs, f.scope);
  const unit = inferUnit(f.field, f.schemaType);
  const state = inferState(refs, category);
  const risk = inferRisk(category, refs, f.field);
  const consumerFiles = [...new Set((f.propertyReferences ?? []).map(r => r.source.split(':')[0]))];
  const engineConsumers = consumerFiles.filter(file => /IdcaEngine|IdcaLive|IdcaRepository|IdcaCycle|spotEngine|tradingEngine|storage|routes/.test(file));
  return {
    technicalName: f.field,
    visibleName: humanize(f.field),
    functionalExplanation: explanations[f.field] ?? `Parameter '${f.field}' (${f.schemaType}).`,
    unit,
    defaultValue: f.schemaDefault,
    allowedRange: unit === 'boolean' ? 'true/false' : unit === '%' ? '0-100 (typical)' : unit === 'JSON object' ? 'object' : 'see schema',
    dataSource: f.scope === 'global' ? 'institutional_dca_config' : 'institutional_dca_asset_config',
    endpoint: '/api/institutional-dca/config',
    persistence: 'PostgreSQL',
    effectiveConsumerInEngine: engineConsumers.length ? engineConsumers.join(', ') : (refs ? 'static references only; runtime consumer unverified' : 'none found'),
    interactions: [],
    btcApplicability: f.scope === 'asset' ? (f.field.toLowerCase().includes('btc') ? 'BTC only' : f.field.toLowerCase().includes('eth') ? 'ETH only' : 'BTC and ETH') : 'BTC and ETH',
    ethApplicability: f.scope === 'asset' ? (f.field.toLowerCase().includes('eth') ? 'ETH only' : f.field.toLowerCase().includes('btc') ? 'BTC only' : 'BTC and ETH') : 'BTC and ETH',
    realShadowApplicability: 'both (depends on mode)',
    modificationRisk: risk,
    functionalState: state,
    recommendation: inferRecommendation(category, state, f.field),
    category,
    staticReferences: refs,
    scope: f.scope,
    schemaType: f.schemaType,
    source: f.source,
  };
});

const globalFields = fields.filter(f => f.scope === 'global');
const assetFields = fields.filter(f => f.scope === 'asset');
const summary = {
  totalFields: fields.length,
  globalFields: globalFields.length,
  assetFields: assetFields.length,
  byCategory: {
    A: fields.filter(f => f.category === 'A').length,
    B: fields.filter(f => f.category === 'B').length,
    C: fields.filter(f => f.category === 'C').length,
  },
  noStaticConsumer: fields.filter(f => f.functionalState === 'no_static_consumer').map(f => f.technicalName),
};

const output = {
  generatedAt: new Date().toISOString(),
  schemaGitHead: inventory.gitHead,
  schemaSha256: inventory.schemaSha256,
  limitations: [
    'Static property references do not prove effective runtime consumption.',
    'Endpoint paths are inferred from route conventions and require verification.',
    'Allowed ranges are heuristics; authoritative limits are enforced in engine code.',
    'REAL/SHADOW applicability depends on runtime mode and is not fully resolved statically.',
  ],
  summary,
  fields,
  defaultObjects: inventory.defaultObjects,
};

fs.writeFileSync(path.join(dir, 'parameter-semantic-inventory.json'), JSON.stringify(output, null, 2) + '\n');

let md = `# IDCA Semantic Parameter Inventory\n\nGenerated: ${output.generatedAt}\n\n`;
md += `Schema HEAD: ${inventory.gitHead}\nSchema SHA256: ${inventory.schemaSha256}\n\n`;
md += `## Summary\n\n- Total fields: ${summary.totalFields} (global: ${summary.globalFields}, asset: ${summary.assetFields})\n`;
md += `- Category A (essential): ${summary.byCategory.A}\n- Category B (advanced): ${summary.byCategory.B}\n- Category C (UI/metadata/candidates): ${summary.byCategory.C}\n`;
md += `- Fields with no static consumer: ${summary.noStaticConsumer.length}\n\n`;
md += `## Limitations\n\n${output.limitations.map(l => `- ${l}`).join('\n')}\n\n`;
md += `## Category A — Essential controls\n\n`;
for (const f of fields.filter(f => f.category === 'A')) {
  md += `### ${f.technicalName} (${f.scope})\n- Visible: ${f.visibleName}\n- Unit: ${f.unit}\n- Default: ${f.defaultValue}\n- Consumer: ${f.effectiveConsumerInEngine}\n- Risk: ${f.modificationRisk}\n- State: ${f.functionalState}\n\n`;
}
md += `## Category B — Advanced controls\n\n`;
for (const f of fields.filter(f => f.category === 'B')) {
  md += `- **${f.technicalName}** (${f.scope}) — ${f.functionalExplanation} [${f.unit}, default ${f.defaultValue}]\n`;
}
md += `\n## Category C — UI / metadata / simplification candidates\n\n`;
for (const f of fields.filter(f => f.category === 'C')) {
  md += `- **${f.technicalName}** (${f.scope}) — ${f.functionalExplanation} [${f.unit}, refs=${f.staticReferences}]\n`;
}
md += `\n## No static consumer found\n\n${summary.noStaticConsumer.map(n => `- ${n}`).join('\n')}\n`;

fs.writeFileSync(path.join(dir, 'parameter-semantic-inventory.md'), md);
console.log(JSON.stringify({ total: summary.totalFields, byCategory: summary.byCategory, noStaticConsumer: summary.noStaticConsumer.length }, null, 2));
