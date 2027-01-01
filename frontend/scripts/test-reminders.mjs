import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildReminderId,
  getDueReminders,
  markRemindersFired,
  MISSED_WINDOW_MS,
  pruneFiredReminders,
  readFiredReminders,
  SNOOZE_DELAY_MS,
} from '../src/lib/reminderScheduler.ts';

const DEFAULT_SETTINGS = {
  enabled: true,
  showMedicineNamesInNotifications: false,
  doctorVisitReminders: true,
};

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
  };
}

test('fires dose due reminder at scheduled time with generic privacy text by default', () => {
  const nowMs = Date.UTC(2026, 11, 25, 8, 0, 0);
  const doses = [
    /** @type {ScheduledDoseInput} */ ({
      id: 'aaji-am-1',
      profileId: 'aaji',
      medicineName: 'Amlodipine 5 mg',
      timeLabel: '8:00 AM',
      scheduledAtMs: nowMs,
      status: 'pending',
    }),
  ];

  const due = getDueReminders({
    doses,
    appointments: [],
    role: 'patient',
    settings: DEFAULT_SETTINGS,
    nowMs,
  });

  assert.equal(due.length, 1);
  assert.equal(due[0].type, 'dose_due');
  assert.deepEqual(due[0].actions, ['take', 'snooze']);
  assert.ok(due[0].inAppBody.includes('Amlodipine 5 mg'));
  assert.equal(due[0].notificationTitle, 'Time for your medicine');
  assert.ok(!due[0].notificationBody.includes('Amlodipine'));
});

test('fires snooze reminder 15 minutes after snooze if still not taken', () => {
  const snoozedAtMs = Date.UTC(2026, 11, 25, 8, 0, 0);
  const doses = [
    /** @type {ScheduledDoseInput} */ ({
      id: 'aaji-aft-1',
      profileId: 'aaji',
      medicineName: 'Dolo 650',
      timeLabel: '1:30 PM',
      scheduledAtMs: snoozedAtMs - 60_000,
      status: 'snoozed',
      snoozedAtMs,
    }),
  ];

  // 14 minutes later: not due yet
  const tooEarly = getDueReminders({
    doses,
    appointments: [],
    role: 'patient',
    settings: DEFAULT_SETTINGS,
    nowMs: snoozedAtMs + 14 * 60_000,
  });
  assert.equal(tooEarly.length, 0);

  // 15 minutes later: due
  const due = getDueReminders({
    doses,
    appointments: [],
    role: 'patient',
    settings: { ...DEFAULT_SETTINGS, showMedicineNamesInNotifications: true },
    nowMs: snoozedAtMs + SNOOZE_DELAY_MS,
  });
  assert.equal(due.length, 1);
  assert.equal(due[0].type, 'dose_snooze');
  assert.equal(due[0].notificationTitle, 'Dolo 650');
});

test('fires patient appointment reminders at 60 min and 10 min before (with Join for online)', () => {
  const slotStartMs = Date.UTC(2026, 11, 25, 11, 0, 0);
  const appointments = [
    /** @type {ScheduledAppointmentInput} */ ({
      id: 'appt-1',
      visitType: 'online',
      status: 'accepted',
      slotStartIso: new Date(slotStartMs).toISOString(),
      otherPartyName: 'Dr. Meera Kulkarni',
      joinUrl: 'https://meet.jit.si/paracetamol-test',
    }),
  ];

  const at60m = getDueReminders({
    doses: [],
    appointments,
    role: 'patient',
    settings: DEFAULT_SETTINGS,
    nowMs: slotStartMs - 60 * 60_000,
  });
  assert.equal(at60m.length, 1);
  assert.equal(at60m[0].type, 'patient_appt_60m');
  assert.deepEqual(at60m[0].actions, []);

  const at10m = getDueReminders({
    doses: [],
    appointments,
    role: 'patient',
    settings: DEFAULT_SETTINGS,
    nowMs: slotStartMs - 10 * 60_000,
  });
  assert.equal(at10m.length, 1);
  assert.equal(at10m[0].type, 'patient_appt_10m');
  assert.deepEqual(at10m[0].actions, ['join']);
  assert.equal(at10m[0].joinUrl, 'https://meet.jit.si/paracetamol-test');
});

test('fires doctor upcoming patient reminder 15 min before accepted visits only', () => {
  const slotStartMs = Date.UTC(2026, 11, 25, 16, 30, 0);
  const appointments = [
    /** @type {ScheduledAppointmentInput} */ ({
      id: 'doc-appt-1',
      visitType: 'online',
      status: 'accepted',
      slotStartIso: new Date(slotStartMs).toISOString(),
      otherPartyName: 'Rohan Deshmukh',
      joinUrl: 'https://meet.jit.si/paracetamol-demo-visit',
    }),
    /** @type {ScheduledAppointmentInput} */ ({
      id: 'doc-appt-2',
      visitType: 'clinic',
      status: 'pending',
      slotStartIso: new Date(slotStartMs).toISOString(),
      otherPartyName: 'Sunita Deshmukh',
    }),
  ];

  const due = getDueReminders({
    doses: [],
    appointments,
    role: 'doctor',
    settings: DEFAULT_SETTINGS,
    nowMs: slotStartMs - 15 * 60_000,
  });

  assert.equal(due.length, 1);
  assert.equal(due[0].type, 'doctor_appt_15m');
  assert.equal(due[0].itemId, 'doc-appt-1');
  assert.deepEqual(due[0].actions, ['join']);
});

