import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, '..');

async function loadTsModule(relPath) {
  const entryPath = path.join(frontendDir, relPath);
  const built = esbuild.buildSync({
    entryPoints: [entryPath],
    bundle: true,
    format: 'esm',
    write: false,
    platform: 'browser',
    define: {
      'import.meta.env.DEV': 'false',
      'import.meta.env.VITE_SUPABASE_URL': '""',
      'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': '""',
      'import.meta.env.VITE_API_BASE_URL': '"http://localhost:8000"',
    },
  });
  const dataUrl = `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`;
  return import(dataUrl);
}

const doctorMod = await loadTsModule('src/lib/doctorSharedRecords.ts');
const softWarnMod = await loadTsModule('src/data/prescriptionConditionWarnings.ts');
const queueMod = await loadTsModule('src/lib/offlineReportQueue.ts');
const i18nEn = await loadTsModule('src/i18n/en.ts');
const i18nHi = await loadTsModule('src/i18n/hi.ts');
const i18nMr = await loadTsModule('src/i18n/mr.ts');

// =====================================================================
// 1. Doctor view gating & mapping
// =====================================================================
test('canDoctorViewSharedReportsAndConditions requires accepted, unexpired, and share_profile=true', () => {
  const now = Date.parse('2026-12-30T10:00:00Z');
  const future = '2027-01-05T10:00:00Z';
  const past = '2026-12-29T10:00:00Z';

  assert.equal(
    doctorMod.canDoctorViewSharedReportsAndConditions(
      { status: 'accepted', expires_at: future, share_profile: true },
      now,
    ),
    true,
  );
  assert.equal(
    doctorMod.canDoctorViewSharedReportsAndConditions(
      { status: 'pending', expires_at: future, share_profile: true },
      now,
    ),
    false,
  );
  assert.equal(
    doctorMod.canDoctorViewSharedReportsAndConditions(
      { status: 'declined', expires_at: future, share_profile: true },
      now,
    ),
    false,
  );
  assert.equal(
    doctorMod.canDoctorViewSharedReportsAndConditions(
      { status: 'withdrawn', expires_at: future, share_profile: true },
      now,
    ),
    false,
  );
  assert.equal(
    doctorMod.canDoctorViewSharedReportsAndConditions(
      { status: 'accepted', expires_at: past, share_profile: true },
      now,
    ),
    false,
  );
  assert.equal(
    doctorMod.canDoctorViewSharedReportsAndConditions(
      { status: 'accepted', expires_at: future, share_profile: false },
      now,
    ),
    false,
  );
});

test('mapDoctorSharedConditions keeps only confirmed/resolved and attaches source report title and date', () => {
  const reports = [
    { id: 'rep-1', title: 'Kidney Panel', reportDate: '2026-11-10' },
    { id: 'rep-2', title: 'Annual CBC', reportDate: '2026-06-02' },
  ];
  const mapped = doctorMod.mapDoctorSharedConditions(
    [
      {
        id: 'c1',
        name: 'Chronic Kidney Disease',
        status: 'confirmed',
        is_critical: true,
        source: 'report',
        report_id: 'rep-1',
        confirmed_at: '2026-11-11T08:00:00Z',
      },
      {
        id: 'c2',
        name: 'Mild Anemia',
        status: 'resolved',
        is_critical: false,
        source: 'report',
        report_id: 'rep-2',
        confirmed_at: '2026-06-03T08:00:00Z',
      },
      {
        id: 'c3',
        name: 'Unconfirmed AI Guess',
        status: 'suggested',
        is_critical: true,
        source: 'report',
        report_id: 'rep-1',
        confirmed_at: null,
      },
      {
        id: 'c4',
        name: 'Dismissed Guess',
        status: 'dismissed',
        is_critical: false,
        source: 'report',
        report_id: 'rep-2',
        confirmed_at: null,
      },
    ],
    reports,
  );

  assert.equal(mapped.length, 2);
  assert.equal(mapped[0].name, 'Chronic Kidney Disease');
  assert.equal(mapped[0].status, 'confirmed');
  assert.equal(mapped[0].isCritical, true);
  assert.equal(mapped[0].reportTitle, 'Kidney Panel');
  assert.equal(mapped[0].reportDate, '2026-11-10');

  assert.equal(mapped[1].name, 'Mild Anemia');
  assert.equal(mapped[1].status, 'resolved');
  assert.equal(mapped[1].reportTitle, 'Annual CBC');
  assert.equal(mapped[1].reportDate, '2026-06-02');
});

