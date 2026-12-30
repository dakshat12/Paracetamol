import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const profileLibPath = path.resolve(__dirname, '../src/lib/confirmedHealthProfile.ts');
const offlineLibPath = path.resolve(__dirname, '../src/lib/remindersAndOffline.ts');

async function loadTsModule(entryPath) {
  const built = esbuild.buildSync({
    entryPoints: [entryPath],
    bundle: true,
    format: 'esm',
    write: false,
    platform: 'browser',
    define: { 'import.meta.env.VITE_SUPABASE_URL': '""', 'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': '""' },
  });
  const dataUrl = `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`;
  return import(dataUrl);
}

const { mergeConfirmedConditions } = await loadTsModule(profileLibPath);
const { buildOfflineSnapshot, saveOfflineSnapshot, readOfflineSnapshot, clearHealthStorageOnSignOut } =
  await loadTsModule(offlineLibPath);

test('mergeConfirmedConditions excludes suggested, dismissed, and resolved rows and deduplicates case-insensitively', () => {
  const reportLookup = new Map([
    ['rep-1', { title: 'HbA1c Blood Test', report_date: '2026-11-15' }],
  ]);

  const result = mergeConfirmedConditions(
    [
      {
        id: 'c1',
        name: 'Type 2 Diabetes',
        status: 'confirmed',
        is_critical: true,
        source: 'report',
        report_id: 'rep-1',
        confirmed_at: '2026-11-16T10:00:00Z',
      },
      {
        id: 'c2',
        name: 'Unconfirmed Guess',
        status: 'suggested',
        is_critical: true,
        source: 'report',
        report_id: 'rep-1',
        confirmed_at: null,
      },
      {
        id: 'c3',
        name: 'Dismissed Guess',
        status: 'dismissed',
        is_critical: false,
        source: 'report',
        report_id: 'rep-1',
        confirmed_at: null,
      },
      {
        id: 'c4',
        name: 'Old Resolved Condition',
        status: 'resolved',
        is_critical: false,
        source: 'report',
        report_id: 'rep-1',
        confirmed_at: '2025-01-01T00:00:00Z',
      },
    ],
    ['type 2 diabetes', 'Seasonal allergies'],
    reportLookup,
  );

  assert.deepEqual(result.names, ['Type 2 Diabetes', 'Seasonal allergies']);
  assert.equal(result.detailed.length, 2);
  assert.equal(result.detailed[0].isCritical, true);
  assert.equal(result.detailed[0].reportTitle, 'HbA1c Blood Test');
  assert.equal(result.detailed[0].reportDate, '2026-11-15');
  assert.equal(result.detailed[1].name, 'Seasonal allergies');
  assert.equal(result.detailed[1].source, 'profile');
});

test('offline snapshot persists confirmedConditions and clearHealthStorageOnSignOut removes them', () => {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  const snap = buildOfflineSnapshot({
    profile: {
      id: 'u-1',
      fullName: 'Test User',
      shortName: 'Test',
      age: 40,
      city: 'Pune',
      bloodGroup: 'O+',
      weightKg: '70 kg',
      allergies: [],
      conditions: ['Hypertension'],
      confirmedConditions: [
        {
          id: 'c-1',
          name: 'Hypertension',
          isCritical: true,
          source: 'report',
          reportId: 'r-1',
          reportTitle: 'Cardiology Report',
          reportDate: '2026-12-01',
          confirmedAt: '2026-12-02T00:00:00Z',
        },
      ],
      kidneyNotes: '',
      liverNotes: '',
      emergencyContactName: '',
      emergencyContactRelation: '',
      emergencyContactPhone: '',
      currentMedicines: [],
    },
    todayDateKey: '2026-12-30',
    todayStates: [],
    isDemo: false,
  });

  saveOfflineSnapshot(snap, storage);
  const loaded = readOfflineSnapshot(storage);
  assert.ok(loaded);
  assert.equal(loaded.profile.confirmedConditions.length, 1);
  assert.equal(loaded.profile.confirmedConditions[0].isCritical, true);
  assert.equal(loaded.profile.confirmedConditions[0].reportTitle, 'Cardiology Report');

  clearHealthStorageOnSignOut(storage);
  assert.equal(readOfflineSnapshot(storage), null);
});
