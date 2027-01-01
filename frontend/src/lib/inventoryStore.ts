import { supabase } from './supabase';

export interface InventoryItem {
  id: string;
  profileId: string;
  medicineName: string;
  unitLabel: string;
  quantityOnHand: number;
  dailyUsage: number;
  refillThreshold: number;
  notes: string;
  updatedAt: string;
}

export interface ExternalPharmacyLink {
  id: string;
  name: string;
  description: string;
  url: string;
}

/**
 * Plain outbound links only. No partnership, sponsorship, or referral arrangement.
 */
export const EXTERNAL_PHARMACY_LINKS: ExternalPharmacyLink[] = [
  {
    id: 'jan-aushadhi',
    name: 'Jan Aushadhi Kendra (PMBJP, Govt. of India)',
    description: 'Official government portal to locate generic Jan Aushadhi medicine stores.',
    url: 'https://janaushadhi.gov.in/',
  },
  {
    id: 'apollo',
    name: 'Apollo Pharmacy',
    description: 'External pharmacy website.',
    url: 'https://www.apollopharmacy.in/',
  },
  {
    id: '1mg',
    name: 'Tata 1mg',
    description: 'External pharmacy website.',
    url: 'https://www.1mg.com/',
  },
  {
    id: 'pharmeasy',
    name: 'PharmEasy',
    description: 'External pharmacy website.',
    url: 'https://pharmeasy.in/',
  },
  {
    id: 'netmeds',
    name: 'Netmeds',
    description: 'External pharmacy website.',
    url: 'https://www.netmeds.com/',
  },
];

export function getStockStatus(item: Pick<InventoryItem, 'quantityOnHand' | 'refillThreshold'>): 'out' | 'refill' | 'ok' {
  if (item.quantityOnHand <= 0) return 'out';
  if (item.quantityOnHand <= item.refillThreshold) return 'refill';
  return 'ok';
}

export function estimateDaysRemaining(quantityOnHand: number, dailyUsage: number): number | null {
  if (dailyUsage <= 0 || quantityOnHand < 0) return null;
  return Math.floor(quantityOnHand / dailyUsage);
}

const STORAGE_KEY = 'paracetamol.demo.inventory.v1';

export function buildSeedDemoInventory(): InventoryItem[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'demo-inv-aaji-1',
      profileId: 'aaji',
      medicineName: 'Warfarin 2 mg',
      unitLabel: 'tablets',
      quantityOnHand: 4,
      dailyUsage: 1,
      refillThreshold: 7,
      notes: 'Keep prescription slip ready when buying refills.',
      updatedAt: now,
    },
    {
      id: 'demo-inv-aaji-2',
      profileId: 'aaji',
      medicineName: 'Amlodipine 5 mg',
      unitLabel: 'tablets',
      quantityOnHand: 18,
      dailyUsage: 1,
      refillThreshold: 7,
      notes: '1 strip left in bedside box.',
      updatedAt: now,
    },
    {
      id: 'demo-inv-aaji-3',
      profileId: 'aaji',
      medicineName: 'Dolo 650',
      unitLabel: 'tablets',
      quantityOnHand: 10,
      dailyUsage: 0,
      refillThreshold: 4,
      notes: 'As needed only.',
      updatedAt: now,
    },
    {
      id: 'demo-inv-rohan-1',
      profileId: 'rohan',
      medicineName: 'Cetirizine 10 mg',
      unitLabel: 'tablets',
      quantityOnHand: 3,
      dailyUsage: 1,
      refillThreshold: 5,
      notes: 'Seasonal strip.',
      updatedAt: now,
    },
    {
      id: 'demo-inv-aarav-1',
      profileId: 'aarav',
      medicineName: 'Salbutamol inhaler',
      unitLabel: 'puffs',
      quantityOnHand: 28,
      dailyUsage: 1,
      refillThreshold: 30,
      notes: 'Managed by parent.',
      updatedAt: now,
    },
  ];
}

export function loadDemoInventory(): InventoryItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const seeded = buildSeedDemoInventory();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(seeded));
      return seeded;
    }
    const parsed = JSON.parse(raw) as InventoryItem[];
    return Array.isArray(parsed) ? parsed : buildSeedDemoInventory();
  } catch {
    return buildSeedDemoInventory();
  }
}