test('DoctorDashboardPage opens reports via short-lived signed URLs on click and stays read-only', () => {
  const src = fs.readFileSync(
    path.join(frontendDir, 'src/pages/DoctorDashboardPage.tsx'),
    'utf8',
  );
  assert.ok(src.includes('canDoctorViewSharedReportsAndConditions'));
  assert.ok(src.includes('fetchDoctorSharedRecords'));
  assert.ok(src.includes('createReportSignedUrl(report.filePath)'));
  assert.ok(!src.includes('deleteMedicalReport'));
  assert.ok(!src.includes('updateHealthCondition'));
});

// =====================================================================
// 2. Prescription scan soft warnings
// =====================================================================
test('every soft warning rule says "ask your doctor or pharmacist" and never gives dosing or stop-taking advice', () => {
  const forbiddenPatterns = [
    /\bstop taking\b/i,
    /\bdiscontinue\b/i,
    /\bdo not take\b/i,
    /\breduce (the |your )?dose\b/i,
    /\bincrease (the |your )?dose\b/i,
    /\b\d+\s*mg\b/i,
    /\btablet(s)?\b/i,
  ];

  assert.ok(softWarnMod.PRESCRIPTION_CONDITION_SOFT_RULES.length >= 6);
  for (const rule of softWarnMod.PRESCRIPTION_CONDITION_SOFT_RULES) {
    assert.ok(
      /ask your doctor or pharmacist/i.test(rule.cautionText.en),
      `Rule ${rule.id} must say "ask your doctor or pharmacist"`,
    );
    assert.ok(/[\u0900-\u097F]/.test(rule.cautionText.hi), `Rule ${rule.id} missing Hindi text`);
    assert.ok(/[\u0900-\u097F]/.test(rule.cautionText.mr), `Rule ${rule.id} missing Marathi text`);
    for (const bad of forbiddenPatterns) {
      assert.equal(
        bad.test(rule.cautionText.en),
        false,
        `Rule ${rule.id} matched forbidden phrasing ${bad}: ${rule.cautionText.en}`,
      );
    }
  }
});

test('matchPrescriptionConditionWarnings matches scanned medicines against confirmed conditions and deduplicates', () => {
  const warnings = softWarnMod.matchPrescriptionConditionWarnings(
    [
      { label: 'Tab. Ibuprofen 400', checkName: 'Ibuprofen', matchedIngredient: 'ibuprofen' },
      { label: 'Dolo 650', checkName: 'Dolo 650', matchedIngredient: 'paracetamol' },
      { label: 'Amoxicillin 500', checkName: 'Amoxicillin', matchedIngredient: 'amoxicillin' },
    ],
    [
      { name: 'Chronic Kidney Disease (CKD)', isCritical: true },
      { name: 'Fatty Liver Disease', isCritical: false },
    ],
  );

  assert.equal(warnings.length, 2);
  const kidneyWarn = warnings.find((w) => w.ruleId === 'nsaid-kidney');
  const liverWarn = warnings.find((w) => w.ruleId === 'paracetamol-liver');
  assert.ok(kidneyWarn);
  assert.equal(kidneyWarn.medicineLabel, 'Ibuprofen');
  assert.equal(kidneyWarn.conditionIsCritical, true);
  assert.ok(liverWarn);
  assert.equal(liverWarn.medicineLabel, 'Dolo 650');
  assert.equal(liverWarn.conditionIsCritical, false);
});

