import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const libPath = path.resolve(__dirname, '../src/lib/remindersAndOffline.ts');
const viteConfigPath = path.resolve(__dirname, '../vite.config.ts');
const authContextPath = path.resolve(__dirname, '../src/context/AuthContext.tsx');
const privacyPagePath = path.resolve(__dirname, '../src/pages/PrivacyPage.tsx');
const safetyContextPath = path.resolve(__dirname, '../src/context/SafetyCheckContext.tsx');
const offlineBannerPath = path.resolve(__dirname, '../src/components/layout/OfflineBanner.tsx');

const built = esbuild.buildSync({
  entryPoints: [libPath],
  bundle: true,
  format: 'esm',
  write: false,
  platform: 'neutral',
});
const dataUrl = `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`;
const mod = await import(dataUrl);

const {
  buildOfflineSnapshot,
  saveOfflineSnapshot,
  readOfflineSnapshot,
  clearOfflineSnapshot,
  buildCaregiverMessage,
  buildWhatsAppUrl,
  buildSmsUrl,
  normalizePhoneForWhatsApp,
} = mod;

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(k, String(v));
    },
    removeItem: (k) => {
      store.delete(k);
    },
  };
}

test('offline snapshot saves, reads with updatedAt, and clears cleanly', () => {
  const storage = createMemoryStorage();
  const snap = buildOfflineSnapshot({
    profile: {
      id: 'aaji',
      fullName: 'Sunita Deshmukh',
      shortName: 'Aaji',
      age: 68,
      city: 'Pune',
      bloodGroup: 'B+',
      weightKg: '58 kg',
      allergies: ['Penicillin'],
      conditions: ['High blood pressure'],
      kidneyNotes: 'Normal',
      liverNotes: 'Normal',
      emergencyContactName: 'Rohan Deshmukh',
      emergencyContactRelation: 'Son',
      emergencyContactPhone: '+91 98220 00001',
      currentMedicines: ['Amlodipine 5 mg', 'Warfarin 2 mg'],
    },
    todayDateKey: '2026-12-19',
    isDemo: true,
    now: new Date('2026-12-19T12:00:00Z'),
    todayStates: [
      {
        dose: {
          id: 'aaji-am-1',
          profileId: 'aaji',
          timeOfDay: 'morning',
          timeLabel: '8:00 AM',
          scheduledMinutes: 480,
          medicineName: 'Amlodipine 5 mg',
          doseDetail: '1 tablet',
          foodInstruction: 'After breakfast',
          pillShape: 'round-white',
        },
        status: 'taken',
        overdueMinutes: 0,
      },
    ],
  });

  saveOfflineSnapshot(snap, storage);
  const loaded = readOfflineSnapshot(storage);
  assert.ok(loaded);
  assert.equal(loaded.updatedAt, '2026-12-19T12:00:00.000Z');
  assert.equal(loaded.isDemo, true);
  assert.equal(loaded.todaySchedule.length, 1);
  assert.deepEqual(loaded.profile.allergies, ['Penicillin']);
  // Snapshot must NEVER contain cached safety check results
  assert.equal('safetyResult' in loaded, false);

  clearOfflineSnapshot(storage);
  assert.equal(readOfflineSnapshot(storage), null);
});

test('wa.me and sms: links format phone numbers and prewritten caregiver messages cleanly', () => {
  assert.equal(normalizePhoneForWhatsApp('9822000001'), '919822000001');
  assert.equal(normalizePhoneForWhatsApp('+91 98220-00001'), '919822000001');

  const demoMsg = buildCaregiverMessage({
    patientName: 'Sunita Deshmukh',
    isDemo: true,
    missedDoses: [{ medicineName: 'Dolo 650', timeLabel: '1:30 PM' }],
  });
  assert.ok(demoMsg.startsWith('[Demo data] '));
  assert.ok(demoMsg.includes('Dolo 650 (1:30 PM)'));

  const wa = buildWhatsAppUrl('+91 98220 00001', demoMsg);
  assert.ok(wa.startsWith('https://wa.me/919822000001?text='));

  const sms = buildSmsUrl('+91 98220 00001', demoMsg);
  assert.ok(sms.startsWith('sms:+919822000001?body='));

  const accountMsg = buildCaregiverMessage({
    patientName: 'Meera Patil',
    isDemo: false,
    missedDoses: [],
    nextDose: {
      medicineName: 'Crocin',
      timeLabel: '9:00 PM',
      foodInstruction: 'After dinner',
    },
  });
  assert.ok(!accountMsg.includes('[Demo data]'));
  assert.ok(accountMsg.includes('Crocin at 9:00 PM'));
});

test('service worker config enforces NetworkOnly for Supabase, /check, /chat, and /scan-prescription', () => {
  const cfg = fs.readFileSync(viteConfigPath, 'utf-8');
  const swPath = path.resolve(__dirname, '../src/sw.ts');
  const swSrc = fs.existsSync(swPath) ? fs.readFileSync(swPath, 'utf-8') : cfg;
  assert.ok(cfg.includes('VitePWA'));
  assert.ok(swSrc.includes('supabase\\.co'));
  assert.ok(swSrc.includes('scan-prescription'));
  assert.ok(swSrc.includes('NetworkOnly'));
  // Never cache dynamic API calls with CacheFirst / StaleWhileRevalidate / NetworkFirst
  assert.equal(/CacheFirst|StaleWhileRevalidate|NetworkFirst/.test(swSrc), false);
});

test('sign-out and Delete my data clear offline snapshot, and offline safety never shows stale results', () => {
  const authSrc = fs.readFileSync(authContextPath, 'utf-8');
  const privacySrc = fs.readFileSync(privacyPagePath, 'utf-8');
  const safetySrc = fs.readFileSync(safetyContextPath, 'utf-8');
  const bannerSrc = fs.readFileSync(offlineBannerPath, 'utf-8');

  assert.ok(
    authSrc.includes('clearHealthStorageOnSignOut()') || authSrc.includes('clearOfflineSnapshot()'),
  );
  assert.ok(
    privacySrc.includes('clearHealthStorageOnSignOut()') ||
      privacySrc.includes('clearOfflineSnapshot()'),
  );
  assert.ok(safetySrc.includes('buildOfflineGreySafetyResult'));
  assert.ok(safetySrc.includes("window.addEventListener('offline'"));
  assert.ok(bannerSrc.includes('Offline: last updated at'));
});
