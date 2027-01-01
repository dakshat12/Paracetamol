import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, '..');

async function loadTsModule(relPath) {
  const fullPath = path.join(FRONTEND_ROOT, relPath);
  const source = readFileSync(fullPath, 'utf-8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(transpiled, 'utf-8').toString('base64')}`;
  return import(dataUrl);
}

test('vitals validation works and Vitals UI never interprets readings as normal, high, or low', async () => {
  const vitals = await loadTsModule('src/lib/vitalsStore.ts');

  const empty = vitals.validateVitalInput({
    bpSystolic: '',
    bpDiastolic: '',
    bloodSugarMgDl: '',
    sugarContext: '',
    weightKg: '',
    temperatureC: '',
    recordedAt: '',
    notes: '',
  });
  assert.equal(empty.ok, false);

  const halfBp = vitals.validateVitalInput({
    bpSystolic: '130',
    bpDiastolic: '',
    bloodSugarMgDl: '',
    sugarContext: '',
    weightKg: '',
    temperatureC: '',
    recordedAt: '',
    notes: '',
  });
  assert.equal(halfBp.ok, false);

  const ok = vitals.validateVitalInput({
    bpSystolic: '185',
    bpDiastolic: '115',
    bloodSugarMgDl: '310',
    sugarContext: 'fasting',
    weightKg: '62.5',
    temperatureC: '39.4',
    recordedAt: '2026-12-20T08:00',
    notes: 'Home check',
  });
  assert.equal(ok.ok, true);

  const parts = vitals.formatVitalSummaryParts({
    id: 'v1',
    memberKey: 'aaji',
    ...ok.value,
  });
  const combined = parts.join(' ');
  assert.match(combined, /185\/115 mmHg/);
  assert.match(combined, /310 mg\/dL/);
  assert.doesNotMatch(combined, /\b(normal|high|low|elevated|fever|hypertension|danger)\b/i);

  // VitalsTrendChart and VitalsPage must never show clinical rating labels
  const chartSrc = readFileSync(
    path.join(FRONTEND_ROOT, 'src/components/vitals/VitalsTrendChart.tsx'),
    'utf-8',
  );
  assert.doesNotMatch(chartSrc, /\b(normal|elevated|hypertension|fever|hypoglycemia)\b/i);

  const pageSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/pages/VitalsPage.tsx'), 'utf-8');
  assert.match(pageSrc, /no automatic interpretation/i);
  assert.doesNotMatch(pageSrc, /status-danger|isHigh|isLow|isNormal/);
});

test('inventory refill threshold logic and plain outbound pharmacy links without partnership claims', async () => {
  const inv = await loadTsModule('src/lib/inventoryStore.ts');

  assert.equal(inv.getStockStatus({ quantityOnHand: 0, refillThreshold: 5 }), 'out');
  assert.equal(inv.getStockStatus({ quantityOnHand: 5, refillThreshold: 5 }), 'refill');
  assert.equal(inv.getStockStatus({ quantityOnHand: 12, refillThreshold: 5 }), 'ok');
  assert.equal(inv.estimateDaysRemaining(15, 2), 7);
  assert.equal(inv.estimateDaysRemaining(10, 0), null);

  assert.ok(inv.EXTERNAL_PHARMACY_LINKS.length >= 4);
  for (const link of inv.EXTERNAL_PHARMACY_LINKS) {
    assert.match(link.url, /^https:\/\//);
    assert.doesNotMatch(link.description, /\b(partner|official partner|sponsored|discount code)\b/i);
  }

  const pageSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/pages/InventoryPage.tsx'), 'utf-8');
  assert.match(pageSrc, /No partnerships or endorsements/i);
  assert.match(pageSrc, /rel="noopener noreferrer"/);
});

test('insurance stores ONLY the last 4 characters of a policy number and links to official eligibility portals', async () => {
  const ins = await loadTsModule('src/lib/insuranceStore.ts');

  assert.equal(ins.extractPolicyLast4('POL-9988-7766-4821'), '4821');
  assert.equal(ins.extractPolicyLast4('abc-12xy'), '12XY');
  assert.equal(ins.extractPolicyLast4('99'), '99');
  assert.equal(ins.extractPolicyLast4('---'), '');
  assert.equal(ins.formatMaskedPolicyNumber('POL-998877664821'), '•••• 4821');

  for (const pol of ins.buildSeedDemoPolicies()) {
    assert.ok(pol.policyNumberLast4.length <= 4);
    assert.match(pol.policyNumberLast4, /^[A-Z0-9]{1,4}$/);
  }

  assert.ok(ins.OFFICIAL_ELIGIBILITY_LINKS.length >= 3);
  for (const link of ins.OFFICIAL_ELIGIBILITY_LINKS) {
    assert.match(link.url, /^https:\/\/[a-z0-9.-]+\.gov\.in\//);
  }

  const pageSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/pages/InsurancePage.tsx'), 'utf-8');
  assert.match(pageSrc, /maxLength=\{4\}/);
  assert.match(pageSrc, /Store only the last 4 characters/i);
});

test('high-contrast mode is wired in tokens, CSS, AppSettingsContext, and UtilitySheets', () => {
  const tokensCss = readFileSync(path.join(FRONTEND_ROOT, 'src/styles/tokens.css'), 'utf-8');
  assert.match(tokensCss, /:root\[data-contrast='high'\]/);

  const settingsSrc = readFileSync(
    path.join(FRONTEND_ROOT, 'src/context/AppSettingsContext.tsx'),
    'utf-8',
  );
  assert.match(settingsSrc, /dataset\.contrast\s*=\s*contrastMode/);
  assert.match(settingsSrc, /toggleContrastMode/);

  const sheetsSrc = readFileSync(
    path.join(FRONTEND_ROOT, 'src/components/layout/UtilitySheets.tsx'),
    'utf-8',
  );
  assert.match(sheetsSrc, /High contrast/);
});

test('health education hub has 6 original EN/HI/MR pages with WHO or Indian government sources, all flagged needs review', async () => {
  const edu = await loadTsModule('src/data/educationPages.ts');
  assert.equal(edu.EDUCATION_PAGES.length, 6);

  const slugs = new Set();
  for (const page of edu.EDUCATION_PAGES) {
    assert.ok(!slugs.has(page.slug), `Duplicate slug ${page.slug}`);
    slugs.add(page.slug);
    assert.equal(page.needsReview, true);
    assert.equal(page.reviewLabel, 'Needs review');

    assert.ok(page.sources.length >= 1, `${page.slug} must cite at least one source`);
    for (const src of page.sources) {
      assert.ok(
        src.organization === 'WHO' || src.organization === 'Government of India',
        `Unexpected source org ${src.organization}`,
      );
      assert.match(
        src.url,
        /^https:\/\/(www\.)?(who\.int|[a-z0-9.-]+\.gov\.in)\//,
        `Source URL must be official WHO or Indian govt: ${src.url}`,
      );
    }

    for (const lang of ['en', 'hi', 'mr']) {
      const copy = page.content[lang];
      assert.ok(copy && copy.title.trim().length > 5, `Missing ${lang} title for ${page.slug}`);
      assert.ok(copy.summary.trim().length > 15, `Missing ${lang} summary for ${page.slug}`);
      assert.ok(copy.keyPoints.length >= 3, `Need >= 3 key points in ${lang} for ${page.slug}`);
      assert.ok(copy.whenToAskDoctor.trim().length > 15, `Missing ${lang} doctor note for ${page.slug}`);
    }
  }
});

test('helplines include confirmed 104 and Tele-MANAS 14416 and omit phased-out Kiran 1800-599-0019', () => {
  const sheetSrc = readFileSync(
    path.join(FRONTEND_ROOT, 'src/components/emergency/EmergencySheet.tsx'),
    'utf-8',
  );
  assert.match(sheetSrc, /number:\s*'112'/);
  assert.match(sheetSrc, /number:\s*'108'/);
  assert.match(sheetSrc, /number:\s*'104'/);
  assert.match(sheetSrc, /number:\s*'14416'/);
  assert.doesNotMatch(sheetSrc, /1800-599-0019/);
});

test('SignedInFamilySection exposes share_vitals and share_alerts defaulting to false and withdraws all 6 flags', () => {
  const famSrc = readFileSync(
    path.join(FRONTEND_ROOT, 'src/components/family/SignedInFamilySection.tsx'),
    'utf-8',
  );
  assert.match(famSrc, /useState\(false\).*joinShareVitals|joinShareVitals.*useState\(false\)/);
  assert.match(famSrc, /useState\(false\).*joinShareAlerts|joinShareAlerts.*useState\(false\)/);
  assert.match(famSrc, /p_share_vitals:\s*joinShareVitals/);
  assert.match(famSrc, /p_share_alerts:\s*joinShareAlerts/);
  assert.match(famSrc, /share_vitals:\s*false/);
  assert.match(famSrc, /share_alerts:\s*false/);
});