// =====================================================================
// 3. IndexedDB offline upload queue (retries, idempotency, consent, cancel, sign-out)
// =====================================================================
test('offline report queue handles partial failure and retry without duplicates, respects AI consent, and supports cancel + clear', async () => {
  const store = queueMod.createInMemoryQueueStore();
  const dummyBlob = new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], {
    type: 'application/pdf',
  });

  // 1. Enqueue two items: one with AI consent, one without
  const itemWithConsent = await queueMod.enqueueOfflineReport(
    {
      userId: 'user-1',
      familyMemberId: null,
      title: 'HbA1c Lab Report',
      reportType: 'blood_test',
      reportDate: '2026-12-28',
      file: dummyBlob,
      verifiedMime: 'application/pdf',
      extension: 'pdf',
      aiConsentAccepted: true,
    },
    store,
  );
  const itemWithoutConsent = await queueMod.enqueueOfflineReport(
    {
      userId: 'user-1',
      familyMemberId: null,
      title: 'Chest X-Ray',
      reportType: 'imaging',
      reportDate: '2026-12-29',
      file: dummyBlob,
      verifiedMime: 'application/pdf',
      extension: 'pdf',
      aiConsentAccepted: false,
    },
    store,
  );
  const itemToCancel = await queueMod.enqueueOfflineReport(
    {
      userId: 'user-1',
      familyMemberId: null,
      title: 'Old Scan To Cancel',
      reportType: 'other',
      reportDate: '2026-12-20',
      file: dummyBlob,
      verifiedMime: 'application/pdf',
      extension: 'pdf',
      aiConsentAccepted: false,
    },
    store,
  );

  assert.equal((await queueMod.listQueuedOfflineReports('user-1', store)).length, 3);

  // Cancel one item before reconnect
  await queueMod.cancelQueuedOfflineReport(itemToCancel.clientId, store);
  assert.equal((await queueMod.listQueuedOfflineReports('user-1', store)).length, 2);

  // 2. Simulate partial failure on itemWithConsent: storage upload succeeds, DB insert fails first time
  const uploadCalls = [];
  const insertCalls = [];
  const analysisCalls = [];
  let failConsentInsertOnce = true;

  const deps = {
    uploadFile: async (item) => {
      uploadCalls.push(item.clientId);
      return { ok: true, data: `${item.userId}/${item.clientId}.${item.fileExtension}` };
    },
    insertRow: async (item, filePath) => {
      insertCalls.push(item.clientId);
      if (item.clientId === itemWithConsent.clientId && failConsentInsertOnce) {
        failConsentInsertOnce = false;
        return { ok: false, error: 'Temporary database timeout' };
      }
      return {
        ok: true,
        data: {
          id: item.clientId,
          user_id: item.userId,
          family_member_id: item.familyMemberId,
          title: item.title,
          report_type: item.reportType,
          report_date: item.reportDate,
          file_path: filePath,
          file_mime: item.fileMime,
          file_size: item.fileSize,
          analysis_status: 'pending',
          analysis_error: null,
          summary: null,
          raw_extraction: null,
          created_at: new Date().toISOString(),
        },
      };
    },
    runAnalysis: async (report) => {
      analysisCalls.push(report.id);
      return { ok: true, data: { ...report, analysis_status: 'done' } };
    },
  };

  // Attempt 1 on reconnect
  const firstPass = await queueMod.processOfflineReportQueue({
    userId: 'user-1',
    accessToken: 'tok',
    store,
    deps,
  });

  // itemWithoutConsent succeeded (and did NOT trigger analysis); itemWithConsent failed at insert
  assert.equal(firstPass.uploadedReports.length, 1);
  assert.equal(firstPass.uploadedReports[0].id, itemWithoutConsent.clientId);
  assert.equal(firstPass.failedCount, 1);
  assert.deepEqual(analysisCalls, []);

  // Verify itemWithConsent retained uploadedFilePath so retry won't re-upload
  const remainingAfterPass1 = await queueMod.listQueuedOfflineReports('user-1', store);
  assert.equal(remainingAfterPass1.length, 1);
  assert.equal(remainingAfterPass1[0].clientId, itemWithConsent.clientId);
  assert.equal(remainingAfterPass1[0].status, 'failed');
  assert.ok(remainingAfterPass1[0].uploadedFilePath);

  // Attempt 2 (retry): must NOT re-upload storage, must reuse clientId, and MUST run analysis because consented
  const secondPass = await queueMod.processOfflineReportQueue({
    userId: 'user-1',
    accessToken: 'tok',
    store,
    deps,
  });

  assert.equal(secondPass.uploadedReports.length, 1);
  assert.equal(secondPass.uploadedReports[0].id, itemWithConsent.clientId);
  assert.equal(secondPass.failedCount, 0);
  // Storage upload was called only ONCE for itemWithConsent across both attempts
  assert.equal(
    uploadCalls.filter((id) => id === itemWithConsent.clientId).length,
    1,
  );
  // Analysis ran ONLY for the consented item
  assert.deepEqual(analysisCalls, [itemWithConsent.clientId]);
  // Queue is now empty
  assert.equal((await queueMod.listQueuedOfflineReports('user-1', store)).length, 0);

  // 3. Sign-out clear wipes queued items
  await queueMod.enqueueOfflineReport(
    {
      userId: 'user-1',
      familyMemberId: null,
      title: 'Pending Report Before SignOut',
      reportType: 'other',
      reportDate: '2026-12-30',
      file: dummyBlob,
      verifiedMime: 'application/pdf',
      extension: 'pdf',
      aiConsentAccepted: false,
    },
    store,
  );
  assert.equal((await queueMod.listQueuedOfflineReports('user-1', store)).length, 1);
  await queueMod.clearOfflineReportQueue(store);
  assert.equal((await queueMod.listQueuedOfflineReports('user-1', store)).length, 0);
});