test('dedupes fired reminders across reloads and prunes entries older than 2 days', () => {
  const storage = makeMemoryStorage();
  const nowMs = Date.UTC(2026, 11, 25, 8, 2, 0);
  const doseMs = Date.UTC(2026, 11, 25, 8, 0, 0);
  const doses = [
    /** @type {ScheduledDoseInput} */ ({
      id: 'aaji-am-1',
      profileId: 'aaji',
      medicineName: 'Amlodipine 5 mg',
      timeLabel: '8:00 AM',
      scheduledAtMs: doseMs,
      status: 'pending',
    }),
  ];

  const first = getDueReminders({
    doses,
    appointments: [],
    role: 'patient',
    settings: DEFAULT_SETTINGS,
    nowMs,
    firedIds: readFiredReminders(nowMs, storage),
  });
  assert.equal(first.length, 1);

  markRemindersFired(
    first.map((r) => r.id),
    nowMs,
    storage,
  );

  // Second check with same storage must not re-fire
  const second = getDueReminders({
    doses,
    appointments: [],
    role: 'patient',
    settings: DEFAULT_SETTINGS,
    nowMs: nowMs + 60_000,
    firedIds: readFiredReminders(nowMs + 60_000, storage),
  });
  assert.equal(second.length, 0);

  // Prune removes entries older than 2 days
  const staleId = buildReminderId('dose_due', 'old', doseMs - 3 * 86_400_000);
  const pruned = pruneFiredReminders(
    { [staleId]: nowMs - 3 * 86_400_000, [first[0].id]: nowMs },
    nowMs,
  );
  assert.equal(staleId in pruned, false);
  assert.equal(first[0].id in pruned, true);
});

test('catch-up window fires reminders missed within 10 min and skips anything older', () => {
  const doseMs = Date.UTC(2026, 11, 25, 8, 0, 0);
  const doses = [
    /** @type {ScheduledDoseInput} */ ({
      id: 'aaji-am-1',
      profileId: 'aaji',
      medicineName: 'Amlodipine 5 mg',
      timeLabel: '8:00 AM',
      scheduledAtMs: doseMs,
      status: 'pending',
    }),
  ];

  // 9 minutes late -> fires once
  const withinWindow = getDueReminders({
    doses,
    appointments: [],
    role: 'patient',
    settings: DEFAULT_SETTINGS,
    nowMs: doseMs + 9 * 60_000,
  });
  assert.equal(withinWindow.length, 1);

  // 11 minutes late -> skipped
  const tooOld = getDueReminders({
    doses,
    appointments: [],
    role: 'patient',
    settings: DEFAULT_SETTINGS,
    nowMs: doseMs + 11 * 60_000,
  });
  assert.equal(tooOld.length, 0);
});

test('does not fire dose or snooze reminders for missed doses', () => {
  const scheduledAtMs = Date.UTC(2026, 11, 25, 8, 0, 0);

  // Explicit missed status never fires
  const explicitMissed = getDueReminders({
    doses: [
      /** @type {ScheduledDoseInput} */ ({
        id: 'aaji-am-1',
        profileId: 'aaji',
        medicineName: 'Amlodipine 5 mg',
        timeLabel: '8:00 AM',
        scheduledAtMs,
        status: 'missed',
      }),
    ],
    appointments: [],
    role: 'patient',
    settings: DEFAULT_SETTINGS,
    nowMs: scheduledAtMs + 2 * 60_000,
  });
  assert.equal(explicitMissed.length, 0);

  // Pending dose at or past +120 min does not fire even with a wide catch-up window
  const pastWindowPending = getDueReminders({
    doses: [
      /** @type {ScheduledDoseInput} */ ({
        id: 'aaji-am-2',
        profileId: 'aaji',
        medicineName: 'Amlodipine 5 mg',
        timeLabel: '8:00 AM',
        scheduledAtMs,
        status: 'pending',
      }),
    ],
    appointments: [],
    role: 'patient',
    settings: DEFAULT_SETTINGS,
    nowMs: scheduledAtMs + MISSED_WINDOW_MS,
    catchUpWindowMs: 180 * 60_000,
  });
  assert.equal(pastWindowPending.length, 0);

  // Snoozed dose whose snooze target reaches or exceeds +120 min does not fire
  const snoozedPastWindow = getDueReminders({
    doses: [
      /** @type {ScheduledDoseInput} */ ({
        id: 'aaji-am-3',
        profileId: 'aaji',
        medicineName: 'Dolo 650',
        timeLabel: '8:00 AM',
        scheduledAtMs,
        status: 'snoozed',
        snoozedAtMs: scheduledAtMs + 110 * 60_000,
      }),
    ],
    appointments: [],
    role: 'patient',
    settings: DEFAULT_SETTINGS,
    nowMs: scheduledAtMs + 125 * 60_000,
  });
  assert.equal(snoozedPastWindow.length, 0);

  // Snoozed dose firing at +110 min (still inside 2-hour window) omits snooze action
  const snoozedNearCutoff = getDueReminders({
    doses: [
      /** @type {ScheduledDoseInput} */ ({
        id: 'aaji-am-4',
        profileId: 'aaji',
        medicineName: 'Dolo 650',
        timeLabel: '8:00 AM',
        scheduledAtMs,
        status: 'snoozed',
        snoozedAtMs: scheduledAtMs + 95 * 60_000,
      }),
    ],
    appointments: [],
    role: 'patient',
    settings: DEFAULT_SETTINGS,
    nowMs: scheduledAtMs + 110 * 60_000,
  });
  assert.equal(snoozedNearCutoff.length, 1);
  assert.equal(snoozedNearCutoff[0].type, 'dose_snooze');
  assert.deepEqual(snoozedNearCutoff[0].actions, ['take']);
});