export function saveDemoInventory(items: InventoryItem[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

export const INVENTORY_UPDATED_EVENT = 'paracetamol-inventory-updated';
const DECREMENT_LEDGER_KEY = 'paracetamol.inventory.decrements.v1';

interface StockDecrementRecord {
  doseLogId: string;
  inventoryItemId: string;
  profileId: string;
  medicineName: string;
  appliedDelta: number;
  createdAt: string;
}

type DecrementLedger = Record<string, StockDecrementRecord>;

const inFlightDecrementIds = new Set<string>();
const pendingOpByDoseLogId = new Map<string, Promise<void>>();

function roundQty(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeMedicineName(name: string): string {
  return name.trim().toLowerCase();
}

export function buildDoseLogId(profileId: string, doseId: string, dateKey: string): string {
  return `${profileId}:${doseId}:${dateKey}`;
}

export function parseDoseQuantity(doseDetail?: string): number {
  if (!doseDetail) return 1;
  const match = doseDetail.match(
    /^\s*(\d+(?:\.\d+)?)\s*(?:tablets?|capsules?|puffs?|drops?|sachets?|ml|spoons?|pills?|doses?)\b/i,
  );
  if (!match) return 1;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? roundQty(parsed) : 1;
}

function readDecrementLedger(): DecrementLedger {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(DECREMENT_LEDGER_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as DecrementLedger;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeDecrementLedger(ledger: DecrementLedger): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(DECREMENT_LEDGER_KEY, JSON.stringify(ledger));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearStockDecrementLedger(): void {
  inFlightDecrementIds.clear();
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(DECREMENT_LEDGER_KEY);
  } catch {
    // Ignore storage errors
  }
}

function notifyInventoryUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(INVENTORY_UPDATED_EVENT));
  }
}

function enqueueDoseStockOp(doseLogId: string, task: () => Promise<void>): Promise<void> {
  const previous = pendingOpByDoseLogId.get(doseLogId) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(task)
    .finally(() => {
      if (pendingOpByDoseLogId.get(doseLogId) === next) {
        pendingOpByDoseLogId.delete(doseLogId);
      }
    });
  pendingOpByDoseLogId.set(doseLogId, next);
  return next;
}

export interface AutoStockDoseParams {
  doseLogId: string;
  profileId: string;
  medicineName: string;
  quantity?: number;
  isSignedInMode: boolean;
  userId?: string;
}

export function decrementStockForTakenDose(params: AutoStockDoseParams): Promise<void> {
  const { doseLogId, profileId, medicineName, isSignedInMode, userId } = params;
  const qty =
    typeof params.quantity === 'number' && Number.isFinite(params.quantity) && params.quantity > 0
      ? roundQty(params.quantity)
      : 1;

  // Synchronous guard against double taps / re-renders
  const initialLedger = readDecrementLedger();
  if (initialLedger[doseLogId] || inFlightDecrementIds.has(doseLogId)) {
    return Promise.resolve();
  }
  inFlightDecrementIds.add(doseLogId);

  return enqueueDoseStockOp(doseLogId, async () => {
    try {
      const ledger = readDecrementLedger();
      if (ledger[doseLogId]) return;

      const targetName = normalizeMedicineName(medicineName);
      const nowIso = new Date().toISOString();

      if (isSignedInMode) {
        if (!supabase || !userId) return;
        const { data, error } = await supabase
          .from('medicine_inventory')
          .select('id, medicine_name, quantity_on_hand')
          .eq('patient_user_id', userId);
        if (error || !data) return;

        const match = data.find(
          (row) => normalizeMedicineName(String(row.medicine_name)) === targetName,
        );
        if (!match) return;

        const currentQty = Number(match.quantity_on_hand);
        if (!Number.isFinite(currentQty)) return;

        const nextQty = Math.max(0, roundQty(currentQty - qty));
        const appliedDelta = roundQty(Math.max(0, currentQty - nextQty));

        const { error: updateError } = await supabase
          .from('medicine_inventory')
          .update({ quantity_on_hand: nextQty, updated_at: nowIso })
          .eq('id', match.id)
          .eq('patient_user_id', userId);
        if (updateError) return;

        ledger[doseLogId] = {
          doseLogId,
          inventoryItemId: String(match.id),
          profileId: userId,
          medicineName,
          appliedDelta,
          createdAt: nowIso,
        };
        writeDecrementLedger(ledger);
        notifyInventoryUpdated();
        return;
      }

      const items = loadDemoInventory();
      const idx = items.findIndex(
        (item) =>
          item.profileId === profileId &&
          normalizeMedicineName(item.medicineName) === targetName,
      );
      if (idx === -1) return;

      const item = items[idx];
      const nextQty = Math.max(0, roundQty(item.quantityOnHand - qty));
      const appliedDelta = roundQty(Math.max(0, item.quantityOnHand - nextQty));

      const updated = items.map((row, i) =>
        i === idx ? { ...row, quantityOnHand: nextQty, updatedAt: nowIso } : row,
      );
      saveDemoInventory(updated);

      ledger[doseLogId] = {
        doseLogId,
        inventoryItemId: item.id,
        profileId,
        medicineName,
        appliedDelta,
        createdAt: nowIso,
      };
      writeDecrementLedger(ledger);
      notifyInventoryUpdated();
    } finally {
      inFlightDecrementIds.delete(doseLogId);
    }
  });
}

export function restoreStockForUndoneDose(params: {
  doseLogId: string;
  isSignedInMode: boolean;
  userId?: string;
}): Promise<void> {
  const { doseLogId, isSignedInMode, userId } = params;

  return enqueueDoseStockOp(doseLogId, async () => {
    const ledger = readDecrementLedger();
    const record = ledger[doseLogId];
    if (!record) return;

    delete ledger[doseLogId];
    writeDecrementLedger(ledger);

    if (record.appliedDelta <= 0) return;

    const nowIso = new Date().toISOString();

    if (isSignedInMode) {
      if (!supabase || !userId) return;
      const { data, error } = await supabase
        .from('medicine_inventory')
        .select('id, quantity_on_hand')
        .eq('id', record.inventoryItemId)
        .eq('patient_user_id', userId)
        .maybeSingle();
      if (error || !data) return;

      const currentQty = Number(data.quantity_on_hand);
      if (!Number.isFinite(currentQty)) return;

      const restoredQty = roundQty(Math.max(0, currentQty + record.appliedDelta));
      const { error: updateError } = await supabase
        .from('medicine_inventory')
        .update({ quantity_on_hand: restoredQty, updated_at: nowIso })
        .eq('id', record.inventoryItemId)
        .eq('patient_user_id', userId);
      if (!updateError) {
        notifyInventoryUpdated();
      }
      return;
    }

    const items = loadDemoInventory();
    let changed = false;
    const updated = items.map((row) => {
      if (row.id !== record.inventoryItemId) return row;
      changed = true;
      return {
        ...row,
        quantityOnHand: roundQty(Math.max(0, row.quantityOnHand + record.appliedDelta)),
        updatedAt: nowIso,
      };
    });
    if (changed) {
      saveDemoInventory(updated);
      notifyInventoryUpdated();
    }
  });
}