test('offline queue never uses localStorage, never logs file contents/names, and clears on sign-out', () => {
  const queueSrc = fs.readFileSync(
    path.join(frontendDir, 'src/lib/offlineReportQueue.ts'),
    'utf8',
  );
  const authSrc = fs.readFileSync(
    path.join(frontendDir, 'src/context/AuthContext.tsx'),
    'utf8',
  );
  const emergencySrc = fs.readFileSync(
    path.join(frontendDir, 'src/pages/EmergencyCardPage.tsx'),
    'utf8',
  );

  assert.ok(queueSrc.includes('indexedDB.open'));
  assert.ok(!queueSrc.includes('localStorage'));
  assert.ok(!/console\.(log|warn|error|info|debug)/.test(queueSrc));
  assert.ok(authSrc.includes('clearOfflineReportQueue'));
  assert.ok(emergencySrc.includes('OFFLINE_SNAPSHOT_UPDATED_EVENT'));
  assert.ok(emergencySrc.includes('offlineLastUpdated'));
});

// =====================================================================
// 4. i18n completeness for Phase 5 keys (en, hi, mr)
// =====================================================================
test('en, hi, and mr include Phase 5 doctorView, prescriptionWarnings, offlineQueue, and offlineLastUpdated strings', () => {
  for (const [lang, bundle] of [
    ['en', i18nEn.EN_STRINGS],
    ['hi', i18nHi.HI_STRINGS],
    ['mr', i18nMr.MR_STRINGS],
  ]) {
    assert.equal(typeof bundle.emergency.offlineLastUpdated, 'function', `${lang} offlineLastUpdated`);
    assert.ok(bundle.emergency.offlineLastUpdated('30 Dec 2026').length > 0);
    assert.ok(bundle.medicalReports.doctorView.conditionsHeading.length > 0);
    assert.ok(bundle.medicalReports.doctorView.reportsHeading.length > 0);
    assert.ok(bundle.medicalReports.prescriptionWarnings.heading.length > 0);
    assert.ok(bundle.medicalReports.offlineQueue.statusQueued.length > 0);
    assert.ok(bundle.medicalReports.offlineQueue.queuedSuccess.length > 0);
    if (lang !== 'en') {
      assert.ok(/[\u0900-\u097F]/.test(bundle.medicalReports.doctorView.conditionsHeading));
      assert.ok(/[\u0900-\u097F]/.test(bundle.medicalReports.prescriptionWarnings.heading));
      assert.ok(/[\u0900-\u097F]/.test(bundle.medicalReports.offlineQueue.statusQueued));
    }
  }
});
